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
 * Blocks that actually oblige everyone to take part.
 *
 * A block only binds if it has room for the whole camp. When it holds fewer
 * slots than there are people, "everyone takes one" is arithmetically
 * impossible - so rather than refusing to schedule, the block stops obliging
 * anyone and its shifts are filled by preference like ordinary shifts. Whoever
 * gets one, gets one.
 *
 * This is the difference between a camp-wide rota and a job that simply has
 * fewer seats than bodies, and only the data can tell them apart.
 */
export function bindingFullCampBlocks(shifts: Shift[], volunteerCount: number): BlockSummary[] {
  return summarizeFullCampBlocks(shifts).filter(b => b.capacity >= volunteerCount);
}

/** Blocks named in the sheet that cannot hold the whole camp, so bind nobody. */
export function undersizedFullCampBlocks(shifts: Shift[], volunteerCount: number): BlockSummary[] {
  return summarizeFullCampBlocks(shifts).filter(b => b.capacity < volunteerCount);
}

/**
 * Hours every volunteer is committed to before any choice is made.
 *
 * Each binding block obliges everybody to take at least one of its shifts, so
 * the cheapest shift in each is a floor on everyone's workload. If that total
 * exceeds the maximum hours a person may be given, no schedule can exist -
 * worth saying plainly rather than letting the solver report a bare
 * "infeasible". Undersized blocks oblige nobody and so add nothing.
 */
export function mandatoryBlockHours(shifts: Shift[], volunteerCount: number): number {
  return bindingFullCampBlocks(shifts, volunteerCount).reduce((sum, b) => sum + b.minHours, 0);
}
