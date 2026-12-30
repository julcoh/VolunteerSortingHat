import * as XLSX from 'xlsx';
import type { Assignment, AutoAdjustments, SavedWork, Settings, Shift, SolverResult, Volunteer } from '../types';
import { canWork } from './dataModel';
import { addDays, atMinutes, groupByDay, shiftDay } from './dates';
import { hash } from './exports/ics';
import { normalizeShiftId } from './parser/excelParser';

/**
 * One file that holds everything, to open again later.
 *
 * It is an ordinary input workbook - the same Shifts and Prefs sheets as the
 * template, with any changes made in the app - plus two sheets: Settings, and
 * the Saved schedule. Nothing is hidden or encoded, so it can also be changed
 * in Excel first. A check value on the Settings sheet tells the app when that
 * happened, so the old schedule is shown as out of date rather than as current.
 */

export interface EventWork {
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  result: SolverResult | null;
  manual: Assignment[] | null;
  locked: Assignment[];
  stale: boolean;
}

type Cell = string | number | null | XLSX.CellObject;

export const SETTINGS_SHEET = 'Settings';
export const SCHEDULE_SHEET = 'Saved schedule';

const LABELS = {
  minHours: 'Minimum hours',
  maxHours: 'Maximum hours',
  maxShifts: 'Maximum shifts',
  guarantee: 'Everyone gets one of their top',
  backToBack: 'Back-to-back shifts',
  even: 'Even out shift counts',
  gap: 'Hours that count as back-to-back',
  seed: 'Tie-break number',
  runId: 'Schedule ID',
  status: 'Result',
  timeLimited: 'Search ran out of time',
  moreHours: 'Extra hours allowed',
  loweredTo: 'Promise lowered to top',
  minKept: 'Share of minimum hours kept',
  shiftsRaisedTo: 'Maximum shifts raised to',
  stale: 'Out of date',
  check: 'Check value'
} as const;

const DATE_STYLES = [
  'dddd, mmm d', 'dddd, mmmm d', 'ddd, mmm d', 'ddd, mmmm d', 'dddd mmm d', 'dddd mmmm d', 'ddd mmm d', 'mmm d', 'mmmm d',
  'dddd, mmm d, yyyy', 'dddd, mmmm d, yyyy', 'ddd, mmm d, yyyy', 'mmm d, yyyy', 'mmmm d, yyyy',
  'yyyy-mm-dd', 'm/d/yyyy', 'mm/dd/yyyy', 'd/m/yyyy', 'dd/mm/yyyy', 'm/d/yy', 'd/m/yy', 'd mmm yyyy', 'd mmmm yyyy', 'd mmm', 'd mmmm'
];

/** Excel's number for a local day and time. */
function serial(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes()) / 86400000 + 25569;
}

const minutesOf = (date: Date) => date.getHours() * 60 + date.getMinutes();
const styled = (v: number, z: string): XLSX.CellObject => ({ t: 'n', v, z });

/**
 * The day as a real date, shown the way it was first written. "Saturday, Aug
 * 23" has no year, and a file opened years later must not guess a new one.
 */
function dayCell(shift: Shift): Cell {
  if (!shift.hasRealDate) return shift.date;
  const day = Math.floor(serial(shift.startTime));
  return styled(day, DATE_STYLES.find(style => XLSX.SSF.format(style, day) === shift.date) ?? 'ddd, mmm d, yyyy');
}

function timeCells({ startTime, endTime }: Shift): [Cell, Cell] {
  const [from, to] = [minutesOf(startTime), minutesOf(endTime)];
  const usualEnd = atMinutes(to < from ? addDays(startTime, 1) : startTime, to);
  if (usualEnd.getTime() === endTime.getTime()) return [styled(from / 1440, 'h:mm AM/PM'), styled(to / 1440, 'h:mm AM/PM')];
  // Runs for a day or more, so the cells have to carry their own dates.
  return [styled(serial(startTime), 'mmm d, yyyy h:mm AM/PM'), styled(serial(endTime), 'mmm d, yyyy h:mm AM/PM')];
}

