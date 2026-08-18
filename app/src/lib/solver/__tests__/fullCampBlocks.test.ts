import { describe, it, expect, beforeAll } from 'vitest';
import { solveShiftAssignment } from '../shiftSolver';
import { loadHighs } from '../loadHighs.node';
import { makeShift, makeVolunteer, makeSettings } from '../testFixtures';
import { checkSettingsFeasibility, detectOptimalSettings } from '../feasibilityChecker';
import {
  getFullCampBlocks,
  summarizeFullCampBlocks,
  mandatoryBlockHours,
  bindingFullCampBlocks,
  undersizedFullCampBlocks
} from '../../dataModel';
import type { HighsLike } from '../highsTypes';
import type { Shift, Volunteer, SolverResult } from '../../../types';

/**
 * Full-camp blocks: groups of shifts everyone must take at least one of.
 *
 * These run the real solver, so they check the model that ships rather than a
 * restatement of the rule.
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

describe('block grouping helpers', () => {
  const shifts = [
    makeShift('1', '2026-08-01', 8, 10, { block: 'Cleanup' }),
    makeShift('2', '2026-08-01', 10, 12, { block: 'Cleanup', capacity: 2, points: 3 }),
    makeShift('3', '2026-08-01', 12, 14),
    makeShift('4', '2026-08-02', 8, 10, { block: 'Greeter', points: 2 })
  ];

  it('groups shifts by block name and leaves ordinary shifts out', () => {
    const blocks = getFullCampBlocks(shifts);
    expect([...blocks.keys()]).toEqual(['Cleanup', 'Greeter']);
    expect(blocks.get('Cleanup')!.map(s => s.id)).toEqual(['1', '2']);
  });

  it('measures each block by slots and by what taking part costs', () => {
    const [cleanup, greeter] = summarizeFullCampBlocks(shifts);
    expect(cleanup.capacity).toBe(3);
    expect(cleanup.minHours).toBe(1);
    expect(cleanup.maxHours).toBe(3);
    expect(greeter.capacity).toBe(1);
  });

  it('adds up the hours every block commits everyone to', () => {
    // Cheapest Cleanup shift (1) plus the only Greeter shift (2), for a camp
    // small enough that both blocks have room for everyone.
    expect(mandatoryBlockHours(shifts, 1)).toBe(3);
  });

  it('counts only blocks with room for the whole camp', () => {
    // Cleanup holds 3, Greeter holds 1. At 2 volunteers only Cleanup binds.
    expect(bindingFullCampBlocks(shifts, 2).map(b => b.name)).toEqual(['Cleanup']);
    expect(undersizedFullCampBlocks(shifts, 2).map(b => b.name)).toEqual(['Greeter']);
    expect(mandatoryBlockHours(shifts, 2)).toBe(1);
  });

  it('treats a block that cannot hold the camp as binding nobody', () => {
    expect(bindingFullCampBlocks(shifts, 99)).toEqual([]);
    expect(mandatoryBlockHours(shifts, 99)).toBe(0);
  });

  it('reports no blocks for a schedule that uses none', () => {
    expect(summarizeFullCampBlocks([makeShift('1', '2026-08-01', 8, 10)])).toEqual([]);
  });
});

/**
 * Three volunteers, nine single-slot shifts, four hours each.
 *
 * The point of the fixture is that the block is *avoidable*: left alone, the
 * best schedule gives Ana the two four-hour shifts she ranked and stacks all
 * three cleanups on Cleo, who actually ranked them. Only the block rule pulls
 * Ana into one.
 */
function blockInstance(): { shifts: Shift[]; volunteers: Volunteer[] } {
  const shifts = [
    makeShift('c1', '2026-08-01', 8, 9, { block: 'Cleanup', role: 'Cleanup', points: 1 }),
    makeShift('c2', '2026-08-02', 8, 9, { block: 'Cleanup', role: 'Cleanup', points: 1 }),
    makeShift('c3', '2026-08-03', 8, 9, { block: 'Cleanup', role: 'Cleanup', points: 1 }),
    makeShift('k1', '2026-08-01', 12, 14, { points: 2 }),
    makeShift('k2', '2026-08-02', 12, 14, { points: 2 }),
    makeShift('k3', '2026-08-03', 12, 14, { points: 2 }),
    makeShift('k4', '2026-08-01', 18, 19, { points: 1 }),
    makeShift('k5', '2026-08-02', 18, 19, { points: 1 }),
    makeShift('k6', '2026-08-03', 18, 19, { points: 1 })
  ];

  const volunteers = [
    makeVolunteer('Ana', { k1: 1, k2: 2 }),
    makeVolunteer('Ben', { k3: 1, k4: 2, k5: 3 }),
    makeVolunteer('Cleo', { k6: 1, c1: 2, c2: 3, c3: 4 })
  ];

  return { shifts, volunteers };
}

