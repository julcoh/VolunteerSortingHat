import { describe, it, expect, beforeAll } from 'vitest';
import {
  solveShiftAssignment,
  shiftsOverlap,
  shiftsSequential,
  getSatisfactionWeight,
  maxConcurrentCapacity
} from '../shiftSolver';
import { loadHighs } from '../loadHighs.node';
import { makeShift, makeVolunteer, makeSettings } from '../testFixtures';
import type { HighsLike } from '../highsTypes';
import type { Shift, Volunteer, SolverResult } from '../../../types';

/**
 * Golden cases for the optimizer.
 *
 * These run the real HiGHS solver, so they check the model that actually
 * ships - not a reimplementation of it.
 */

let highs: HighsLike;

beforeAll(async () => {
  highs = await loadHighs();
}, 30000);

// A small schedule that has an exact, comfortable solution:
// 3 volunteers, 6 single-slot shifts, everyone needs 2 points.
function balancedInstance(): { shifts: Shift[]; volunteers: Volunteer[] } {
  const shifts = [
    makeShift('1', '2026-08-01', 8, 12),
    makeShift('2', '2026-08-01', 12, 16),
    makeShift('3', '2026-08-02', 8, 12),
    makeShift('4', '2026-08-02', 12, 16),
    makeShift('5', '2026-08-03', 8, 12),
    makeShift('6', '2026-08-03', 12, 16)
  ];

  const volunteers = [
    makeVolunteer('Ana', { '1': 1, '2': 2, '3': 3 }),
    makeVolunteer('Ben', { '3': 1, '4': 2, '5': 3 }),
    makeVolunteer('Cleo', { '5': 1, '6': 2, '1': 3 })
  ];

  return { shifts, volunteers };
}

function assignmentsByVolunteer(result: SolverResult): Map<string, string[]> {
  const byVolunteer = new Map<string, string[]>();
  for (const a of result.assignments) {
    byVolunteer.set(a.volunteerName, [...(byVolunteer.get(a.volunteerName) ?? []), a.shiftId]);
  }
  return byVolunteer;
}

describe('time overlap helpers', () => {
  const a = makeShift('a', '2026-08-01', 8, 12);
  const b = makeShift('b', '2026-08-01', 10, 14);
  const c = makeShift('c', '2026-08-01', 12, 16);
  const d = makeShift('d', '2026-08-02', 10, 14);

  it('detects overlapping shifts on the same day', () => {
    expect(shiftsOverlap(a, b)).toBe(true);
  });

  it('treats touching shifts as non-overlapping', () => {
    expect(shiftsOverlap(a, c)).toBe(false);
  });

  it('does not compare shifts on different days', () => {
    expect(shiftsOverlap(b, d)).toBe(false);
  });

  it('detects back-to-back shifts within the gap window', () => {
    expect(shiftsSequential(a, c, 2)).toBe(true);
    expect(shiftsSequential(c, a, 2)).toBe(false); // order matters
  });

  it('scores the top five choices from 5 down to 1', () => {
    expect(getSatisfactionWeight(1)).toBe(5);
    expect(getSatisfactionWeight(5)).toBe(1);
  });

  it('scores deeper choices above zero but below a fifth choice', () => {
    // A shift someone ranked 7th is worth more to them than one they never
    // asked for; scoring both as zero is what collapsed the fairness floor.
    expect(getSatisfactionWeight(6)).toBeGreaterThan(0);
    expect(getSatisfactionWeight(6)).toBeLessThan(getSatisfactionWeight(5));
    expect(getSatisfactionWeight(9)).toBeLessThan(getSatisfactionWeight(6));
    expect(getSatisfactionWeight(9)).toBeGreaterThan(0);
  });

  it('scores a shift nobody ranked as zero', () => {
    expect(getSatisfactionWeight(Infinity)).toBe(0);
  });
});

