import { describe, it, expect, beforeAll } from 'vitest';
import { solveShiftAssignment, getSatisfactionWeight } from '../shiftSolver';
import { loadHighs } from '../loadHighs.node';
import { makeShift, makeVolunteer, makeSettings } from '../testFixtures';
import { detectMinimumGuarantee } from '../feasibilityChecker';
import { hasSubmittedPreferences } from '../../dataModel';
import type { HighsLike } from '../highsTypes';
import type { Shift, Volunteer, SolverResult } from '../../../types';

/**
 * A volunteer who never submitted a form is entered with a name and no
 * rankings. They still work their share; they are simply outside every
 * measure of preference quality.
 *
 * The failure this guards against is subtle and camp-wide: their satisfaction
 * is zero on every shift, so including them in the egalitarian floor forces
 * that floor to zero for everybody, and the optimizer quietly degenerates into
 * plain total-satisfaction maximisation.
 */

let highs: HighsLike;

beforeAll(async () => {
  highs = await loadHighs();
}, 30000);

function assignmentsByVolunteer(result: SolverResult): Map<string, string[]> {
  const byVolunteer = new Map<string, string[]>();
  for (const a of result.assignments) {
    byVolunteer.set(a.volunteerName, [...(byVolunteer.get(a.volunteerName) ?? []), a.shiftId]);
  }
  return byVolunteer;
}

/**
 * The fairness floor the solver says it guaranteed - from the egalitarian
 * phase directly, or carried into the fill phase when that had to run.
 */
function reportedFloor(result: SolverResult): number {
  return result.minAverageSatisfaction ?? result.fairness?.achievedFloor ?? 0;
}

/** Worst per-shift average satisfaction among people who actually ranked shifts. */
function fairnessFloor(result: SolverResult, volunteers: Volunteer[]): number {
  const byVolunteer = assignmentsByVolunteer(result);
  let floor = Infinity;
  for (const volunteer of volunteers) {
    if (!hasSubmittedPreferences(volunteer)) continue;
    const assigned = byVolunteer.get(volunteer.name) ?? [];
    if (assigned.length === 0) return 0;
    const total = assigned.reduce(
      (sum, id) => sum + getSatisfactionWeight(volunteer.preferences.get(id) ?? Infinity),
      0
    );
    floor = Math.min(floor, total / assigned.length);
  }
  return floor === Infinity ? 0 : floor;
}

// Four volunteers competing for six shifts. Ana, Ben and Cleo rank shifts in a
// way that lets everyone have a first choice; Dev submitted nothing.
function instance(withBlankForm: boolean): { shifts: Shift[]; volunteers: Volunteer[] } {
  const shifts = [
    makeShift('1', '2026-08-01', 8, 12),
    makeShift('2', '2026-08-01', 14, 18),
    makeShift('3', '2026-08-02', 8, 12),
    makeShift('4', '2026-08-02', 14, 18),
    makeShift('5', '2026-08-03', 8, 12),
    makeShift('6', '2026-08-03', 14, 18)
  ];

  const volunteers = [
    makeVolunteer('Ana', { '1': 1, '2': 2 }),
    makeVolunteer('Ben', { '3': 1, '4': 2 }),
    makeVolunteer('Cleo', { '5': 1, '6': 2 })
  ];
  if (withBlankForm) volunteers.push(makeVolunteer('Dev', {}));

  return { shifts, volunteers };
}

describe('hasSubmittedPreferences', () => {
  it('tells a blank form apart from a filled one', () => {
    expect(hasSubmittedPreferences(makeVolunteer('Dev', {}))).toBe(false);
    expect(hasSubmittedPreferences(makeVolunteer('Ana', { '1': 1 }))).toBe(true);
  });
});

