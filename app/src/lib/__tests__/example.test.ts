import { expect, it } from 'vitest';
import { ANSWERS_EXAMPLE, EXAMPLE_JOBS, EXAMPLE_PEOPLE, signUpSheet, sortingHat } from '../example';
import { computeMetrics } from '../metrics';
import { convertSignups } from '../parser/signupConverter';
import { loadHighs } from '../solver/loadHighs.node';
import { solveShiftAssignment } from '../solver/shiftSolver';
import { makeSettings, makeShift, makeVolunteer } from '../solver/testFixtures';

it('shows the sign-up sheet leaving the last person with the leftovers', () => {
  expect(signUpSheet().map(p => p.score)).toEqual([4.5, 2.5, 0]);
});

it('claims no more for the hat than the optimizer delivers', async () => {
  const shifts = EXAMPLE_JOBS.map((job, i) => makeShift(job, `2026-08-0${i + 1}`, 9, 12));
  const volunteers = EXAMPLE_PEOPLE.map(p => makeVolunteer(p.name, Object.fromEntries(p.wishes.map((job, i) => [job, i + 1]))));
  const settings = makeSettings({ minPoints: 2, maxOver: 0, maxShifts: 2 });
  const result = await solveShiftAssignment({ shifts, volunteers, settings, highs: await loadHighs() });
  const real = computeMetrics(shifts, volunteers, settings, result.assignments).people.map(p => p.satisfaction);

  const shown = sortingHat();
  expect(shown.flatMap(p => p.jobs.map(j => j.job)).sort()).toEqual([...EXAMPLE_JOBS].sort());
  expect(shown.map(p => p.score)).toEqual(real);
});

it('shows form answers the converter reads as they are', () => {
  const bytes = (rows: string[][]) => new TextEncoder().encode(rows.map(r => r.map(c => `"${c}"`).join(',')).join('\n')).buffer as ArrayBuffer;
  const shifts = bytes([
    ['ShiftID', 'Date', 'Role', 'StartTime', 'EndTime', 'Capacity', 'Hours'],
    ['1', 'Friday, Aug 28', 'Kitchen', '9:00 AM', '11:00 AM', '1', '2'],
    ['2', 'Saturday, Aug 29', 'Bar', '9:00 AM', '11:00 AM', '1', '2'],
    ['3', 'Saturday, Aug 29', 'Gate', '9:00 AM', '11:00 AM', '1', '2']
  ]);
  const result = convertSignups(shifts, true, bytes(ANSWERS_EXAMPLE));
  expect(result.errors).toEqual([]);
  expect(result.unmatched).toEqual([]);
  expect(result.matchedCount).toBe(4);
});
