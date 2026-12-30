import * as XLSX from 'xlsx';
import type { Assignment, Settings, Shift, SolverResult, Volunteer } from '../../types';
import { groupByDay, formatHours, formatTime, shiftDay } from '../dates';
import { computeMetrics } from '../metrics';
import { validateSchedule } from '../scheduleValidation';

export interface ScheduleExport {
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  /** The schedule as shown, including any changes made by hand. */
  assignments: Assignment[];
  result: SolverResult | null;
  edited: boolean;
}

type Cell = string | number | null;

/** What had to give way, as sentences. Shared by the screen and the file. */
export function describeAdjustments(result: SolverResult | null, settings: Settings): string[] {
  const changes = result?.autoAdjustments;
  if (!changes) return [];
  const lines: string[] = [];
  if (changes.maxOverIncrease !== undefined) {
    lines.push(`Up to ${formatHours(changes.maxOverIncrease)} more hours than your maximum`);
  }
  if (changes.guaranteeLoweredTo !== undefined) {
    lines.push(changes.guaranteeLoweredTo === 0
      ? 'Not everyone is promised one of their choices'
      : `One of their top ${changes.guaranteeLoweredTo}, not top ${settings.guaranteeLevel}`);
  }
  if (changes.minHoursFactor !== undefined) {
    lines.push(changes.minHoursFactor === 0
      ? 'No minimum hours'
      : `Minimum hours cut to ${Math.round(changes.minHoursFactor * 100)}%`);
  }
  if (changes.maxShiftsRaisedTo !== undefined) lines.push(`Up to ${changes.maxShiftsRaisedTo} shifts per person`);
  return lines;
}

function sheet(rows: Cell[][], widths: number[]): XLSX.WorkSheet {
  const result = XLSX.utils.aoa_to_sheet(rows);
  result['!cols'] = widths.map(wch => ({ wch }));
  return result;
}

export function buildWorkbook(data: ScheduleExport): XLSX.WorkBook {
  const { shifts, volunteers, settings, assignments, result, edited } = data;
  const metrics = computeMetrics(shifts, volunteers, settings, assignments);
  const onShift = new Map<string, string[]>();
  for (const a of assignments) onShift.set(a.shiftId, [...(onShift.get(a.shiftId) ?? []), a.volunteerName]);

  const widest = Math.max(1, ...shifts.map(s => onShift.get(s.id)?.length ?? 0));
  const ordered = groupByDay(shifts).flatMap(day => day.shifts);
  const schedule = sheet([
    ['Day', 'Start', 'End', 'ShiftID', 'Role', 'Block', 'Hours', 'Needed', 'Filled',
      ...Array.from({ length: widest }, (_, i) => `Person ${i + 1}`)],
    ...ordered.map(s => {
      const names = onShift.get(s.id) ?? [];
      return [shiftDay(s), formatTime(s.startTime), formatTime(s.endTime), s.id, s.role, s.block ?? '',
        s.points, s.capacity, names.length, ...names];
    })
  ], [16, 10, 10, 10, 28, 16, 7, 7, 7, ...Array<number>(widest).fill(20)]);

  const people = sheet([
    ['Volunteer', 'Day', 'Start', 'End', 'ShiftID', 'Role', 'Hours', 'Their choice'],
    ...metrics.people.flatMap(p => p.shifts.map((s, i): Cell[] => [
      p.name, shiftDay(s), formatTime(s.startTime), formatTime(s.endTime), s.id, s.role, s.points,
      p.satisfaction === null ? 'No preferences' : p.ranks[i] ?? 'Not ranked'
    ]))
  ], [24, 16, 10, 10, 10, 28, 7, 14]);

  const totals = sheet([
    ['Volunteer', 'Shifts', 'Assigned hours', 'Already worked', 'Total hours', 'Best choice', 'Average score (0-5)'],
    ...metrics.people.map((p): Cell[] => [
      p.name, p.shifts.length, p.assignedHours, p.preAssignedHours, p.totalHours, p.bestRank,
      p.satisfaction === null ? null : Math.round(p.satisfaction * 100) / 100
    ])
  ], [24, 8, 15, 15, 12, 12, 19]);

  const issues = validateSchedule({ shifts, volunteers, settings, assignments });
  const adjustments = describeAdjustments(result, settings);
  const score = (value: number | null) => (value === null ? 'n/a' : value.toFixed(2));
  const report: Cell[][] = [
    ['Slots filled', `${metrics.filledSlots} of ${metrics.slots}`],
    ['People', volunteers.length],
    ['Got their first choice', `${metrics.gotFirstChoice} of ${metrics.ranked}`],
    ['Got a top 3 choice', `${metrics.gotTopThree} of ${metrics.ranked}`],
    ['Total hours per person', `${formatHours(metrics.leastHours)} to ${formatHours(metrics.mostHours)}`],
    ['Shifts per person', `${Math.min(...metrics.people.map(p => p.shifts.length))} to ${Math.max(...metrics.people.map(p => p.shifts.length))}`],
    ['Back-to-back shifts', metrics.backToBack],
    ['Average score', score(metrics.averageSatisfaction)],
    ['Lowest score', score(metrics.lowestSatisfaction)],
    ['Changed by hand', edited ? 'Yes' : 'No'],
    [],
    ['Settings'],
    ['Minimum hours', settings.minPoints],
    ['Maximum hours', settings.minPoints + settings.maxOver],
    ['Maximum shifts', settings.maxShifts],
    ['Everyone gets one of their', settings.guaranteeLevel > 0 ? `top ${settings.guaranteeLevel}` : 'no promise'],
    ['Back-to-back', settings.forbidBackToBack ? 'Never' : 'Avoided'],
    ['Even out shift counts', settings.evenShifts ? 'On' : 'Off'],
    ['Seed', settings.seed],
    ...(adjustments.length > 0 ? [[], ['Rules loosened to fill every shift'], ...adjustments.map(a => [a])] : []),
    ...(issues.length > 0 ? [[], ['To check'], ...issues.map(i => [i.message])] : [])
  ];

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, schedule, 'Schedule');
  XLSX.utils.book_append_sheet(book, people, 'By person');
  XLSX.utils.book_append_sheet(book, totals, 'Totals');
  XLSX.utils.book_append_sheet(book, sheet(report, [34, 24]), 'Report');
  return book;
}