/** When someone arrives or leaves. Whole days are written as just the day. */
function momentCell(moment: Date | undefined, edge: 'start' | 'end', shifts: Shift[]): Cell {
  if (!moment) return null;
  const wholeDay = minutesOf(moment) === 0;
  const day = wholeDay && edge === 'end' ? addDays(moment, -1) : moment;
  if (!shifts.some(s => s.hasRealDate)) {
    // "Friday" has no date to write, only the name the sheet gave it.
    return shifts.find(s => s.startTime.toDateString() === day.toDateString())?.date ?? null;
  }
  return wholeDay ? styled(serial(day), 'ddd, mmm d, yyyy') : styled(serial(day), 'ddd, mmm d, yyyy h:mm AM/PM');
}

/** Changes whenever anything that shapes the schedule does. */
export function checkValue(shifts: Shift[], volunteers: Volunteer[], settings: Settings): string {
  const time = (d: Date | undefined) => (d ? serial(d) : null);
  const number = (n: number) => Math.round(n * 1e6) / 1e6;
  return hash(JSON.stringify([
    shifts.map(s => [s.id, time(s.startTime), time(s.endTime), s.capacity, number(s.points), s.block ?? '', s.requires ?? [], limitOf(s, settings)]),
    volunteers.map(v => [v.name, number(v.preAssignedPoints), [...v.preferences].sort(), [...(v.unavailable ?? [])].sort(),
      time(v.arrives), time(v.leaves), v.skills ?? []]),
    [settings.minPoints, settings.maxOver, settings.maxShifts, settings.guaranteeLevel, settings.backToBackGap].map(number),
    settings.forbidBackToBack, settings.evenShifts, settings.seed
  ]));
}

function limitOf(shift: Shift, settings: Settings): number | null {
  const rule = shift.block ? settings.blockRules[shift.block] : undefined;
  return rule?.mode === 'limit' ? rule.max : null;
}

function sheet(rows: Cell[][], widths: number[]): XLSX.WorkSheet {
  const result = XLSX.utils.aoa_to_sheet(rows);
  result['!cols'] = widths.map(wch => ({ wch }));
  return result;
}

const same = (a: Assignment, b: Assignment) => a.volunteerName === b.volunteerName && a.shiftId === b.shiftId;

