import type { Settings, Shift, Volunteer } from '../types';
import { blockRuleFor, canWork, getBlocks, hasSubmittedPreferences, hoursBand } from './dataModel';
import { formatHours, formatTimeRange, shiftDay } from './dates';
import { checkSettingsFeasibility } from './solver/feasibilityChecker';

export interface InputIssue {
  severity: 'error' | 'warning';
  title: string;
  details: string[];
}

/** Longest shift that is taken at face value rather than queried. */
const LONG_SHIFT_HOURS = 14;

/**
 * Everything worth knowing about the data before running anything. Errors stop
 * the run; warnings are for the user to judge.
 */
export function checkInput(shifts: Shift[], volunteers: Volunteer[], settings: Settings): InputIssue[] {
  const issues: InputIssue[] = [];
  const add = (severity: InputIssue['severity'], title: string, details: string[]) => {
    if (details.length > 0) issues.push({ severity, title, details });
  };
  const shiftIds = new Set(shifts.map(s => s.id));
  const label = (s: Shift) => `${s.role || 'Shift'} (${s.id}), ${shiftDay(s)}`;
  const hoursLong = (s: Shift) => (s.endTime.getTime() - s.startTime.getTime()) / 3600000;

  // ---- things that would give a wrong or impossible schedule ----
  const names = new Map<string, number>();
  for (const v of volunteers) names.set(v.name, (names.get(v.name) ?? 0) + 1);
  add('error', 'The same name appears twice', [...names].filter(([, n]) => n > 1).map(([name, n]) => `${name}, ${n} times`));

  add('error', 'Rankings for shifts that do not exist', volunteers.flatMap(v => {
    const unknown = [...v.preferences.keys()].filter(id => !shiftIds.has(id));
    return unknown.length > 0 ? [`${v.name}: ${unknown.join(', ')}`] : [];
  }));

  add('error', 'Shifts that start and end at the same time',
    shifts.filter(s => s.endTime <= s.startTime).map(s => `${label(s)}, ${formatTimeRange(s)}`));

  add('error', 'Not enough people can work these shifts', shifts.flatMap(s => {
    const able = volunteers.filter(v => canWork(v, s)).length;
    return able < s.capacity ? [`${label(s)}: needs ${s.capacity}, ${able} can`] : [];
  }));

  const blocks = getBlocks(shifts);
  add('error', 'A block limit is too tight to fill its shifts', blocks.flatMap(block => {
    const rule = blockRuleFor(block.name, settings.blockRules);
    if (rule.mode !== 'limit' || volunteers.length * rule.max >= block.capacity) return [];
    return [`${block.name}: raise the limit to ${Math.ceil(block.capacity / Math.max(1, volunteers.length))}`];
  }));

  // The settings check repeats the block limit test, so only add what is new.
  if (!issues.some(i => i.severity === 'error')) {
    const check = checkSettingsFeasibility(volunteers, shifts, settings);
    if (!check.feasible && check.reason) add('error', 'These settings cannot work', [check.reason]);
  }

  // ---- things to look at ----
  add('warning', 'Cannot work any shift, so will get none',
    volunteers.filter(v => !shifts.some(s => canWork(v, s))).map(v => v.name));

  add('warning', 'Around too little for the full minimum', volunteers.flatMap(v => {
    const wanted = Math.max(0, settings.minPoints - v.preAssignedPoints);
    const { min } = hoursBand(v, shifts, settings);
    return min < wanted && min > 0 ? [`${v.name}: at most ${formatHours(min)} of ${formatHours(wanted)} hours`] : [];
  }));

  add('warning', 'No preferences sent in', volunteers.filter(v => !hasSubmittedPreferences(v)).map(v => v.name));

  add('warning', 'Ranked fewer than 5 shifts', volunteers
    .filter(v => v.preferences.size > 0 && v.preferences.size < Math.min(5, shifts.length))
    .map(v => `${v.name}: ${v.preferences.size}`));

  // Block shifts are exempt: nobody has to rank what everyone shares anyway.
  const wanted = new Set(volunteers.flatMap(v => [...v.preferences.keys()]));
  add('warning', 'Shifts nobody asked for', shifts.filter(s => !s.block && !wanted.has(s.id)).map(label));

  add('warning', 'Unusually long shifts',
    shifts.filter(s => hoursLong(s) > LONG_SHIFT_HOURS).map(s => `${label(s)}, ${formatTimeRange(s)}`));

  return issues;
}
