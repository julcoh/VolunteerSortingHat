import { describe, it, expect, beforeAll } from 'vitest';
import { solveShiftAssignment, shiftsOverlap } from '../shiftSolver';
import { loadHighs } from '../loadHighs.node';
import { makeSettings } from '../testFixtures';
import { detectOptimalSettings } from '../feasibilityChecker';
import { bindingFullCampBlocks, hasSubmittedPreferences } from '../../dataModel';
import type { HighsLike } from '../highsTypes';
import type { Shift, Volunteer, SolverResult, Settings } from '../../../types';

/**
 * Randomized battery: generated camps, solved for real, checked against every
 * promise the app makes. Each scenario uses a fixed seed, so failures are
 * reproducible, but the instances are messy in the way real data is - uneven
 * capacities, overlapping times, unpopular shifts, blank forms, pre-assigned
 * hours, and full-camp blocks in varying combinations.
 *
 * The invariants checked are the app's actual contract:
 *   1. every shift filled exactly to capacity
 *   2. nobody double-booked onto overlapping shifts
 *   3. everyone has at least one shift from every full-camp block
 *   4. everyone's hours inside their personal band, as widened by whatever
 *      the result *reports* it widened - never silently
 *   5. nobody over the (possibly relaxed) shift cap
 *   6. the preference guarantee holds at the level the result reports
 */

let highs: HighsLike;

beforeAll(async () => {
  highs = await loadHighs();
}, 30000);

class Rng {
  private s: number;
  constructor(seed: number) { this.s = seed; }
  next(): number {
    this.s = (this.s * 1103515245 + 12345) & 0x7fffffff;
    return this.s / 0x7fffffff;
  }
  int(min: number, max: number): number {
    return Math.floor(this.next() * (max - min + 1)) + min;
  }
  pick<T>(arr: T[]): T { return arr[this.int(0, arr.length - 1)]; }
}

interface CampSpec {
  seed: number;
  volunteers: number;
  blocks: number;          // number of full-camp blocks
  blockSpare: number;      // extra slots per block beyond the headcount
  blankForms: number;      // volunteers who submitted nothing
  preAssigned: number;     // volunteers with hours already worked elsewhere
}

function generateCamp(spec: CampSpec): { shifts: Shift[]; volunteers: Volunteer[] } {
  const rng = new Rng(spec.seed);
  const shifts: Shift[] = [];
  const days = ['2026-08-20', '2026-08-21', '2026-08-22', '2026-08-23'];
  let id = 0;

  const addShift = (day: string, startHour: number, hours: number, capacity: number, block?: string) => {
    id++;
    shifts.push({
      id: String(id),
      date: day,
      role: block ?? `Role ${id}`,
      startTime: new Date(`${day}T${String(startHour).padStart(2, '0')}:00:00`),
      endTime: new Date(`${day}T${String(startHour + 2).padStart(2, '0')}:00:00`),
      capacity,
      points: hours,
      block
    });
  };

  // Full-camp blocks: one shift per day, capacities summing to headcount plus
  // the requested spare, hours varying so "cheapest shift" is meaningful.
  for (let b = 0; b < spec.blocks; b++) {
    const perDay = Math.ceil((spec.volunteers + spec.blockSpare) / days.length);
    let remaining = spec.volunteers + spec.blockSpare;
    for (const day of days) {
      const cap = Math.min(perDay, remaining);
      if (cap <= 0) break;
      addShift(day, 8 + b * 3, rng.pick([1, 1, 1.5, 2]), cap, `Block ${b + 1}`);
      remaining -= cap;
    }
  }

  // Ordinary shifts: enough hours that the fair share sits around 4-6 per
  // person. Some deliberately share start times so overlaps exist.
  const blockHours = shifts.reduce((s, sh) => s + sh.points * sh.capacity, 0);
  const targetTotal = spec.volunteers * 5;
  let added = 0;
  while (blockHours + added < targetTotal) {
    const day = rng.pick(days);
    const start = rng.pick([9, 12, 12, 15, 18, 18, 21]);
    const hours = rng.pick([1, 1.5, 2, 2, 2.5]);
    const cap = rng.int(1, 3);
    addShift(day, start, hours, cap);
    added += hours * cap;
  }

  const volunteers: Volunteer[] = [];
  for (let v = 0; v < spec.volunteers; v++) {
    const name = `Vol ${v + 1}`;
    const preferences = new Map<string, number>();
    if (v >= spec.blankForms) {
      // Rank 5 distinct shifts, biased toward ordinary ones but sometimes a
      // block shift - people do rank those.
      const pool = shifts.filter(() => true);
      let rank = 1;
      const chosen = new Set<string>();
      while (rank <= 5 && chosen.size < pool.length) {
        const shift = rng.pick(pool);
        if (chosen.has(shift.id)) continue;
        chosen.add(shift.id);
        preferences.set(shift.id, rank++);
      }
    }
    volunteers.push({
      name,
      preAssignedPoints: v < spec.blankForms + spec.preAssigned && v >= spec.blankForms ? rng.pick([1, 1.5, 2]) : 0,
      preferences
    });
  }

  return { shifts, volunteers };
}

function detectedSettings(shifts: Shift[], volunteers: Volunteer[], seed: number): Settings {
  const d = detectOptimalSettings(volunteers, shifts);
  return makeSettings({
    minPoints: d.minPoints,
    maxOver: d.maxOver,
    maxShifts: d.maxShifts,
    guaranteeLevel: d.guaranteeLevel,
    seed
  });
}

