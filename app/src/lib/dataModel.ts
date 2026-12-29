import type { Shift, Volunteer, Settings, BlockRule, BlockRules } from '../types';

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

/** Compare skills the way people type them: case and stray spaces ignored. */
function skillKey(skill: string): string {
  return skill.trim().toLowerCase();
}

/** Why somebody cannot take a shift, or null when they can. */
export type WorkBlocker = 'unavailable' | 'not-arrived' | 'gone' | 'missing-skill';

/**
 * Can this person do this shift at all?
 *
 * The single definition of availability and qualifications. The solver, the
 * detection of sensible settings, the checks on the Review page and the
 * validation of hand edits all ask here, so they cannot disagree.
 */
export function whyCannotWork(volunteer: Volunteer, shift: Shift): WorkBlocker | null {
  if (volunteer.unavailable?.has(shift.id)) return 'unavailable';
  if (volunteer.arrives && shift.startTime < volunteer.arrives) return 'not-arrived';
  if (volunteer.leaves && shift.endTime > volunteer.leaves) return 'gone';
  if (shift.requires?.length) {
    const has = new Set((volunteer.skills ?? []).map(skillKey));
    if (!shift.requires.every(skill => has.has(skillKey(skill)))) return 'missing-skill';
  }
  return null;
}

export function canWork(volunteer: Volunteer, shift: Shift): boolean {
  return whyCannotWork(volunteer, shift) === null;
}

/** Do two shifts happen at the same time? Touching end to start does not count. */
export function shiftsOverlap(a: Shift, b: Shift): boolean {
  return a.startTime < b.endTime && b.startTime < a.endTime;
}

/** Does `b` start within `gapHours` of `a` finishing? */
export function shiftsSequential(a: Shift, b: Shift, gapHours: number): boolean {
  const gap = b.startTime.getTime() - a.endTime.getTime();
  return gap >= 0 && gap <= gapHours * 60 * 60 * 1000;
}

/**
 * The most hours this person could work, given what they are able to do and
 * that they can only be in one place at a time.
 *
 * Classic weighted interval scheduling: walk the shifts in order of finishing
 * time, and for each decide whether it beats skipping it.
 */
export function reachableHours(volunteer: Volunteer, shifts: Shift[]): number {
  const options = shifts
    .filter(s => canWork(volunteer, s))
    .sort((a, b) => a.endTime.getTime() - b.endTime.getTime());
  const best: number[] = [0];
  options.forEach((shift, i) => {
    let previous = i;
    while (previous > 0 && options[previous - 1].endTime > shift.startTime) previous--;
    best.push(Math.max(best[i], best[previous] + shift.points));
  });
  return best[options.length];
}

/**
 * The hours one person must be given, and the most they may be given.
 *
 * Hours worked elsewhere come off the minimum. Somebody who is only around for
 * part of the event is asked for no more than they could possibly do.
 */
export function hoursBand(
  volunteer: Volunteer,
  shifts: Shift[],
  settings: Pick<Settings, 'minPoints' | 'maxOver'>
): { min: number; max: number } {
  const wanted = Math.max(0, settings.minPoints - volunteer.preAssignedPoints);
  return {
    min: Math.min(wanted, reachableHours(volunteer, shifts)),
    max: wanted + settings.maxOver
  };
}

/**
 * Blocks: the one way shifts are grouped.
 *
 * A block is whatever the Block column says, and nothing else. Grouping by
 * Role was tried and dropped: it invented groups out of wording the user never
 * meant as a group, and split one job whose rows happened to be phrased
 * differently. A single explicit column is easier to reason about and to fix -
 * if two rows should be one group, give them the same block name.
 *
 * What a block *means* is chosen per block on the Review page: either everyone
 * takes at least one of its shifts, or nobody takes more than N.
 */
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