describe('solveShiftAssignment - full-camp blocks', () => {
  it('gives every volunteer a shift from the block, even unranked', async () => {
    const { shifts, volunteers } = blockInstance();
    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({ minPoints: 4, maxOver: 0, maxShifts: 4, guaranteeLevel: 2 }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);

    const byVolunteer = assignmentsByVolunteer(result);
    const blockIds = new Set(['c1', 'c2', 'c3']);
    for (const volunteer of volunteers) {
      const assigned = byVolunteer.get(volunteer.name) ?? [];
      expect(assigned.filter(id => blockIds.has(id)).length).toBeGreaterThanOrEqual(1);
    }
  }, 60000);

  it('applies every block when there is more than one', async () => {
    // Same shape as above with a second block: Ana could otherwise cover her
    // four hours from k1 and k2 alone and skip both blocks.
    const shifts = [
      makeShift('c1', '2026-08-01', 8, 9, { block: 'Cleanup', points: 1 }),
      makeShift('c2', '2026-08-02', 8, 9, { block: 'Cleanup', points: 1 }),
      makeShift('g1', '2026-08-01', 10, 11, { block: 'Greeter', points: 1 }),
      makeShift('g2', '2026-08-02', 10, 11, { block: 'Greeter', points: 1 }),
      makeShift('k1', '2026-08-01', 14, 16, { points: 2 }),
      makeShift('k2', '2026-08-02', 14, 16, { points: 2 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { k1: 1, k2: 2 }),
      makeVolunteer('Ben', { c1: 1, c2: 2, g1: 3, g2: 4 })
    ];

    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({ minPoints: 4, maxOver: 0, maxShifts: 4, guaranteeLevel: 2 }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);

    const byVolunteer = assignmentsByVolunteer(result);
    for (const volunteer of volunteers) {
      const assigned = new Set(byVolunteer.get(volunteer.name) ?? []);
      expect(['c1', 'c2'].some(id => assigned.has(id))).toBe(true);
      expect(['g1', 'g2'].some(id => assigned.has(id))).toBe(true);
    }
  }, 60000);

  it('names the blocks when two blocks only offer shifts that collide in time', async () => {
    // Everyone must take one shift from A and one from B, but every A shift
    // overlaps every B shift - nobody can attend both.
    const shifts = [
      makeShift('a1', '2026-08-01', 8, 10, { block: 'Morning Watch', capacity: 2 }),
      makeShift('b1', '2026-08-01', 9, 11, { block: 'Gate Duty', capacity: 2 }),
      makeShift('k1', '2026-08-02', 8, 10, { capacity: 2, points: 2 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { k1: 1 }),
      makeVolunteer('Ben', { k1: 2 })
    ];

    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({ minPoints: 3, maxOver: 1, maxShifts: 3, guaranteeLevel: 0 }),
      highs
    });

    expect(result.status).toBe('infeasible');
    const conflict = result.infeasibilityDiagnosis?.issues.find(i => i.type === 'block_conflict');
    expect(conflict).toBeDefined();
    expect(conflict!.description).toMatch(/Morning Watch/);
    expect(conflict!.description).toMatch(/Gate Duty/);
  }, 60000);

  it('fills a block too small for the camp instead of refusing to schedule', async () => {
    // One cleanup slot, three volunteers. "Everyone takes one" is impossible,
    // so the block must stop obliging anyone rather than fail the whole run.
    const shifts = [
      makeShift('c1', '2026-08-01', 8, 10, { block: 'Cleanup' }),
      makeShift('k1', '2026-08-01', 14, 16, { capacity: 3 }),
      makeShift('k2', '2026-08-02', 14, 16, { capacity: 3 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { k1: 1 }),
      makeVolunteer('Ben', { k1: 1 }),
      makeVolunteer('Cleo', { k2: 1 })
    ];

    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({ minPoints: 2, maxOver: 1, maxShifts: 3, guaranteeLevel: 0 }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);

    // The single slot is still staffed - by exactly one person.
    const onCleanup = result.assignments.filter(a => a.shiftId === 'c1');
    expect(onCleanup).toHaveLength(1);
  }, 60000);

  it('binds the blocks that fit while leaving an undersized one loose', async () => {
    // "Cleanup" holds all three; "Gate" holds one. Everyone owes Cleanup a
    // shift; nobody owes Gate one.
    const shifts = [
      makeShift('c1', '2026-08-01', 8, 9, { block: 'Cleanup', capacity: 3, points: 1 }),
      makeShift('g1', '2026-08-01', 12, 13, { block: 'Gate', capacity: 1, points: 1 }),
      makeShift('k1', '2026-08-02', 8, 10, { capacity: 3, points: 2 }),
      makeShift('k2', '2026-08-03', 8, 10, { capacity: 2, points: 2 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { k1: 1 }),
      makeVolunteer('Ben', { k1: 2 }),
      makeVolunteer('Cleo', { k2: 1 })
    ];

    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings: makeSettings({ minPoints: 3, maxOver: 1.5, maxShifts: 4, guaranteeLevel: 0 }),
      highs
    });

    expect(['optimal', 'feasible']).toContain(result.status);

    const onCleanup = new Set(result.assignments.filter(a => a.shiftId === 'c1').map(a => a.volunteerName));
    expect(onCleanup.size).toBe(3);  // the binding block still covers everyone
    expect(result.assignments.filter(a => a.shiftId === 'g1')).toHaveLength(1);
  }, 60000);
});