export function buildEventFile({ shifts, volunteers, settings, result, manual, locked, stale }: EventWork): XLSX.WorkBook {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet([
    ['ShiftID', 'Date', 'Role', 'StartTime', 'EndTime', 'Capacity', 'Hours', 'Block', 'MaxPerPerson', 'Requires', 'Form Label'],
    ...shifts.map(s => [s.id, dayCell(s), s.role, ...timeCells(s), s.capacity, s.points, s.block ?? null, limitOf(s, settings),
      s.requires?.join(', ') ?? null, s.formLabel ?? null])
  ], [9, 18, 28, 11, 11, 10, 8, 14, 14, 16, 28]), 'Shifts');

  // Rankings can name shifts that need nobody, which are not in the list.
  const columns = [...new Set([...shifts.map(s => s.id), ...volunteers.flatMap(v => [...v.preferences.keys()])])];
  XLSX.utils.book_append_sheet(book, sheet([
    ['Volunteer', 'PreAssignedHours', 'Arrives', 'Leaves', 'Skills', ...columns],
    ...volunteers.map((v): Cell[] => {
      const [arrives, leaves] = [momentCell(v.arrives, 'start', shifts), momentCell(v.leaves, 'end', shifts)];
      const lost = (v.arrives && arrives === null) || (v.leaves && leaves === null);
      return [
        v.name, v.preAssignedPoints || null, arrives, leaves, v.skills?.join(', ') ?? null,
        ...columns.map(id => {
          const shift = shifts.find(s => s.id === id);
          const away = lost && shift !== undefined && !canWork({ ...v, skills: shift.requires }, shift);
          return v.unavailable?.has(id) || away ? 'X' : v.preferences.get(id) ?? null;
        })
      ];
    })
  ], [24, 18, 18, 18, 18, ...columns.map(() => 5)]), 'Prefs');

  const changes = result?.autoAdjustments ?? {};
  const known = (label: string, value: string | number | undefined): Cell[][] => (value === undefined ? [] : [[label, value]]);
  XLSX.utils.book_append_sheet(book, sheet([
    ['Setting', 'Value', 'Notes'],
    [LABELS.minHours, settings.minPoints, 'For each person'],
    [LABELS.maxHours, settings.minPoints + settings.maxOver, 'For each person'],
    [LABELS.maxShifts, settings.maxShifts, 'For each person'],
    [LABELS.guarantee, settings.guaranteeLevel, '0 means no promise'],
    [LABELS.backToBack, settings.forbidBackToBack ? 'Never' : 'Avoid', 'Never or Avoid'],
    [LABELS.even, settings.evenShifts ? 'Yes' : 'No', 'Yes or No'],
    [LABELS.gap, settings.backToBackGap, 'Shifts closer together than this'],
    [LABELS.seed, settings.seed, 'Another number breaks ties differently'],
    ...(result ? [
      [],
      ['About the saved schedule', null, 'Written by the app, best left alone'],
      ...known(LABELS.runId, result.runId),
      [LABELS.status, result.status],
      ...known(LABELS.timeLimited, result.timeLimited ? 'Yes' : undefined),
      ...known(LABELS.moreHours, changes.maxOverIncrease),
      ...known(LABELS.loweredTo, changes.guaranteeLoweredTo),
      ...known(LABELS.minKept, changes.minHoursFactor),
      ...known(LABELS.shiftsRaisedTo, changes.maxShiftsRaisedTo),
      ...known(LABELS.stale, stale ? 'Yes' : undefined),
      [LABELS.check, checkValue(shifts, volunteers, settings)]
    ] : [])
  ], [34, 14, 40]), SETTINGS_SHEET);

  if (result) {
    const original = result.assignments;
    const current = manual ?? original;
    const all = [...original, ...current.filter(a => !original.some(b => same(a, b)))];
    XLSX.utils.book_append_sheet(book, sheet([
      ['ShiftID', 'Day', 'Role', 'Volunteer', 'Pinned', 'Changed by hand'],
      ...groupByDay(shifts).flatMap(day => day.shifts).flatMap(s => all.filter(a => a.shiftId === s.id)
        .sort((a, b) => a.volunteerName.localeCompare(b.volunteerName))
        .map((a): Cell[] => [
          s.id, shiftDay(s), s.role, a.volunteerName, locked.some(l => same(l, a)) ? 'Yes' : null,
          !original.some(b => same(a, b)) ? 'Added' : !current.some(b => same(a, b)) ? 'Removed' : null
        ]))
    ], [9, 18, 28, 24, 8, 16]), SCHEDULE_SHEET);
  }
  return book;
}

