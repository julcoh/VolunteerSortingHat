/**
 * A realistic camp schedule, modelled on the sample camp 2025 input template.
 *
 * Two facts from that data drive this model:
 *   - Points track duration in hours almost exactly (2.0h = 2pt, 2.5h = 2.5pt).
 *   - The exception is short unpleasant chores: a 15-minute Trash run is worth
 *     1-2 points, i.e. weighted as if it took an hour or two.
 * So "hours per person" and "points per person" are close but not identical,
 * and both are reported when a camp is generated.
 */

export interface ShiftType {
  role: string;
  startHour: number;      // 24h clock, may be fractional
  durationHours: number;
  points: number;
  /** Relative desirability, used to shape volunteer preferences. */
  popularity: number;
}

/**
 * One day's roster, ordered through the day.
 *
 * Every shift must finish on the day it starts: the app has no representation
 * for an overnight shift and rejects one whose end time precedes its start.
 * assertNoOvernightShifts() below enforces that.
 */
export const DAY_ROSTER: ShiftType[] = [
  { role: 'Trash',          startHour: 2,    durationHours: 0.25, points: 1,   popularity: 0.15 },
  { role: 'Breakfast Prep', startHour: 8,    durationHours: 2,    points: 2,   popularity: 0.45 },
  { role: 'Bike Parking',   startHour: 10.5, durationHours: 2.5,  points: 2.5, popularity: 0.7 },
  { role: 'Ice Run',        startHour: 13,   durationHours: 1.5,  points: 1.5, popularity: 0.8 },
  { role: 'Greeter',        startHour: 15,   durationHours: 3,    points: 3,   popularity: 1.0 },
  { role: 'Dinner Prep',    startHour: 17,   durationHours: 2,    points: 2,   popularity: 0.75 },
  { role: 'Bartending',     startHour: 20,   durationHours: 2.5,  points: 2.5, popularity: 1.3 },
  { role: 'Bar Back',       startHour: 20,   durationHours: 2.5,  points: 2.5, popularity: 0.6 },
  { role: 'Drink Runners',  startHour: 22,   durationHours: 1.5,  points: 1.5, popularity: 0.9 },
  { role: 'Clean-Up',       startHour: 21,   durationHours: 2,    points: 2,   popularity: 0.25 }
];

/** Guards against generating input the app will reject. */
export function assertNoOvernightShifts(roster: ShiftType[] = DAY_ROSTER): void {
  for (const type of roster) {
    if (type.startHour + type.durationHours >= 24) {
      throw new Error(
        `Shift type "${type.role}" runs past midnight ` +
        `(${type.startHour} + ${type.durationHours}h). The app cannot express overnight shifts.`
      );
    }
  }
}

// Matches the real 2026 sample camp run: Friday Aug 28 through Sunday Sep 6.
export const EVENT_DAYS = 10;
export const EVENT_START = new Date('2026-08-28T00:00:00');

/** How volunteers choose what to rank. */
export type PreferencePattern =
  /** Popularity-weighted, the realistic middle case. */
  | 'mixed'
  /** Close to uniform - preferences spread evenly across the schedule. */
  | 'spread'
  /** Strongly concentrated on the few most popular roles. */
  | 'polarized';

/** Deterministic PRNG so every generated file can be reproduced from its seed. */
export class SeededRandom {
  private seed: number;

  constructor(seed: number) {
    this.seed = (seed * 2654435761) % 2147483647;
    if (this.seed <= 0) this.seed += 2147483646;
  }

  next(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  int(minInclusive: number, maxInclusive: number): number {
    return minInclusive + Math.floor(this.next() * (maxInclusive - minInclusive + 1));
  }

  /** Pick an index from weights, without replacement handled by the caller. */
  weightedIndex(weights: number[]): number {
    const total = weights.reduce((a, b) => a + b, 0);
    let roll = this.next() * total;
    for (let i = 0; i < weights.length; i++) {
      roll -= weights[i];
      if (roll <= 0) return i;
    }
    return weights.length - 1;
  }
}

export function formatDate(dayOffset: number): string {
  const d = new Date(EVENT_START.getTime() + dayOffset * 86400000);
  return d.toISOString().slice(0, 10);
}

export function formatTime(hour24: number): string {
  const totalMinutes = Math.round(hour24 * 60);
  const h24 = Math.floor(totalMinutes / 60) % 24;
  const m = totalMinutes % 60;
  const suffix = h24 < 12 ? 'AM' : 'PM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}
