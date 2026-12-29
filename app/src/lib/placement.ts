import type { Settings, Shift, Volunteer } from '../types';
import { hasSubmittedPreferences, hoursBand, shiftsOverlap, shiftsSequential, whyCannotWork, type WorkBlocker } from './dataModel';

const BLOCKED: Record<WorkBlocker, string> = {
  'unavailable': 'Cannot work it',
  'not-arrived': 'Not there yet',
  'gone': 'Already left',
  'missing-skill': 'Missing a skill'
};

export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/** What a shift is to somebody, in words. */
export function choiceLabel(volunteer: Volunteer | undefined, shiftId: string): string {
  const rank = volunteer?.preferences.get(shiftId);
  if (rank !== undefined) return `${ordinal(rank)} choice`;
  return volunteer && hasSubmittedPreferences(volunteer) ? 'Not ranked' : 'No preferences';
}

/**
 * What would go wrong if this person took this shift on top of `others`.
 *
 * Quick enough to run for every option in a list, unlike checking the whole
 * schedule. Nothing here is forbidden: whoever is editing may know better.
 */
export function placementProblems(volunteer: Volunteer, shift: Shift, others: Shift[], shifts: Shift[], settings: Settings): string[] {
  const problems: string[] = [];
  const blocker = whyCannotWork(volunteer, shift);
  if (blocker) problems.push(BLOCKED[blocker]);

  const clash = others.find(o => shiftsOverlap(o, shift));
  if (clash) problems.push(`Same time as ${clash.role || clash.id}`);
  const near = others.find(o =>
    shiftsSequential(o, shift, settings.backToBackGap) || shiftsSequential(shift, o, settings.backToBackGap));
  if (near) problems.push(`Back-to-back with ${near.role || near.id}`);

  const hours = others.reduce((sum, s) => sum + s.points, shift.points);
  if (hours > hoursBand(volunteer, shifts, settings).max + 0.001) problems.push('Over their hours');
  if (others.length + 1 > settings.maxShifts) problems.push('Too many shifts');
  return problems;
}
