import { describe, it, expect, beforeAll } from 'vitest';
import { solveShiftAssignment, shiftsSequential } from '../shiftSolver';
import { loadHighs } from '../loadHighs.node';
import { makeSettings, makeShift, makeVolunteer } from '../testFixtures';
import { detectOptimalSettings } from '../feasibilityChecker';
import type { HighsLike } from '../highsTypes';
import type { Assignment, Settings, Shift, Volunteer } from '../../../types';

let highs: HighsLike;
beforeAll(async () => { highs = await loadHighs(); }, 30000);

const solve = (shifts: Shift[], volunteers: Volunteer[], settings: Partial<Settings>, locked: Assignment[] = []) =>
  solveShiftAssignment({ shifts, volunteers, settings: makeSettings(settings), locked, highs });
const who = (assignments: Assignment[], shiftId: string) =>
  assignments.filter(a => a.shiftId === shiftId).map(a => a.volunteerName);

const days = ['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04'];

describe('availability and skills', () => {
  const shifts = days.map((d, i) => makeShift(String(i + 1), d, 8, 12, { points: 2 }));

  it('never gives someone a shift they cannot work, even their favourite', async () => {
    const ana = { ...makeVolunteer('Ana', { '1': 1, '2': 2 }), unavailable: new Set(['1']) };
    const ben = { ...makeVolunteer('Ben', { '3': 1, '4': 2 }), leaves: new Date('2026-08-03T23:00') };
    const result = await solve(shifts, [ana, ben], { minPoints: 4, maxOver: 0, maxShifts: 2, guaranteeLevel: 2 });
    expect(result.status).toBe('optimal');
    expect(who(result.assignments, '1')).toEqual(['Ben']);
    expect(who(result.assignments, '4')).toEqual(['Ana']);
  });

  it('keeps skilled shifts for people with the skill', async () => {
    const guarded = shifts.map(s => (s.id === '1' ? { ...s, requires: ['Medic'] } : s));
    const ana = makeVolunteer('Ana', { '1': 1, '2': 2 });
    const ben = { ...makeVolunteer('Ben', { '3': 1, '4': 2 }), skills: ['medic'] };
    const result = await solve(guarded, [ana, ben], { minPoints: 4, maxOver: 0, maxShifts: 2, guaranteeLevel: 2 });
    expect(who(result.assignments, '1')).toEqual(['Ben']);
  });

  it('asks no more of someone than the time they are there allows', async () => {
    const short = { ...makeVolunteer('Ana', { '1': 1 }), leaves: new Date('2026-08-01T13:00') };
    const result = await solve(shifts, [short, makeVolunteer('Ben', { '2': 1 })], { minPoints: 3, maxOver: 3, maxShifts: 4, guaranteeLevel: 1 });
    expect(result.status).toBe('optimal');
    expect(result.autoAdjustments).toBeUndefined();
    expect(who(result.assignments, '1')).toEqual(['Ana']);
  });

  it('names the shift when too few people can work it', async () => {
    const guarded = shifts.map(s => (s.id === '1' ? { ...s, requires: ['Medic'] } : s));
    const result = await solve(guarded, [makeVolunteer('Ana', { '1': 1 }), makeVolunteer('Ben', { '2': 1 })], {});
    expect(result.status).toBe('infeasible');
    expect(result.infeasibilityDiagnosis?.issues[0].description).toMatch(/Shift 1 .*needs 1, but only 0/);
  });
});

describe('back-to-back shifts', () => {
  // Two shifts in a row each day, two people who both like the pairs.
  const shifts = days.slice(0, 2).flatMap((d, i) => [
    makeShift(`${i}a`, d, 8, 10), makeShift(`${i}b`, d, 10, 12)
  ]);
  const people = [makeVolunteer('Ana', { '0a': 1, '0b': 2 }), makeVolunteer('Ben', { '1a': 1, '1b': 2 })];
  const pairs = (assignments: Assignment[]) => people.filter(p => {
    const mine = shifts.filter(s => who(assignments, s.id).includes(p.name));
    return mine.some(a => mine.some(b => a !== b && shiftsSequential(a, b, 2)));
  }).length;

  it('forbids them when told to', async () => {
    const result = await solve(shifts, people, { forbidBackToBack: true, guaranteeLevel: 2 });
    expect(pairs(result.assignments)).toBe(0);
  });

  it('avoids them when nobody loses out', async () => {
    // Everyone ranks everything the same way, so avoiding costs nothing.
    const flat = people.map(p => makeVolunteer(p.name, { '0a': 1, '0b': 1, '1a': 1, '1b': 1 }));
    const result = await solve(shifts, flat, { guaranteeLevel: 1 });
    expect(pairs(result.assignments)).toBe(0);
  });

  it('counts across midnight', () => {
    const late = { ...makeShift('l', '2026-08-01', 20, 22), endTime: new Date('2026-08-02T00:30') };
    const early = makeShift('e', '2026-08-02', 1, 4);
    expect(shiftsSequential(late, early, 2)).toBe(true);
  });
});

describe('pinned assignments', () => {
  const shifts = days.map((d, i) => makeShift(String(i + 1), d, 8, 12, { points: 2 }));
  const people = [makeVolunteer('Ana', { '1': 1, '2': 2 }), makeVolunteer('Ben', { '3': 1, '4': 2 })];
  const settings = { minPoints: 4, maxOver: 0, maxShifts: 2, guaranteeLevel: 2 };

  it('keeps a pin and works around it', async () => {
    const result = await solve(shifts, people, settings, [{ volunteerName: 'Ana', shiftId: '4' }]);
    expect(who(result.assignments, '4')).toEqual(['Ana']);
    for (const s of shifts) expect(who(result.assignments, s.id)).toHaveLength(1);
  });

  it('keeps a pin that breaks the rules', async () => {
    const ana = { ...people[0], unavailable: new Set(['4']) };
    const pins = ['1', '2', '4'].map(shiftId => ({ volunteerName: 'Ana', shiftId }));
    const result = await solve(shifts, [ana, people[1]], settings, pins);
    expect(['optimal', 'feasible']).toContain(result.status);
    for (const pin of pins) expect(who(result.assignments, pin.shiftId)).toEqual(['Ana']);
  });
});

describe('awkward numbers', () => {
  it('copes with a shift worth nothing', async () => {
    const shifts = [makeShift('1', days[0], 8, 9, { points: 0 }), makeShift('2', days[1], 8, 10), makeShift('3', days[2], 8, 10)];
    const people = [makeVolunteer('Ana', { '1': 1, '2': 2 }), makeVolunteer('Ben', { '3': 1 })];
    const detected = detectOptimalSettings(people, shifts);
    expect(Number.isFinite(detected.maxShifts)).toBe(true);
    expect((await solve(shifts, people, detected)).status).toBe('optimal');
  });

  it('does not loosen anything over quarter hours', async () => {
    const shifts = days.map((d, i) => makeShift(String(i + 1), d, 8, 9, { points: 1.25 }));
    const people = [makeVolunteer('Ana', { '1': 1, '2': 2 }), makeVolunteer('Ben', { '3': 1, '4': 2 })];
    const result = await solve(shifts, people, { minPoints: 2.5, maxOver: 0, maxShifts: 2, guaranteeLevel: 1 });
    expect(result.autoAdjustments).toBeUndefined();
  });
});