describe('settings detection with full-camp blocks', () => {
  const shifts = [
    makeShift('c1', '2026-08-01', 8, 10, { block: 'Cleanup', points: 2, capacity: 2 }),
    makeShift('g1', '2026-08-01', 12, 14, { block: 'Greeter', points: 2, capacity: 2 }),
    makeShift('k1', '2026-08-02', 8, 10, { points: 2, capacity: 2 })
  ];
  const volunteers = [
    makeVolunteer('Ana', { k1: 1 }),
    makeVolunteer('Ben', { k1: 1 })
  ];

  it('never recommends fewer shifts per person than there are blocks', () => {
    const detected = detectOptimalSettings(volunteers, shifts);
    expect(detected.maxShifts).toBeGreaterThanOrEqual(2);
    expect(detected.maxShiftsRange.min).toBeGreaterThanOrEqual(2);
  });

  it('leaves room in the hours band for the shifts the blocks force', () => {
    const detected = detectOptimalSettings(volunteers, shifts);
    expect(detected.minPoints + detected.maxOver)
      .toBeGreaterThanOrEqual(mandatoryBlockHours(shifts, volunteers.length));
  });

  it('rejects a shift cap below the number of blocks', () => {
    const check = checkSettingsFeasibility(volunteers, shifts, {
      minPoints: 4, maxOver: 2, maxShifts: 1
    });
    expect(check.feasible).toBe(false);
    expect(check.reason).toMatch(/full-camp blocks/i);
  });

  it('rejects an hours ceiling below what the blocks commit everyone to', () => {
    const check = checkSettingsFeasibility(volunteers, shifts, {
      minPoints: 2, maxOver: 0.5, maxShifts: 5
    });
    expect(check.feasible).toBe(false);
    expect(check.reason).toMatch(/commit everyone/i);
  });

  it('accepts a block with fewer slots than volunteers - it simply binds nobody', () => {
    const tight = [
      makeShift('c1', '2026-08-01', 8, 10, { block: 'Cleanup', points: 2, capacity: 1 }),
      makeShift('k1', '2026-08-02', 8, 10, { points: 2, capacity: 4 })
    ];
    const check = checkSettingsFeasibility(volunteers, tight, {
      minPoints: 4, maxOver: 2, maxShifts: 5
    });
    expect(check.feasible).toBe(true);
  });

  it('ignores an undersized block when checking the shift cap', () => {
    // Two blocks named, but only one has room for both volunteers - so a cap
    // of 1 shift is fine, not a conflict.
    const mixed = [
      makeShift('c1', '2026-08-01', 8, 10, { block: 'Cleanup', points: 4, capacity: 2 }),
      makeShift('g1', '2026-08-01', 12, 14, { block: 'Gate', points: 4, capacity: 1 })
    ];
    const check = checkSettingsFeasibility(volunteers, mixed, {
      minPoints: 4, maxOver: 2, maxShifts: 1
    });
    expect(check.feasible).toBe(true);
  });
});
