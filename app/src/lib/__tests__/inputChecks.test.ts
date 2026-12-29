import { describe, it, expect } from 'vitest';
import { checkInput } from '../inputChecks';
import { suggestSwaps } from '../swaps';
import { computeMetrics } from '../metrics';
import { makeSettings, makeShift, makeVolunteer } from '../solver/testFixtures';

const days = ['2026-08-01', '2026-08-02', '2026-08-03'];
const shifts = days.map((d, i) => makeShift(String(i + 1), d, 8, 10));
const settings = makeSettings({ minPoints: 0, maxOver: 10, maxShifts: 3, guaranteeLevel: 0 });
const titles = (...args: Parameters<typeof checkInput>) => checkInput(...args).map(i => `${i.severity}: ${i.title}`);

describe('checkInput', () => {
  const full = { '1': 1, '2': 2, '3': 3 };

  it('is quiet about good data', () => {
    expect(titles(shifts, [makeVolunteer('Ana', full), makeVolunteer('Ben', full)], settings)).toEqual([]);
  });

  it('stops on repeated names and unknown shifts', () => {
    const people = [makeVolunteer('Ana', full), makeVolunteer('Ana', full), makeVolunteer('Ben', { ...full, '99': 4 })];
    expect(titles(shifts, people, settings)).toEqual([
      'error: The same name appears twice', 'error: Rankings for shifts that do not exist'
    ]);
  });

  it('stops when too few people can work a shift', () => {
    const guarded = [{ ...shifts[0], requires: ['Medic'] }, shifts[1], shifts[2]];
    const issue = checkInput(guarded, [makeVolunteer('Ana', full)], settings)[0];
    expect(issue.details[0]).toMatch(/needs 1, 0 can/);
  });

  it('mentions people who sent nothing and shifts nobody wants', () => {
    expect(titles(shifts, [makeVolunteer('Ana', { '1': 1 }), makeVolunteer('Ben', {})], settings)).toEqual([
      'warning: No preferences sent in', 'warning: Ranked fewer than 5 shifts', 'warning: Shifts nobody asked for'
    ]);
  });
});

describe('suggestSwaps', () => {
  const ana = makeVolunteer('Ana', { '2': 1 });
  const ben = makeVolunteer('Ben', { '1': 1 });
  const assignments = [{ volunteerName: 'Ana', shiftId: '1' }, { volunteerName: 'Ben', shiftId: '2' }];

  it('finds a trade both sides gain from', () => {
    const [best] = suggestSwaps('Ana', '1', shifts.slice(0, 2), [ana, ben], settings, assignments);
    expect(best).toMatchObject({ gain: 5, otherGain: 5, take: { volunteerName: 'Ben', shiftId: '2' } });
  });

  it('never suggests something the other person cannot do', () => {
    const away = { ...ben, unavailable: new Set(['1']) };
    expect(suggestSwaps('Ana', '1', shifts.slice(0, 2), [ana, away], settings, assignments)).toEqual([]);
  });
});

describe('computeMetrics', () => {
  it('leaves people who ranked nothing out of the preference figures', () => {
    const people = [makeVolunteer('Ana', { '1': 1 }), makeVolunteer('Ben', {}, 3)];
    const m = computeMetrics(shifts, people, settings, [
      { volunteerName: 'Ana', shiftId: '1' }, { volunteerName: 'Ben', shiftId: '2' }
    ]);
    expect(m).toMatchObject({ ranked: 1, gotFirstChoice: 1, averageSatisfaction: 5, slots: 3, filledSlots: 2, unranked: 0 });
    expect(m.people[1]).toMatchObject({ satisfaction: null, totalHours: 4 });
  });
});
