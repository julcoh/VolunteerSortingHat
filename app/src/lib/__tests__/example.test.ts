import { expect, it } from 'vitest';
import { EXAMPLE_JOBS, EXAMPLE_PEOPLE, signUpSheet, sortingHat } from '../example';
import { computeMetrics } from '../metrics';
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
