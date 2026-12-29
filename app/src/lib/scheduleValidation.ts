import type { Shift, Volunteer, Settings, Assignment } from '../types';
import {
  activeBlockLimits,
  bindingFullCampBlocks,
  canWork,
  hasSubmittedPreferences,
  hoursBand,
  shiftsOverlap,
  shiftsSequential,
  whyCannotWork,
  type WorkBlocker
} from './dataModel';
import { formatHours } from './dates';

/**
 * Checks a schedule against the rules, whoever built it.
 *
 * The optimizer cannot return a schedule that breaks these - they are its
 * constraints. Hand edits can, and that is allowed: someone rearranging shifts
 * on the results page usually knows something the spreadsheet does not. The
 * job here is to make sure nothing breaks silently, so every consequence of an
 * edit is named the moment it happens rather than discovered at the event.
 */

export type IssueSeverity = 'error' | 'warning';

export interface ScheduleIssue {
  severity: IssueSeverity;
  category: string;
  message: string;
  /** Volunteer or shift the issue attaches to, for highlighting in the table. */
  volunteer?: string;
  shiftId?: string;
}

export interface ValidationInput {
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  assignments: Assignment[];
}

const BLOCKER_TEXT: Record<WorkBlocker, string> = {
  'unavailable': 'said they cannot work it',
  'not-arrived': 'has not arrived yet',
  'gone': 'has already left',
  'missing-skill': 'does not have the skills it needs'
};

/** "Kitchen (12)": the name people know, and the ID that tells two apart. */
function label(shift: Shift): string {
  return shift.role ? `${shift.role} (${shift.id})` : `Shift ${shift.id}`;
}