/** The settings and schedule in a saved file, or null in an ordinary one. */
export function readSavedWork(book: XLSX.WorkBook, shifts: Shift[], volunteers: Volunteer[]): { saved: SavedWork | null; warnings: string[] } {
  const settingsSheet = book.Sheets[SETTINGS_SHEET];
  const scheduleSheet = book.Sheets[SCHEDULE_SHEET];
  if (!settingsSheet) return { saved: null, warnings: [] };

  const warnings: string[] = [];
  const values = new Map(XLSX.utils.sheet_to_json<unknown[]>(settingsSheet, { header: 1 })
    .map(([label, value]) => [String(label ?? '').trim().toLowerCase(), value]));
  const raw = (label: string) => values.get(label.toLowerCase());
  const text = (label: string) => String(raw(label) ?? '').trim();
  const number = (label: string, { whole = false, least = 0 } = {}): number | undefined => {
    if (text(label) === '') return undefined;
    const value = Number(raw(label));
    if (Number.isFinite(value) && value >= least && (!whole || Number.isInteger(value))) return value;
    warnings.push(`Settings: "${text(label)}" is not a usable value for ${label}, so the suggested one was used.`);
    return undefined;
  };

  const settings: Partial<Settings> = {};
  const min = number(LABELS.minHours);
  const max = number(LABELS.maxHours);
  if (min !== undefined && max !== undefined) {
    if (max >= min) Object.assign(settings, { minPoints: min, maxOver: Math.round((max - min) * 1e6) / 1e6 });
    else warnings.push('Settings: Maximum hours is less than Minimum hours, so the suggested ones were used.');
  }
  const assign = (key: 'maxShifts' | 'guaranteeLevel' | 'backToBackGap' | 'seed', value: number | undefined) => {
    if (value !== undefined) settings[key] = value;
  };
  assign('maxShifts', number(LABELS.maxShifts, { whole: true, least: 1 }));
  assign('guaranteeLevel', number(LABELS.guarantee, { whole: true }));
  assign('backToBackGap', number(LABELS.gap));
  assign('seed', number(LABELS.seed, { whole: true }));
  if (/^never$/i.test(text(LABELS.backToBack))) settings.forbidBackToBack = true;
  else if (/^avoid$/i.test(text(LABELS.backToBack))) settings.forbidBackToBack = false;
  if (/^(yes|no)$/i.test(text(LABELS.even))) settings.evenShifts = /^yes$/i.test(text(LABELS.even));

  const status = text(LABELS.status).toLowerCase();
  if (!scheduleSheet || (status !== 'optimal' && status !== 'feasible')) {
    return { saved: Object.keys(settings).length > 0 ? { settings, schedule: null } : null, warnings };
  }

  const people = new Set(volunteers.map(v => v.name));
  const ids = new Set(shifts.map(s => s.id));
  const [original, current, locked]: Assignment[][] = [[], [], []];
  let missing = 0;
  for (const row of XLSX.utils.sheet_to_json<Record<string, unknown>>(scheduleSheet)) {
    const entry = { volunteerName: String(row.Volunteer ?? '').trim(), shiftId: normalizeShiftId(row.ShiftID) };
    if (!entry.volunteerName && !entry.shiftId) continue;
    if (!people.has(entry.volunteerName) || !ids.has(entry.shiftId)) {
      missing++;
      continue;
    }
    const change = String(row['Changed by hand'] ?? '').trim().toLowerCase();
    if (change !== 'added') original.push(entry);
    if (change !== 'removed') current.push(entry);
    if (change !== 'removed' && /^yes$/i.test(String(row.Pinned ?? '').trim())) locked.push(entry);
  }
  if (missing > 0) {
    warnings.push(`${missing} ${missing === 1 ? 'place' : 'places'} in the saved schedule named a person or shift that is no longer in the file.`);
  }

  const autoAdjustments: AutoAdjustments = {};
  const adjust = (key: keyof AutoAdjustments, label: string) => {
    const value = number(label);
    if (value !== undefined) autoAdjustments[key] = value;
  };
  adjust('maxOverIncrease', LABELS.moreHours);
  adjust('guaranteeLoweredTo', LABELS.loweredTo);
  adjust('minHoursFactor', LABELS.minKept);
  adjust('maxShiftsRaisedTo', LABELS.shiftsRaisedTo);

  return {
    saved: {
      settings,
      schedule: {
        result: {
          status, assignments: original,
          ...(text(LABELS.runId) ? { runId: text(LABELS.runId) } : {}),
          ...(/^yes$/i.test(text(LABELS.timeLimited)) ? { timeLimited: true } : {}),
          ...(Object.keys(autoAdjustments).length > 0 ? { autoAdjustments } : {})
        },
        manual: original.length === current.length && original.every(a => current.includes(a)) ? null : current,
        locked,
        stale: missing > 0 || /^yes$/i.test(text(LABELS.stale)),
        check: text(LABELS.check)
      }
    },
    warnings
  };
}

