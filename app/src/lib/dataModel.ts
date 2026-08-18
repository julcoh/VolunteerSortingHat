import type { Shift, Volunteer } from '../types';

/**
 * Small shared facts about the input data.
 *
 * These are used by the parser, the validation on the Review page, the
 * feasibility checks and the solver itself, so they live in one place rather
 * than being re-derived (and drifting) in four.
 */

/**
 * Did this person actually submit preferences?
 *
 * Someone who never filled the form in is entered as a row with a name and no
 * rankings. They still have to work their share, but they have expressed no
 * opinion about which shifts - so every measure of preference quality has to
 * skip them, or their unavoidable score of zero drags the whole camp's
 * fairness floor down with it.
 */
export function hasSubmittedPreferences(volunteer: Volunteer): boolean {
  return volunteer.preferences.size > 0;
}

export function volunteersWithoutPreferences(volunteers: Volunteer[]): Volunteer[] {
  return volunteers.filter(v => !hasSubmittedPreferences(v));
}

export function volunteersWithPreferences(volunteers: Volunteer[]): Volunteer[] {
  return volunteers.filter(hasSubmittedPreferences);
}

/**
 * Group shifts into full-camp blocks, keyed by block name.
 *
 * Order follows the first appearance of each block in the Shifts sheet, so
 * anything shown to the user reads in the same order as their spreadsheet.
 * Any number of blocks is supported; shifts with no block are left out.
 */
export function getFullCampBlocks(shifts: Shift[]): Map<string, Shift[]> {
  const blocks = new Map<string, Shift[]>();
  for (const shift of shifts) {
    const name = shift.block?.trim();
    if (!name) continue;
    const existing = blocks.get(name);
    if (existing) existing.push(shift);
    else blocks.set(name, [shift]);
  }
  return blocks;
}

export interface BlockSummary {
  name: string;
  shifts: Shift[];
  /** Total slots across the block - how many people it can hold. */
  capacity: number;
  /** Workload of the cheapest shift in the block: what it costs to take part. */
  minHours: number;
  /** Workload of the dearest shift in the block. */
  maxHours: number;
}

export function summarizeFullCampBlocks(shifts: Shift[]): BlockSummary[] {
  return [...getFullCampBlocks(shifts).entries()].map(([name, blockShifts]) => ({
    name,
    shifts: blockShifts,
    capacity: blockShifts.reduce((sum, s) => sum + s.capacity, 0),
    minHours: Math.min(...blockShifts.map(s => s.points)),
    maxHours: Math.max(...blockShifts.map(s => s.points))
  }));
}

/**
 * Hours every volunteer is committed to before any choice is made.
 *
 * Each block obliges everybody to take at least one of its shifts, so the
 * cheapest shift in each block is a floor on everyone's workload. If that
 * total exceeds the maximum hours a person may be given, no schedule can
 * exist - worth saying plainly rather than letting the solver report a bare
 * "infeasible".
 */
export function mandatoryBlockHours(shifts: Shift[]): number {
  return summarizeFullCampBlocks(shifts).reduce((sum, b) => sum + b.minHours, 0);
}