/** Assert every promise the result makes actually holds in the schedule. */
function checkInvariants(
  result: SolverResult,
  shifts: Shift[],
  volunteers: Volunteer[],
  settings: Settings
): void {
  expect(['optimal', 'feasible']).toContain(result.status);

  const shiftById = new Map(shifts.map(s => [s.id, s]));
  const byVolunteer = new Map<string, string[]>();
  const byShift = new Map<string, string[]>();
  for (const a of result.assignments) {
    byVolunteer.set(a.volunteerName, [...(byVolunteer.get(a.volunteerName) ?? []), a.shiftId]);
    byShift.set(a.shiftId, [...(byShift.get(a.shiftId) ?? []), a.volunteerName]);
  }

  // 1. Every shift filled exactly to capacity.
  for (const shift of shifts) {
    expect((byShift.get(shift.id) ?? []).length, `shift ${shift.id} fill`).toBe(shift.capacity);
  }

  // How far the result *says* it widened things.
  const relax = result.relaxation;
  const extra = result.autoAdjustments?.maxOverIncrease ?? 0;
  const minMult = relax?.minPointsMultiplier ?? 1;
  const maxPtsMult = relax ? (relax.level === 'minimal' ? 2.0 : 1.5) : 1;
  const shiftCap = Math.ceil(settings.maxShifts * (relax?.maxShiftsMultiplier ?? 1));
  const guarantee = result.autoAdjustments?.guaranteeLoweredTo ?? settings.guaranteeLevel;

  for (const vol of volunteers) {
    const assigned = byVolunteer.get(vol.name) ?? [];
    const assignedShifts = assigned.map(id => shiftById.get(id)!);
    const hours = assignedShifts.reduce((s, sh) => s + sh.points, 0);
    const effMin = Math.max(0, settings.minPoints - vol.preAssignedPoints);

    // 2. No double-booking.
    for (let i = 0; i < assignedShifts.length; i++) {
      for (let j = i + 1; j < assignedShifts.length; j++) {
        expect(
          shiftsOverlap(assignedShifts[i], assignedShifts[j]),
          `${vol.name}: ${assignedShifts[i].id} overlaps ${assignedShifts[j].id}`
        ).toBe(false);
      }
    }

    // 3. One shift from every block big enough to hold the camp. Smaller
    // blocks oblige nobody.
    for (const block of bindingFullCampBlocks(shifts, volunteers.length, settings.blockRules)) {
      const ids = new Set(block.shifts.map(s => s.id));
      expect(
        assigned.some(id => ids.has(id)),
        `${vol.name} missing block ${block.name}`
      ).toBe(true);
    }

    // 4. Hours inside the reported band. The scaled-integer model rounds the
    // floor down and the ceiling up to the nearest 0.1, so allow that much.
    const floor = effMin * minMult;
    const ceiling = (effMin + settings.maxOver) * maxPtsMult + extra;
    expect(hours, `${vol.name} hours ${hours} below floor ${floor}`).toBeGreaterThanOrEqual(floor - 0.11);
    expect(hours, `${vol.name} hours ${hours} above ceiling ${ceiling}`).toBeLessThanOrEqual(ceiling + 0.11);

    // 5. Shift cap.
    expect(assigned.length, `${vol.name} shift count`).toBeLessThanOrEqual(shiftCap);
    expect(assigned.length, `${vol.name} got nothing`).toBeGreaterThanOrEqual(1);

    // 6. Guarantee, at the level the result reports, for people who ranked
    // shifts and have any option at that level.
    if (guarantee > 0 && hasSubmittedPreferences(vol)) {
      const hasOption = [...vol.preferences.values()].some(r => r <= guarantee);
      if (hasOption) {
        const got = assigned.some(id => (vol.preferences.get(id) ?? Infinity) <= guarantee);
        expect(got, `${vol.name} missed top-${guarantee} guarantee`).toBe(true);
      }
    }
  }
}

const SCENARIOS: { name: string; spec: CampSpec }[] = [
  { name: 'plain camp, no blocks, everyone ranked', spec: { seed: 101, volunteers: 12, blocks: 0, blockSpare: 0, blankForms: 0, preAssigned: 0 } },
  { name: 'one block sized exactly to the camp, two blank forms', spec: { seed: 202, volunteers: 14, blocks: 1, blockSpare: 0, blankForms: 2, preAssigned: 0 } },
  { name: 'three blocks, everyone ranked', spec: { seed: 303, volunteers: 12, blocks: 3, blockSpare: 0, blankForms: 0, preAssigned: 0 } },
  { name: 'two blocks, three blank forms, pre-assigned hours', spec: { seed: 404, volunteers: 15, blocks: 2, blockSpare: 1, blankForms: 3, preAssigned: 2 } },
  { name: 'block with spare slots - some people take two', spec: { seed: 505, volunteers: 10, blocks: 1, blockSpare: 6, blankForms: 1, preAssigned: 0 } },
  { name: 'a third of the camp submitted nothing', spec: { seed: 606, volunteers: 12, blocks: 1, blockSpare: 0, blankForms: 4, preAssigned: 0 } },
  { name: 'bigger camp, two blocks, mixed everything', spec: { seed: 707, volunteers: 24, blocks: 2, blockSpare: 2, blankForms: 3, preAssigned: 3 } }
];

describe('randomized battery - generated camps against the full contract', () => {
  for (const { name, spec } of SCENARIOS) {
    it(name, async () => {
      const { shifts, volunteers } = generateCamp(spec);
      const settings = detectedSettings(shifts, volunteers, spec.seed);

      const result = await solveShiftAssignment({ shifts, volunteers, settings, highs });

      checkInvariants(result, shifts, volunteers, settings);
    }, 120000);
  }
});