export function validateSchedule(input: ValidationInput): ScheduleIssue[] {
  const { shifts, volunteers, settings, assignments } = input;
  const issues: ScheduleIssue[] = [];

  const shiftById = new Map(shifts.map(s => [s.id, s]));
  const byShift = new Map<string, string[]>();
  const byVolunteer = new Map<string, string[]>();

  for (const a of assignments) {
    byShift.set(a.shiftId, [...(byShift.get(a.shiftId) ?? []), a.volunteerName]);
    byVolunteer.set(a.volunteerName, [...(byVolunteer.get(a.volunteerName) ?? []), a.shiftId]);
  }

  // ---- staffing levels ----
  for (const shift of shifts) {
    const assigned = byShift.get(shift.id) ?? [];

    if (assigned.length < shift.capacity) {
      issues.push({
        severity: 'error',
        category: 'Understaffed shift',
        message: `${label(shift)} has ${assigned.length} of ${shift.capacity} slots filled.`,
        shiftId: shift.id
      });
    } else if (assigned.length > shift.capacity) {
      issues.push({
        severity: 'error',
        category: 'Overstaffed shift',
        message: `${label(shift)} has ${assigned.length} people for ${shift.capacity} ${shift.capacity === 1 ? 'slot' : 'slots'}.`,
        shiftId: shift.id
      });
    }

    // The same person twice on one shift is always a mistake, never a choice.
    const seen = new Set<string>();
    for (const name of assigned) {
      if (seen.has(name)) {
        issues.push({
          severity: 'error',
          category: 'Duplicate assignment',
          message: `${name} is on ${label(shift)} more than once.`,
          volunteer: name,
          shiftId: shift.id
        });
      }
      seen.add(name);
    }
  }

  const blocks = bindingFullCampBlocks(shifts, volunteers.length, settings.blockRules);
  const limits = activeBlockLimits(shifts, settings.blockRules);

  // ---- per volunteer ----
  for (const volunteer of volunteers) {
    const assignedIds = byVolunteer.get(volunteer.name) ?? [];
    const assigned = assignedIds.map(id => shiftById.get(id)).filter((s): s is Shift => !!s);

    if (assigned.length === 0 && shifts.some(s => canWork(volunteer, s))) {
      issues.push({
        severity: 'error',
        category: 'No shifts',
        message: `${volunteer.name} has no shifts at all.`,
        volunteer: volunteer.name
      });
    }

    // Being in two places at once is physically impossible, not a judgement call.
    for (let i = 0; i < assigned.length; i++) {
      for (let j = i + 1; j < assigned.length; j++) {
        if (shiftsOverlap(assigned[i], assigned[j])) {
          issues.push({
            severity: 'error',
            category: 'Double-booked',
            message: `${volunteer.name} is on ${label(assigned[i])} and ${label(assigned[j])} at the same time.`,
            volunteer: volunteer.name,
            shiftId: assigned[i].id
          });
        }
      }
    }

    for (const shift of assigned) {
      const blocker = whyCannotWork(volunteer, shift);
      if (!blocker) continue;
      issues.push({
        severity: 'error',
        category: 'Cannot work this shift',
        message: `${volunteer.name} is on ${label(shift)} but ${BLOCKER_TEXT[blocker]}.`,
        volunteer: volunteer.name,
        shiftId: shift.id
      });
    }

    if (settings.forbidBackToBack) {
      for (const first of assigned) {
        for (const second of assigned) {
          if (first === second || !shiftsSequential(first, second, settings.backToBackGap)) continue;
          issues.push({
            severity: 'warning',
            category: 'Back-to-back shifts',
            message: `${volunteer.name} goes straight from ${label(first)} to ${label(second)}.`,
            volunteer: volunteer.name,
            shiftId: second.id
          });
        }
      }
    }

    const assignedHours = assigned.reduce((sum, s) => sum + s.points, 0);
    const { min: effectiveMin, max: effectiveMax } = hoursBand(volunteer, shifts, settings);

    if (assignedHours < effectiveMin - 0.001) {
      issues.push({
        severity: 'warning',
        category: 'Below minimum hours',
        message:
          `${volunteer.name} is assigned ${formatHours(assignedHours)} hours, below their ` +
          `minimum of ${formatHours(effectiveMin)}.`,
        volunteer: volunteer.name
      });
    } else if (assignedHours > effectiveMax + 0.001) {
      issues.push({
        severity: 'warning',
        category: 'Above maximum hours',
        message:
          `${volunteer.name} is assigned ${formatHours(assignedHours)} hours, above their ` +
          `maximum of ${formatHours(effectiveMax)}.`,
        volunteer: volunteer.name
      });
    }

    if (assigned.length > settings.maxShifts) {
      issues.push({
        severity: 'warning',
        category: 'Too many shifts',
        message: `${volunteer.name} has ${assigned.length} shifts, above the maximum of ${settings.maxShifts}.`,
        volunteer: volunteer.name
      });
    }

    for (const block of blocks) {
      const ids = new Set(block.shifts.map(s => s.id));
      const couldTake = block.shifts.some(s => canWork(volunteer, s));
      if (couldTake && !assignedIds.some(id => ids.has(id))) {
        issues.push({
          severity: 'warning',
          category: 'Missing a shared block',
          message: `${volunteer.name} has no shift from the "${block.name}" block.`,
          volunteer: volunteer.name
        });
      }
    }

    for (const { block, limit } of limits) {
      const ids = new Set(block.shifts.map(s => s.id));
      const taken = assignedIds.filter(id => ids.has(id)).length;
      if (taken > limit) {
        issues.push({
          severity: 'warning',
          category: 'Over a block limit',
          message:
            `${volunteer.name} has ${taken} "${block.name}" shifts, above the limit of ${limit}.`,
          volunteer: volunteer.name
        });
      }
    }

    // Only meaningful for people who actually ranked something.
    if (settings.guaranteeLevel > 0 && hasSubmittedPreferences(volunteer)) {
      const hasOption = [...volunteer.preferences.values()].some(r => r <= settings.guaranteeLevel);
      const got = assignedIds.some(id => (volunteer.preferences.get(id) ?? Infinity) <= settings.guaranteeLevel);
      if (hasOption && !got) {
        issues.push({
          severity: 'warning',
          category: 'Lost their preference guarantee',
          message:
            `${volunteer.name} no longer has a shift from their top ${settings.guaranteeLevel} choices.`,
          volunteer: volunteer.name
        });
      }
    }
  }

  // Assignments naming something that is not in the data at all.
  const knownNames = new Set(volunteers.map(v => v.name));
  for (const a of assignments) {
    if (!shiftById.has(a.shiftId)) {
      issues.push({
        severity: 'error',
        category: 'Unknown shift',
        message: `An assignment refers to shift ${a.shiftId}, which is not in the shift list.`,
        shiftId: a.shiftId
      });
    }
    if (!knownNames.has(a.volunteerName)) {
      issues.push({
        severity: 'error',
        category: 'Unknown volunteer',
        message: `An assignment refers to ${a.volunteerName}, who is not in the volunteer list.`,
        volunteer: a.volunteerName
      });
    }
  }

  return issues;
}

/** Same assignments, ignoring order? Used to tell edited from untouched. */
export function sameAssignments(a: Assignment[], b: Assignment[]): boolean {
  if (a.length !== b.length) return false;
  const key = (x: Assignment) => `${x.volunteerName}|${x.shiftId}`;
  const setA = new Set(a.map(key));
  if (setA.size !== a.length) return false;  // duplicates make it not comparable
  return b.every(x => setA.has(key(x)));
}
