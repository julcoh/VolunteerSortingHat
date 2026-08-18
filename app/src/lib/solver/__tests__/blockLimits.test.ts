import { describe, it, expect, beforeAll } from 'vitest';
import { solveShiftAssignment } from '../shiftSolver';
import { loadHighs } from '../loadHighs.node';
import { makeShift, makeVolunteer, makeSettings } from '../testFixtures';
import { checkSettingsFeasibility } from '../feasibilityChecker';
import { getBlocks, activeBlockLimits, bindingFullCampBlocks } from '../../dataModel';
import { validateSchedule } from '../../scheduleValidation';
import type { HighsLike } from '../highsTypes';
import type { Shift, Volunteer, SolverResult } from '../../../types';

/**
 * Per-person group limits: "everyone gets at most one dinner shift". The exact
 * mirror of a full-camp block, which puts a floor under the same count.
 */

let highs: HighsLike;

beforeAll(async () => {
  highs = await loadHighs();
}, 30000);

function countByVolunteer(result: SolverResult, ids: Set<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const a of result.assignments) {
    if (!ids.has(a.shiftId)) continue;
    counts.set(a.volunteerName, (counts.get(a.volunteerName) ?? 0) + 1);
  }
  return counts;
}

describe('blocks', () => {
  const shifts = [
    makeShift('1', '2026-08-01', 17, 19, { role: 'Dinner', block: 'Dinner' }),
    makeShift('2', '2026-08-02', 17, 19, { role: 'Dinner', block: 'Dinner' }),
    makeShift('3', '2026-08-01', 8, 10, { role: 'Breakfast' }),
    makeShift('4', '2026-08-03', 17, 19, { role: 'Dinner', block: 'Feast' })
  ];

  it('groups only by the Block column, never by role', () => {
    const blocks = getBlocks(shifts);
    expect(blocks.map(b => b.name)).toEqual(['Dinner', 'Feast']);
    expect(blocks[0].shifts.map(s => s.id)).toEqual(['1', '2']);
    // Shift 3 has a role but no block, so it belongs to no group at all.
    expect(blocks.flatMap(b => b.shifts.map(s => s.id))).not.toContain('3');
  });

  it('ignores a limit that constrains nothing, or names no real block', () => {
    // Dinner has 2 shifts, so a limit of 2 or more cannot bind.
    expect(activeBlockLimits(shifts, { Dinner: { mode: 'limit', max: 2 } })).toEqual([]);
    expect(activeBlockLimits(shifts, { Nope: { mode: 'limit', max: 1 } })).toEqual([]);
    expect(activeBlockLimits(shifts, { Dinner: { mode: 'limit', max: 1 } }).map(x => x.block.name))
      .toEqual(['Dinner']);
  });

  it('treats a block with no rule as a full-camp block', () => {
    expect(activeBlockLimits(shifts, {})).toEqual([]);
    expect(bindingFullCampBlocks(shifts, 1, {}).map(b => b.name)).toEqual(['Dinner', 'Feast']);
  });

  it('leaves a limit block out of the full-camp rule', () => {
    const rules = { Dinner: { mode: 'limit' as const, max: 1 } };
    expect(bindingFullCampBlocks(shifts, 1, rules).map(b => b.name)).toEqual(['Feast']);
  });
});

// Three volunteers and four dinner shifts they would otherwise hoover up,
// plus enough other work that a spread is possible.
function dinnerInstance(): { shifts: Shift[]; volunteers: Volunteer[] } {
  const shifts = [
    makeShift('d1', '2026-08-01', 17, 19, { role: 'Dinner', block: 'Dinner', points: 2 }),
    makeShift('d2', '2026-08-02', 17, 19, { role: 'Dinner', block: 'Dinner', points: 2 }),
    makeShift('d3', '2026-08-03', 17, 19, { role: 'Dinner', block: 'Dinner', points: 2 }),
    makeShift('b1', '2026-08-01', 8, 10, { role: 'Breakfast', block: 'Breakfast', points: 2 }),
    makeShift('b2', '2026-08-02', 8, 10, { role: 'Breakfast', block: 'Breakfast', points: 2 }),
    makeShift('b3', '2026-08-03', 8, 10, { role: 'Breakfast', block: 'Breakfast', points: 2 })
  ];

  // Everyone would rather do dinner than breakfast.
  const volunteers = [
    makeVolunteer('Ana', { d1: 1, d2: 2, d3: 3 }),
    makeVolunteer('Ben', { d2: 1, d3: 2, d1: 3 }),
    makeVolunteer('Cleo', { d3: 1, d1: 2, d2: 3 })
  ];

  return { shifts, volunteers };
}