describe('maxConcurrentCapacity', () => {
  it('counts people needed at once on a single day', () => {
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12, { capacity: 2 }),
      makeShift('2', '2026-08-01', 10, 14, { capacity: 3 }),
      makeShift('3', '2026-08-01', 14, 16, { capacity: 5 })
    ];
    // 10:00-12:00 overlaps shifts 1 and 2 => 5. Shift 3 starts as 2 ends.
    expect(maxConcurrentCapacity(shifts)).toBe(5);
  });

  it('does not add up shifts that happen on different days', () => {
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12, { capacity: 4 }),
      makeShift('2', '2026-08-02', 8, 12, { capacity: 4 }),
      makeShift('3', '2026-08-03', 8, 12, { capacity: 4 })
    ];
    expect(maxConcurrentCapacity(shifts)).toBe(4);
  });

  it('keeps days apart even when their clock times share an epoch', () => {
    // Regression: sheets storing times as Excel serial fractions resolve every
    // shift against 1899-12-30, so a single timeline stacked the whole event
    // onto one day and reported a wildly inflated peak in the diagnosis.
    const excelTime = (hour: number) => new Date(1899, 11, 30, hour, 0, 0);
    const shifts = [
      { id: '1', date: '2026-08-01', role: 'A', startTime: excelTime(8), endTime: excelTime(12), capacity: 4, points: 2 },
      { id: '2', date: '2026-08-02', role: 'B', startTime: excelTime(8), endTime: excelTime(12), capacity: 4, points: 2 },
      { id: '3', date: '2026-08-03', role: 'C', startTime: excelTime(8), endTime: excelTime(12), capacity: 4, points: 2 }
    ];

    expect(maxConcurrentCapacity(shifts)).toBe(4);
  });

  it('treats a shift ending as another starts as non-concurrent', () => {
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12, { capacity: 3 }),
      makeShift('2', '2026-08-01', 12, 16, { capacity: 3 })
    ];
    expect(maxConcurrentCapacity(shifts)).toBe(3);
  });
});

describe('solveShiftAssignment - balanced schedule', () => {
  let result: SolverResult;
  const { shifts, volunteers } = balancedInstance();
  const settings = makeSettings({ minPoints: 2, maxOver: 1, maxShifts: 3, guaranteeLevel: 3 });

  beforeAll(async () => {
    result = await solveShiftAssignment({ shifts, volunteers, settings, highs });
  }, 60000);

  it('finds a solution', () => {
    expect(['optimal', 'feasible']).toContain(result.status);
  });

  it('fills every shift to capacity', () => {
    const counts = new Map<string, number>();
    for (const a of result.assignments) {
      counts.set(a.shiftId, (counts.get(a.shiftId) ?? 0) + 1);
    }
    for (const shift of shifts) {
      expect(counts.get(shift.id) ?? 0).toBe(shift.capacity);
    }
  });

  it('meets each volunteer\'s minimum points without exceeding the maximum', () => {
    const pointsById = new Map(shifts.map(s => [s.id, s.points]));
    for (const [name, assigned] of assignmentsByVolunteer(result)) {
      const total = assigned.reduce((sum, id) => sum + (pointsById.get(id) ?? 0), 0);
      expect(total, `${name} points`).toBeGreaterThanOrEqual(settings.minPoints);
      expect(total, `${name} points`).toBeLessThanOrEqual(settings.minPoints + settings.maxOver);
    }
  });

  it('gives every volunteer at least one shift from their top 3', () => {
    const byVolunteer = assignmentsByVolunteer(result);
    for (const volunteer of volunteers) {
      const assigned = byVolunteer.get(volunteer.name) ?? [];
      const ranks = assigned.map(id => volunteer.preferences.get(id) ?? Infinity);
      expect(Math.min(...ranks), `${volunteer.name} best rank`).toBeLessThanOrEqual(3);
    }
  });

  it('never assigns one person two shifts at the same time', () => {
    const shiftById = new Map(shifts.map(s => [s.id, s]));
    for (const assigned of assignmentsByVolunteer(result).values()) {
      for (let i = 0; i < assigned.length; i++) {
        for (let j = i + 1; j < assigned.length; j++) {
          expect(shiftsOverlap(shiftById.get(assigned[i])!, shiftById.get(assigned[j])!)).toBe(false);
        }
      }
    }
  });

  it('is reproducible for a given seed', async () => {
    const repeat = await solveShiftAssignment({ shifts, volunteers, settings, highs });
    expect(repeat.assignments).toEqual(result.assignments);
  }, 60000);
});