describe('detectMinimumGuarantee with blank forms', () => {
  it('ignores people who ranked nothing rather than reporting no guarantee', () => {
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12),
      makeShift('2', '2026-08-01', 14, 18)
    ];
    const volunteers = [
      makeVolunteer('Ana', { '1': 1 }),
      makeVolunteer('Ben', { '2': 1 }),
      makeVolunteer('Dev', {})
    ];

    expect(detectMinimumGuarantee(volunteers, shifts).level).toBe(1);
  });

  it('still reports no guarantee when nobody ranked anything', () => {
    const shifts = [makeShift('1', '2026-08-01', 8, 12)];
    expect(detectMinimumGuarantee([makeVolunteer('Dev', {})], shifts).level).toBe(0);
  });
});

describe('solveShiftAssignment - volunteers who submitted no preferences', () => {
  it('still gives them shifts and meets their minimum hours', async () => {
    const { shifts, volunteers } = instance(true);
    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({ minPoints: 1, maxOver: 1, maxShifts: 3, guaranteeLevel: 2 }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);

    const assigned = assignmentsByVolunteer(result).get('Dev') ?? [];
    expect(assigned.length).toBeGreaterThanOrEqual(1);
  }, 60000);

  it('does not let one blank form collapse the fairness floor for everyone else', async () => {
    const settings = makeSettings({ minPoints: 1, maxOver: 1, maxShifts: 3, guaranteeLevel: 2 });

    const without = instance(false);
    const withBlank = instance(true);

    const baseline = await solveShiftAssignment({ ...without, settings, highs });
    const withDev = await solveShiftAssignment({ ...withBlank, settings, highs });

    expect(['optimal', 'feasible']).toContain(withDev.status);

    // The floor the egalitarian phase managed to guarantee. If a blank form is
    // allowed into that constraint it reads "0 >= target x shifts", which no
    // positive target satisfies - the search bottoms out at zero and the whole
    // camp loses the guarantee.
    expect(reportedFloor(withDev)).toBeGreaterThan(0);
    expect(reportedFloor(withDev)).toBeGreaterThanOrEqual(reportedFloor(baseline) - 0.001);

    // And the schedule itself holds up for the people who did rank shifts.
    expect(fairnessFloor(withDev, withBlank.volunteers))
      .toBeGreaterThanOrEqual(fairnessFloor(baseline, without.volunteers) - 0.001);
  }, 120000);

  it('does not count a blank form against the preference guarantee', async () => {
    const { shifts, volunteers } = instance(true);
    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({ minPoints: 1, maxOver: 1, maxShifts: 3, guaranteeLevel: 1 }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);

    const byVolunteer = assignmentsByVolunteer(result);
    for (const name of ['Ana', 'Ben', 'Cleo']) {
      const volunteer = volunteers.find(v => v.name === name)!;
      const assigned = byVolunteer.get(name) ?? [];
      expect(assigned.some(id => volunteer.preferences.get(id) === 1)).toBe(true);
    }
  }, 60000);

  it('does not blame the guarantee on people who ranked nothing', async () => {
    // An impossible camp: two volunteers, one of whom submitted nothing, and
    // far more concurrent capacity than bodies. The diagnosis should point at
    // the real problem, not tell the user to lower a guarantee that never
    // applied to the blank form.
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12, { capacity: 4 }),
      makeShift('2', '2026-08-01', 8, 12, { capacity: 4 })
    ];
    const volunteers = [makeVolunteer('Ana', { '1': 1 }), makeVolunteer('Dev', {})];

    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({ minPoints: 1, maxOver: 1, maxShifts: 2, guaranteeLevel: 5 }),
      highs
    });

    expect(result.status).toBe('infeasible');
    const types = result.infeasibilityDiagnosis?.issues.map(i => i.type) ?? [];
    expect(types).toContain('concurrent_overlap');
    expect(types).not.toContain('guarantee_impossible');
  }, 60000);

  it('handles a camp where nobody submitted preferences at all', async () => {
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12),
      makeShift('2', '2026-08-02', 8, 12)
    ];
    const volunteers = [makeVolunteer('Ana', {}), makeVolunteer('Ben', {})];

    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({ minPoints: 1, maxOver: 1, maxShifts: 2, guaranteeLevel: 0 }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);
    expect(result.assignments).toHaveLength(2);
  }, 60000);
});
