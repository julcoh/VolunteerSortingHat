import { describe, it, expect } from 'vitest';
import { detectMinimumGuarantee, detectOptimalSettings, checkSettingsFeasibility } from '../feasibilityChecker';
import { makeShift, makeVolunteer } from '../testFixtures';

describe('detectMinimumGuarantee', () => {
  it('reports top-1 when everyone can have their first choice', () => {
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12),
      makeShift('2', '2026-08-01', 12, 16)
    ];
    const volunteers = [
      makeVolunteer('Ana', { '1': 1, '2': 2 }),
      makeVolunteer('Ben', { '2': 1, '1': 2 })
    ];

    expect(detectMinimumGuarantee(volunteers, shifts).level).toBe(1);
  });

  it('needs a deeper guarantee when volunteers compete for one shift', () => {
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12, { capacity: 1 }),
      makeShift('2', '2026-08-01', 12, 16, { capacity: 1 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { '1': 1, '2': 2 }),
      makeVolunteer('Ben', { '1': 1, '2': 2 })
    ];

    // Both want shift 1 first; one of them has to be satisfied by their #2.
    expect(detectMinimumGuarantee(volunteers, shifts).level).toBe(2);
  });

  it('returns 0 when someone cannot be matched at all', () => {
    const shifts = [makeShift('1', '2026-08-01', 8, 12, { capacity: 1 })];
    const volunteers = [
      makeVolunteer('Ana', { '1': 1 }),
      makeVolunteer('Ben', { '1': 1 })
    ];

    expect(detectMinimumGuarantee(volunteers, shifts).level).toBe(0);
  });
});

describe('detectOptimalSettings', () => {
  it('centres the allowed workload band on the fair share', () => {
    const shifts = [
      makeShift('1', '2026-08-01', 8, 12, { points: 2, capacity: 2 }),
      makeShift('2', '2026-08-01', 12, 16, { points: 2, capacity: 2 })
    ];
    const volunteers = [
      makeVolunteer('Ana', { '1': 1, '2': 2 }),
      makeVolunteer('Ben', { '2': 1, '1': 2 })
    ];

    const detected = detectOptimalSettings(volunteers, shifts);

    // 8 points across 2 volunteers = a fair share of 4 each. The band must
    // straddle that: [3, 4.5] contains 4, so a valid assignment can exist.
    expect(detected.minPoints).toBe(3);
    expect(detected.maxOver).toBe(1.5);
    expect(detected.minPoints + detected.maxOver).toBeGreaterThan(4);
    expect(detected.maxShifts).toBeGreaterThanOrEqual(2);
  });

  it('keeps the band above the fair share for heavier workloads', () => {
    // Regression: the old rule (85% of fair share + a flat 1.5) put the
    // ceiling below the fair share once it passed ~9 points, making every
    // such camp infeasible before the solver started.
    const shifts = Array.from({ length: 20 }, (_, i) =>
      makeShift(String(i + 1), '2026-08-01', 8, 11, { points: 3, capacity: 3 })
    );
    const volunteers = Array.from({ length: 20 }, (_, i) =>
      makeVolunteer(`V${i}`, { '1': 1, '2': 2 })
    );

    const detected = detectOptimalSettings(volunteers, shifts);
    const fairShare = 20 * 3 * 3 / 20;  // 9 points per person

    expect(detected.minPoints).toBeLessThanOrEqual(fairShare);
    expect(detected.minPoints + detected.maxOver).toBeGreaterThan(fairShare);
  });

  it('falls back to safe defaults with no data', () => {
    const detected = detectOptimalSettings([], []);
    expect(detected.minPoints).toBe(6);
    expect(detected.guaranteeLevel).toBe(0);
  });
});

describe('checkSettingsFeasibility', () => {
  const shifts = [
    makeShift('1', '2026-08-01', 8, 12, { points: 2 }),
    makeShift('2', '2026-08-01', 12, 16, { points: 2 })
  ];
  const volunteers = [makeVolunteer('Ana', { '1': 1 }), makeVolunteer('Ben', { '2': 1 })];

  it('accepts settings the data can support', () => {
    expect(checkSettingsFeasibility(volunteers, shifts, { minPoints: 2, maxShifts: 2 }).feasible).toBe(true);
  });

  it('rejects a minimum that exceeds the points available', () => {
    const check = checkSettingsFeasibility(volunteers, shifts, { minPoints: 10, maxShifts: 2 });
    expect(check.feasible).toBe(false);
    expect(check.reason).toMatch(/add up to 4.0 hours/i);
  });

  it('rejects a band whose ceiling sits below the fair share', () => {
    // 4 points across 2 volunteers = a fair share of 2 each. Capping everyone
    // at 1.5 makes the required average unreachable, however preferences fall.
    const check = checkSettingsFeasibility(volunteers, shifts, { minPoints: 1, maxOver: 0.5, maxShifts: 4 });
    expect(check.feasible).toBe(false);
    expect(check.reason).toMatch(/average person works/i);
  });

  it('accepts a band that contains the fair share', () => {
    const check = checkSettingsFeasibility(volunteers, shifts, { minPoints: 1, maxOver: 2, maxShifts: 4 });
    expect(check.feasible).toBe(true);
  });

  it('rejects a shift cap too low to reach the minimum', () => {
    // Enough points exist overall (8 across 4 shifts), but nobody can reach
    // 4 points while capped at a single 2-point shift.
    const fourShifts = [
      ...shifts,
      makeShift('3', '2026-08-02', 8, 12, { points: 2 }),
      makeShift('4', '2026-08-02', 12, 16, { points: 2 })
    ];
    const check = checkSettingsFeasibility(volunteers, fourShifts, { minPoints: 4, maxShifts: 1 });
    expect(check.feasible).toBe(false);
    expect(check.reason).toMatch(/too few to reach/i);
  });
});