describe('solveShiftAssignment - overlapping shifts', () => {
  it('does not double-book a volunteer across overlapping shifts', async () => {
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12, { points: 2 }),
      makeShift('2', '2026-08-01', 10, 14, { points: 2 }),
      makeShift('3', '2026-08-02', 8, 12, { points: 2 }),
      makeShift('4', '2026-08-02', 10, 14, { points: 2 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { '1': 1, '3': 2 }),
      makeVolunteer('Ben', { '2': 1, '4': 2 })
    ];
    const settings = makeSettings({ minPoints: 4, maxOver: 0, maxShifts: 2, guaranteeLevel: 2 });

    const result = await solveShiftAssignment({ shifts, volunteers, settings, highs });

    expect(['optimal', 'feasible']).toContain(result.status);
    const shiftById = new Map(shifts.map(s => [s.id, s]));
    for (const assigned of assignmentsByVolunteer(result).values()) {
      expect(assigned).toHaveLength(2);
      expect(shiftsOverlap(shiftById.get(assigned[0])!, shiftById.get(assigned[1])!)).toBe(false);
    }
  }, 60000);
});

describe('solveShiftAssignment - loosening rather than failing', () => {
  it('widens the points band to staff every shift, and reports it', async () => {
    // 8 points of work, 2 volunteers, but the band pins everyone at exactly 2
    // points - one shift each, leaving half the schedule empty. The only way
    // to staff it is to let people work more than the settings allow.
    const shifts = [
      makeShift('1', '2026-08-01', 8, 10, { points: 2 }),
      makeShift('2', '2026-08-01', 12, 14, { points: 2 }),
      makeShift('3', '2026-08-02', 8, 10, { points: 2 }),
      makeShift('4', '2026-08-02', 12, 14, { points: 2 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { '1': 1, '2': 2, '3': 3, '4': 4 }),
      makeVolunteer('Ben', { '3': 1, '4': 2, '1': 3, '2': 4 })
    ];
    const settings = makeSettings({ minPoints: 2, maxOver: 0, maxShifts: 4, guaranteeLevel: 2 });

    const result = await solveShiftAssignment({ shifts, volunteers, settings, highs });

    expect(['optimal', 'feasible']).toContain(result.status);

    // Every slot staffed...
    expect(result.assignments).toHaveLength(4);

    // ...and the cost of doing so is stated rather than hidden.
    expect(result.autoAdjustments).toBeDefined();
    expect(result.autoAdjustments?.maxOverIncrease).toBeGreaterThan(0);
  }, 60000);
});

describe('solveShiftAssignment - genuinely impossible schedule', () => {
  it('reports infeasible with a diagnosis, not an error', async () => {
    // Five slots to fill, two people, nobody can be in two places at once.
    const shifts = [makeShift('1', '2026-08-01', 8, 12, { capacity: 5 })];
    const volunteers = [
      makeVolunteer('Ana', { '1': 1 }),
      makeVolunteer('Ben', { '1': 1 })
    ];
    const settings = makeSettings({ minPoints: 1, maxOver: 1, maxShifts: 2, guaranteeLevel: 1 });

    const result = await solveShiftAssignment({ shifts, volunteers, settings, highs });

    expect(result.status).toBe('infeasible');
    expect(result.infeasibilityDiagnosis?.issues.length).toBeGreaterThan(0);
  }, 60000);
});