describe('solveShiftAssignment - per-person block limits', () => {
  const dinnerIds = new Set(['d1', 'd2', 'd3']);

  it('lets one person take several dinners when nothing stops it', async () => {
    const { shifts, volunteers } = dinnerInstance();
    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      // A wide band and no limit: piling dinners onto one person is allowed.
      settings: makeSettings({ minPoints: 2, maxOver: 4, maxShifts: 4, guaranteeLevel: 0 }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);
    expect(result.assignments).toHaveLength(6);
  }, 60000);

  it('holds everyone to one dinner when the group is capped', async () => {
    const { shifts, volunteers } = dinnerInstance();
    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({
        minPoints: 2, maxOver: 4, maxShifts: 4, guaranteeLevel: 0,
        blockRules: { Dinner: { mode: 'limit', max: 1 } }
      }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);
    expect(result.assignments).toHaveLength(6);

    for (const count of countByVolunteer(result, dinnerIds).values()) {
      expect(count).toBeLessThanOrEqual(1);
    }
    // All three dinners still staffed, so each person took exactly one.
    expect([...countByVolunteer(result, dinnerIds).values()]).toHaveLength(3);
  }, 60000);

  it('allows two when the cap says two', async () => {
    const shifts = [
      makeShift('d1', '2026-08-01', 17, 19, { role: 'Dinner', block: 'Dinner', points: 2 }),
      makeShift('d2', '2026-08-02', 17, 19, { role: 'Dinner', block: 'Dinner', points: 2 }),
      makeShift('d3', '2026-08-03', 17, 19, { role: 'Dinner', block: 'Dinner', points: 2 }),
      makeShift('d4', '2026-08-04', 17, 19, { role: 'Dinner', block: 'Dinner', points: 2 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { d1: 1, d2: 2 }),
      makeVolunteer('Ben', { d3: 1, d4: 2 })
    ];

    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({
        minPoints: 4, maxOver: 0, maxShifts: 4, guaranteeLevel: 0,
        blockRules: { Dinner: { mode: 'limit', max: 2 } }
      }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);
    for (const count of countByVolunteer(result, new Set(['d1', 'd2', 'd3', 'd4'])).values()) {
      expect(count).toBe(2);
    }
  }, 60000);

  it('caps a block whose rows have different roles', async () => {
    const shifts = [
      makeShift('f1', '2026-08-01', 17, 19, { role: 'Dinner A', block: 'Feast', points: 2 }),
      makeShift('f2', '2026-08-02', 17, 19, { role: 'Dinner B', block: 'Feast', points: 2 }),
      makeShift('k1', '2026-08-01', 8, 10, { role: 'Kitchen', block: 'Kitchen', points: 2 }),
      makeShift('k2', '2026-08-02', 8, 10, { role: 'Kitchen', block: 'Kitchen', points: 2 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { f1: 1, f2: 2 }),
      makeVolunteer('Ben', { f2: 1, f1: 2 })
    ];

    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({
        minPoints: 4, maxOver: 0, maxShifts: 3, guaranteeLevel: 0,
        blockRules: { Feast: { mode: 'limit', max: 1 } }
      }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);
    for (const count of countByVolunteer(result, new Set(['f1', 'f2'])).values()) {
      expect(count).toBe(1);
    }
  }, 60000);

  it('explains a cap too tight to staff its own group', async () => {
    const shifts = [
      makeShift('d1', '2026-08-01', 17, 19, { role: 'Dinner', block: 'Dinner', capacity: 2, points: 2 }),
      makeShift('d2', '2026-08-02', 17, 19, { role: 'Dinner', block: 'Dinner', capacity: 2, points: 2 }),
      makeShift('d3', '2026-08-03', 17, 19, { role: 'Dinner', block: 'Dinner', capacity: 2, points: 2 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { d1: 1 }),
      makeVolunteer('Ben', { d2: 1 })
    ];
    // 6 slots, 2 people, at most 1 each covers 2 - impossible.
    const settings = makeSettings({
      minPoints: 6, maxOver: 0, maxShifts: 3, guaranteeLevel: 0,
      blockRules: { Dinner: { mode: 'limit', max: 1 } }
    });

    expect(checkSettingsFeasibility(volunteers, shifts, settings).feasible).toBe(false);
    expect(checkSettingsFeasibility(volunteers, shifts, settings).reason).toMatch(/only covers 2/);

    const result = await solveShiftAssignment({ shifts, volunteers, settings, highs });
    expect(result.status).toBe('infeasible');
    expect(result.infeasibilityDiagnosis?.issues.map(i => i.type)).toContain('block_limit_too_tight');
  }, 60000);
});

describe('hand edits against a block limit', () => {
  it('warns when an edit puts someone over the cap', () => {
    const { shifts, volunteers } = dinnerInstance();
    const issues = validateSchedule({
      shifts,
      volunteers,
      settings: makeSettings({
        minPoints: 2, maxOver: 4, maxShifts: 4, guaranteeLevel: 0,
        blockRules: { Dinner: { mode: 'limit', max: 1 } }
      }),
      assignments: [
        { volunteerName: 'Ana', shiftId: 'd1' },
        { volunteerName: 'Ana', shiftId: 'd2' },   // second dinner - over the cap
        { volunteerName: 'Cleo', shiftId: 'd3' },
        { volunteerName: 'Ben', shiftId: 'b1' },
        { volunteerName: 'Ben', shiftId: 'b2' },
        { volunteerName: 'Cleo', shiftId: 'b3' }
      ]
    });

    const over = issues.find(i => i.category === 'Over a block limit');
    expect(over?.volunteer).toBe('Ana');
    expect(over?.message).toMatch(/2 "Dinner" shifts, above the limit of 1/);
  });
});