/** Every named block, in the order they first appear in the Shifts sheet. */
export function getBlocks(shifts: Shift[]): BlockSummary[] {
  const blocks = new Map<string, BlockSummary>();
  for (const shift of shifts) {
    const name = shift.block?.trim();
    if (!name) continue;
    const existing = blocks.get(name);
    if (existing) {
      existing.shifts.push(shift);
      existing.capacity += shift.capacity;
      existing.minHours = Math.min(existing.minHours, shift.points);
      existing.maxHours = Math.max(existing.maxHours, shift.points);
    } else {
      blocks.set(name, {
        name,
        shifts: [shift],
        capacity: shift.capacity,
        minHours: shift.points,
        maxHours: shift.points
      });
    }
  }
  return [...blocks.values()];
}

/**
 * What a block means, defaulting to the full-camp rule.
 *
 * The default matters for files written before rules were selectable, where a
 * Block column meant "everyone takes one" and nothing else.
 */
export function blockRuleFor(name: string, rules: BlockRules | undefined): BlockRule {
  return rules?.[name] ?? { mode: 'full-camp' };
}

/**
 * Blocks that actually oblige everyone to take part.
 *
 * A full-camp block only binds if it has room for the whole camp. When it
 * holds fewer slots than there are people, "everyone takes one" is
 * arithmetically impossible - so rather than refusing to schedule, the block
 * stops obliging anyone and its shifts are filled by preference like ordinary
 * shifts. Whoever gets one, gets one.
 */
export function bindingFullCampBlocks(
  shifts: Shift[],
  volunteerCount: number,
  rules?: BlockRules
): BlockSummary[] {
  return getBlocks(shifts).filter(
    b => blockRuleFor(b.name, rules).mode === 'full-camp' && b.capacity >= volunteerCount
  );
}

/** Full-camp blocks that cannot hold the whole camp, so bind nobody. */
export function undersizedFullCampBlocks(
  shifts: Shift[],
  volunteerCount: number,
  rules?: BlockRules
): BlockSummary[] {
  return getBlocks(shifts).filter(
    b => blockRuleFor(b.name, rules).mode === 'full-camp' && b.capacity < volunteerCount
  );
}

/**
 * Blocks capped at N shifts per person, with only the caps that actually bite.
 *
 * A cap at or above the number of shifts in the block constrains nothing, so
 * it is dropped - keeping the model small and stopping the UI claiming a rule
 * that does nothing.
 */
export function activeBlockLimits(
  shifts: Shift[],
  rules?: BlockRules
): { block: BlockSummary; limit: number }[] {
  const active: { block: BlockSummary; limit: number }[] = [];
  for (const block of getBlocks(shifts)) {
    const rule = blockRuleFor(block.name, rules);
    if (rule.mode !== 'limit') continue;
    if (!Number.isFinite(rule.max) || rule.max < 0) continue;
    if (rule.max >= block.shifts.length) continue;
    active.push({ block, limit: rule.max });
  }
  return active;
}

/**
 * Hours every volunteer is committed to before any choice is made.
 *
 * Each binding full-camp block obliges everybody to take at least one of its
 * shifts, so the cheapest shift in each is a floor on everyone's workload. If
 * that total exceeds the maximum hours a person may be given, no schedule can
 * exist - worth saying plainly rather than letting the solver report a bare
 * "infeasible". Undersized and capped blocks oblige nobody and so add nothing.
 */
export function mandatoryBlockHours(
  shifts: Shift[],
  volunteerCount: number,
  rules?: BlockRules
): number {
  return bindingFullCampBlocks(shifts, volunteerCount, rules)
    .reduce((sum, b) => sum + b.minHours, 0);
}

/**
 * How well one shift suits someone, from 5 (their first choice) down.
 *
 * Choices past the fifth score a little rather than nothing: a shift someone
 * ranked 7th is better for them than one they never asked for. Without that,
 * one person whose only reachable options sat past fifth place would drag the
 * fairness floor to zero for the whole team.
 */
export function getSatisfactionWeight(rank: number): number {
  if (rank >= 1 && rank <= 5) return 6 - rank;
  if (rank > 5 && Number.isFinite(rank)) return 1 / (rank - 4);
  return 0;
}

export function rankOf(volunteer: Volunteer, shiftId: string): number {
  return volunteer.preferences.get(shiftId) ?? Infinity;
}
