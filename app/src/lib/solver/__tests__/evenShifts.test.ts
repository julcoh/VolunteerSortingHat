import { beforeAll, describe, expect, it } from 'vitest';
import type { Assignment, Settings, Volunteer } from '../../../types';
import type { HighsLike } from '../highsTypes';
import { loadHighs } from '../loadHighs.node';
import { solveShiftAssignment } from '../shiftSolver';
import { makeSettings, makeShift, makeVolunteer } from '../testFixtures';

let highs: HighsLike;
beforeAll(async () => { highs = await loadHighs(); }, 30000);

/** Five long shifts and ten short ones, 40 hours in all: 8 hours and 3 shifts each. */
const day = (n: number) => `2026-08-${String(n).padStart(2, '0')}`;
const long = [1, 2, 3, 4, 5].map(n => makeShift(`L${n}`, day(n), 8, 12, { points: 4 }));
const short = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(n => makeShift(`S${n}`, day(n), 8, 10, { points: 2 }));
const shifts = [...long, ...short];

const solve = (people: Volunteer[], settings: Partial<Settings>, locked: Assignment[] = []) => solveShiftAssignment({
  shifts, volunteers: people, locked, highs,
  settings: makeSettings({ minPoints: 8, maxOver: 0, maxShifts: 6, guaranteeLevel: 0, ...settings })
});
const counts = (assignments: Assignment[], people: Volunteer[]) =>
  people.map(p => assignments.filter(a => a.volunteerName === p.name).length);

const ranked = (name: string, ids: string[], others: number | null) => makeVolunteer(name, Object.fromEntries(
  shifts.flatMap(s => (ids.includes(s.id) ? [[s.id, 1]] : others === null ? [] : [[s.id, others]]))
));
/**
 * Ana and Ben like long shifts best, Cleo and Dee short ones, and the rest are
 * their `others` choice. Eve wants little that is on offer, which keeps the
 * lowest score out of the way.
 */
const crew = (others: number | null) => [
  ranked('Ana', ['L1', 'L2'], others), ranked('Ben', ['L3', 'L4'], others),
  ranked('Cleo', ['S6', 'S7', 'S8', 'S9'], others), ranked('Dee', ['S10', 'S11', 'S12', 'S13'], others),
  makeVolunteer('Eve', { S15: 7 })
];

describe('evening out shift counts', () => {
  it('gives everyone the same number, and only when it is on', async () => {
    const people = crew(2);
    const off = await solve(people, { evenShifts: false });
    const on = await solve(people, { evenShifts: true });
    expect(counts(off.assignments, people)).toContain(2);
    expect(counts(on.assignments, people)).toEqual([3, 3, 3, 3, 3]);
    expect(on.autoAdjustments).toBeUndefined();
  });

  it('gives way when it would cost people most of what they asked for', async () => {
    const people = crew(null);
    const on = await solve(people, { evenShifts: true });
    expect(counts(on.assignments, people).slice(0, 4)).toEqual([2, 2, 4, 4]);
  });

  it('never makes the least lucky person worse off', async () => {
    // Without Eve, evening out would mean shifts people did not ask for.
    const people = [...crew(null).slice(0, 4), makeVolunteer('Eve', { L5: 1, S14: 1, S15: 1 })];
    const [off, on] = [await solve(people, { evenShifts: false }), await solve(people, { evenShifts: true })];
    expect(on.minAverageSatisfaction).toBeCloseTo(off.minAverageSatisfaction!, 5);
  });

  it('works around a pin and hours already worked', async () => {
    const people = crew(2);
    people[0].preAssignedPoints = 4;
    const pins = [{ volunteerName: 'Ben', shiftId: 'L3' }, { volunteerName: 'Ben', shiftId: 'L4' }];
    const result = await solve(people, { evenShifts: true, minPoints: 6, maxOver: 6 }, pins);
    expect(result.assignments).toHaveLength(15);
    expect(result.assignments).toEqual(expect.arrayContaining(pins));
  });
});
