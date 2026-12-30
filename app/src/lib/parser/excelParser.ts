import * as XLSX from 'xlsx';
import type { Shift, Volunteer, ParsedData } from '../../types';
import { defaultSettings } from '../defaultSettings';
import { addDays, atMinutes, formatTimeRange, parseClock, parseDay, placeholderDay, shiftDay, usesDayFirst } from '../dates';
import { canWork } from '../dataModel';

/**
 * Column names the app understands.
 *
 * Headers are compared with case, spaces and punctuation removed, so
 * "Shift ID", "shift_id" and "ShiftID" are the same column. The workload column
 * was called "Points" before v0.2.008; those files still load.
 */
export const COLUMNS = {
  id: ['ShiftID', 'ID'],
  date: ['Date', 'Day'],
  role: ['Role', 'Job', 'Shift', 'ShiftName'],
  start: ['StartTime', 'Start'],
  end: ['EndTime', 'End', 'FinishTime'],
  capacity: ['Capacity', 'People', 'Slots'],
  hours: ['Hours', 'Points'],
  block: ['Block', 'FullCampBlock'],
  limit: ['MaxPerPerson', 'Limit', 'MaxPerVolunteer'],
  requires: ['Requires', 'RequiredSkills', 'Skill', 'Qualification'],
  formLabel: ['FormLabel', 'JotformLabel', 'Label'],

  volunteer: ['Volunteer', 'Name', 'FullName'],
  preAssigned: ['PreAssignedHours', 'PreAssignedPoints', 'MinPoints'],
  skills: ['Skills', 'Qualifications'],
  arrives: ['Arrives', 'Arrival', 'AvailableFrom'],
  leaves: ['Leaves', 'Departure', 'AvailableUntil']
} as const;

type ColumnKey = keyof typeof COLUMNS;

const PEOPLE_COLUMNS: ColumnKey[] = ['volunteer', 'preAssigned', 'skills', 'arrives', 'leaves'];
const SHIFT_SHEETS = ['shifts', 'shift'];
const PREF_SHEETS = ['prefs', 'preferences', 'volunteers', 'people'];

/** What people type in a preference cell to mean "I can't do this one". */
const CANNOT = /^(x|n|no|unavailable|can'?t|cannot|away)$/i;

function headerKey(header: unknown): string {
  return String(header ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const normalizedNames = new Map<ColumnKey, string[]>(
  (Object.keys(COLUMNS) as ColumnKey[]).map(key => [key, COLUMNS[key].map(headerKey)])
);

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || String(value).trim() === '';
}

/** A row that can be read by column meaning rather than exact header. */
class Row {
  private values = new Map<string, unknown>();
  private raw: Record<string, unknown>;

  constructor(raw: Record<string, unknown>) {
    this.raw = raw;
    for (const [header, value] of Object.entries(raw)) {
      const key = headerKey(header);
      if (!this.values.has(key) || isBlank(this.values.get(key))) this.values.set(key, value);
    }
  }

  /** First of the accepted column names this row has a value for. */
  get(column: ColumnKey): unknown {
    for (const name of normalizedNames.get(column)!) {
      const value = this.values.get(name);
      if (!isBlank(value)) return value;
    }
    return undefined;
  }

  text(column: ColumnKey): string {
    const value = this.get(column);
    return value === undefined ? '' : String(value).trim();
  }

  cell(header: string): unknown {
    return this.raw[header];
  }
}

/** Remove trailing .0 and leading zeros so "001", 1 and "1.0" are one shift. */
export function normalizeShiftId(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value).trim();
  return /^\d+(\.0+)?$/.test(text) ? String(parseInt(text, 10)) : text;
}

function splitList(text: string): string[] {
  return text.split(/[,;]/).map(s => s.trim()).filter(Boolean);
}

function findSheet(workbook: XLSX.WorkBook, names: string[]): XLSX.WorkSheet | undefined {
  for (const name of names) {
    const match = workbook.SheetNames.find(n => headerKey(n) === name);
    if (match) return workbook.Sheets[match];
  }
  return undefined;
}

function listed(items: string[], limit = 8): string {
  const shown = items.slice(0, limit).join(', ');
  return items.length > limit ? `${shown} and ${items.length - limit} more` : shown;
}

class Problems {
  errors: string[] = [];
  warnings: string[] = [];
}

/** Days named in the sheet, so "Friday" means the same day wherever it is written. */
class Calendar {
  private byLabel = new Map<string, { day: Date; real: boolean }>();
  private placeholders = 0;
  private dayFirst: boolean;

  constructor(dateCells: unknown[]) {
    this.dayFirst = usesDayFirst(dateCells);
  }

  /** The day for a shift's Date cell. Labels that are not dates keep their order. */
  resolve(value: unknown): { day: Date; real: boolean } | null {
    if (isBlank(value)) return null;
    const key = String(value).trim().toLowerCase();
    const known = this.byLabel.get(key);
    if (known) return known;
    const parsed = parseDay(value, { dayFirst: this.dayFirst });
    const entry = parsed
      ? { day: parsed.date, real: true }
      : { day: placeholderDay(this.placeholders++), real: false };
    this.byLabel.set(key, entry);
    return entry;
  }

  /** When someone arrives or leaves. A bare day means the whole of that day. */
  moment(value: unknown, edge: 'start' | 'end', near: Date | undefined): Date | null {
    const known = this.byLabel.get(String(value).trim().toLowerCase());
    if (known) return edge === 'start' ? known.day : addDays(known.day, 1);
    const parsed = parseDay(value, { dayFirst: this.dayFirst, today: near });
    if (!parsed) return null;
    if (parsed.minutes !== undefined) return atMinutes(parsed.date, parsed.minutes);
    return edge === 'start' ? parsed.date : addDays(parsed.date, 1);
  }
}

function readTimes(row: Row, calendar: Calendar): { start: Date; end: Date; real: boolean } | null {
  const startCell = row.get('start');
  const endCell = row.get('end');
  const startMinutes = parseClock(startCell);
  const endMinutes = parseClock(endCell);
  if (startMinutes === null || endMinutes === null) return null;

  // A time cell may carry its own date. It fills in for a missing Date column,
  // and an end date is trusted when both cells have one.
  const startOwn = parseDay(startCell);
  const endOwn = parseDay(endCell);
  const day = calendar.resolve(row.get('date')) ??
    (startOwn ? { day: startOwn.date, real: true } : { day: placeholderDay(0), real: false });

  const start = atMinutes(day.day, startMinutes);
  if (startOwn && endOwn) {
    const span = Math.round((endOwn.date.getTime() - startOwn.date.getTime()) / 86400000);
    return { start, end: atMinutes(addDays(day.day, span), endMinutes), real: day.real };
  }
  // Finishing "before" it starts means it runs past midnight.
  const end = atMinutes(endMinutes < startMinutes ? addDays(day.day, 1) : day.day, endMinutes);
  return { start, end, real: day.real };
}

/**
 * Two columns with one name: only the first is ever read, so anything typed in
 * the other would vanish. An empty spare column does no harm.
 */
function checkRepeatedColumns(sheet: XLSX.WorkSheet, sheetName: string, problems: Problems, shiftIds = new Set<string>()) {
  const ours = new Set([...normalizedNames.values()].flat());
  const [headers = [], ...rows] = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 });
  const seen = new Set<string>();
  // Array.from, because blank headings leave holes that forEach would skip over.
  Array.from(headers).forEach((header, i) => {
    // Columns the app has no use for may repeat all they like.
    if (isBlank(header) || !(ours.has(headerKey(header)) || shiftIds.has(normalizeShiftId(header)))) return;
    const name = normalizeShiftId(header).toLowerCase();
    if (seen.has(name) && rows.some(row => !isBlank(row[i]))) {
      problems.errors.push(`The ${sheetName} sheet has more than one column called ${String(header).trim()}. Keep one of them.`);
    }
    seen.add(name);
  });
}

function readShifts(sheet: XLSX.WorkSheet, problems: Problems, calendarOut: { calendar?: Calendar }) {
  checkRepeatedColumns(sheet, 'Shifts', problems);
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet).map(r => new Row(r));
  const shown = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { raw: false }).map(r => new Row(r));
  const calendar = new Calendar(rows.map(r => r.get('date')));
  calendarOut.calendar = calendar;

  const shifts: Shift[] = [];
  const limits = new Map<string, number>();
  const conflicting = new Set<string>();
  const badTimes: string[] = [];
  const noHours: string[] = [];
  const closed: string[] = [];

  for (const [index, row] of rows.entries()) {
    const id = normalizeShiftId(row.get('id'));
    if (!id) continue;

    const times = readTimes(row, calendar);
    if (!times) {
      badTimes.push(id);
      continue;
    }

    const capacityCell = row.get('capacity');
    const capacity = capacityCell === undefined ? 1 : Number(capacityCell);
    if (!Number.isInteger(capacity) || capacity < 0) {
      problems.errors.push(`Shift ${id}: Capacity "${String(capacityCell)}" should be a whole number, such as 3.`);
      continue;
    }
    if (capacity === 0) {
      closed.push(id);
      continue;
    }

    const hoursCell = row.get('hours');
    let hours = Number(hoursCell);
    if (hoursCell === undefined) {
      hours = (times.end.getTime() - times.start.getTime()) / 3600000;
      noHours.push(id);
    } else if (!Number.isFinite(hours) || hours < 0) {
      problems.errors.push(`Shift ${id}: Hours "${String(hoursCell)}" should be a number, such as 2.5.`);
      continue;
    }

    const dateCell = row.get('date');
    const block = row.text('block') || undefined;
    const requires = splitList(row.text('requires'));
    shifts.push({
      id,
      // As the sheet shows it, so it can be written back the same way.
      date: dateCell !== undefined ? shown[index]?.text('date') || row.text('date') : times.real ? isoDay(times.start) : '',
      hasRealDate: times.real,
      role: row.text('role'),
      startTime: times.start,
      endTime: times.end,
      capacity,
      points: hours,
      formLabel: row.text('formLabel') || undefined,
      block,
      ...(requires.length > 0 ? { requires } : {})
    });

    // A per-person limit turns its block from "everyone takes one" into
    // "nobody takes more than N". Rows of a block should agree; if they do
    // not, the strictest wins rather than whichever was read last.
    const limitCell = row.get('limit');
    if (limitCell === undefined) continue;
    const limit = Number(limitCell);
    if (!Number.isInteger(limit) || limit < 0) {
      problems.warnings.push(`Shift ${id}: "${String(limitCell)}" is not a usable per-person limit; ignoring it.`);
    } else if (!block) {
      problems.warnings.push(`Shift ${id} has a per-person limit but no Block name, so there is no group to limit; ignoring it.`);
    } else {
      const existing = limits.get(block);
      if (existing !== undefined && existing !== limit) conflicting.add(block);
      limits.set(block, existing === undefined ? limit : Math.min(existing, limit));
    }
  }

  if (badTimes.length > 0) {
    problems.errors.push(
      `Could not read the start or end time of shift ${listed(badTimes)}. Use times like 9:00 AM or 21:30.`
    );
  }
  if (closed.length > 0) problems.warnings.push(`Skipped shifts that need nobody (Capacity 0): ${listed(closed)}.`);
  if (noHours.length > 0) {
    problems.warnings.push(`No Hours given for shift ${listed(noHours)}, so their length on the clock was used.`);
  }
  if (conflicting.size > 0) {
    problems.warnings.push(
      `Different per-person limits were given for the same block; the strictest was used for ` +
      `${[...conflicting].map(n => `"${n}"`).join(', ')}.`
    );
  }
  if (shifts.length === 0 && problems.errors.length === 0) {
    problems.errors.push('No shifts found. The Shifts sheet needs a ShiftID, StartTime and EndTime on each row.');
  }

  checkIds(shifts, problems);
  checkSameShift(shifts, problems);
  checkBlockSpelling(shifts, problems);
  return { shifts, limits };
}

function isoDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Two rows with one id would corrupt the schedule: every reference is ambiguous. */
function checkIds(shifts: Shift[], problems: Problems) {
  const counts = new Map<string, number>();
  for (const shift of shifts) counts.set(shift.id, (counts.get(shift.id) ?? 0) + 1);
  const repeated = [...counts].filter(([, n]) => n > 1);
  if (repeated.length === 0) return;
  problems.errors.push(
    `Duplicate ShiftID(s) in the Shifts sheet: ` +
    repeated.map(([id, n]) => `"${id}" appears ${n} times`).join(', ') +
    `. Every shift needs its own unique ID. Note that "1", "001" and "1.0" all count as the same ID.`
  );
}

/** Two shifts nobody could tell apart: the same job at the same time. */
export function sameShiftError(repeats: { ids: string[]; name: string }[]): string {
  return `These shifts have the same date, time and role: ` +
    repeats.map(r => `${r.name} (${r.ids.join(', ')})`).join('; ') +
    `. Make each one a single row with a bigger Capacity, or give them different names.`;
}

function checkSameShift(shifts: Shift[], problems: Problems) {
  const byName = new Map<string, Shift[]>();
  for (const shift of shifts) {
    if (!shift.role) continue; // Shown by its ID, which is already unique.
    const key = `${shift.startTime.getTime()} ${shift.endTime.getTime()} ${shift.role.toLowerCase().replace(/\s+/g, ' ')}`;
    byName.set(key, [...(byName.get(key) ?? []), shift]);
  }
  const repeats = [...byName.values()].filter(same => same.length > 1);
  if (repeats.length === 0) return;
  problems.errors.push(sameShiftError(repeats.map(same => ({
    ids: same.map(s => s.id),
    name: `${shiftDay(same[0])}, ${formatTimeRange(same[0])}: ${same[0].role}`
  }))));
}

/** "Cleanup" and "cleanup" would quietly become two separate blocks. */
function checkBlockSpelling(shifts: Shift[], problems: Problems) {
  const spellings = new Map<string, Set<string>>();
  for (const { block } of shifts) {
    if (block) spellings.set(block.toLowerCase(), (spellings.get(block.toLowerCase()) ?? new Set()).add(block));
  }
  for (const variants of spellings.values()) {
    if (variants.size < 2) continue;
    problems.warnings.push(
      `Block names ${[...variants].map(n => `"${n}"`).join(' and ')} differ only in ` +
      `capitalization, so they count as separate blocks. If they are meant to be one, spell them identically.`
    );
  }
}

function readVolunteers(sheet: XLSX.WorkSheet, shifts: Shift[], calendar: Calendar | undefined, problems: Problems) {
  checkRepeatedColumns(sheet, 'Prefs', problems, new Set(shifts.map(shift => shift.id)));
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet);
  const headers = (XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 })[0] ?? []).map(h => String(h ?? ''));
  const reserved = new Set(PEOPLE_COLUMNS.flatMap(key => normalizedNames.get(key)!));
  const shiftIds = new Set(shifts.map(s => s.id));
  const shiftColumns = headers
    .filter(header => header.trim() !== '' && (shiftIds.has(normalizeShiftId(header)) || !reserved.has(headerKey(header))))
    .map(header => ({ header, id: normalizeShiftId(header) }));
  const eventStart = shifts.find(s => s.hasRealDate)?.startTime;

  const volunteers: Volunteer[] = [];
  const unreadable: string[] = [];

  for (const raw of rows) {
    const row = new Row(raw);
    const name = row.text('volunteer');
    if (!name) continue;

    const preAssignedCell = row.get('preAssigned');
    const preAssignedPoints = preAssignedCell === undefined ? 0 : Number(preAssignedCell);
    if (!Number.isFinite(preAssignedPoints) || preAssignedPoints < 0) {
      problems.errors.push(`${name}: PreAssignedHours "${String(preAssignedCell)}" should be a number.`);
      continue;
    }

    const preferences = new Map<string, number>();
    const unavailable = new Set<string>();
    for (const { header, id } of shiftColumns) {
      const value = row.cell(header);
      if (isBlank(value)) continue;
      const rank = Number(value);
      if (Number.isFinite(rank)) {
        // A number under a heading that is no shift is only a lost preference
        // if it looks like a rank; "Phone" columns are simply not ours.
        if (rank >= 1 && (shiftIds.has(id) || rank <= 50)) preferences.set(id, rank);
      } else if (CANNOT.test(String(value).trim())) {
        if (shiftIds.has(id)) unavailable.add(id);
      } else if (shiftIds.has(id)) {
        unreadable.push(`${name}, shift ${id} ("${String(value).trim()}")`);
      }
    }

    const volunteer: Volunteer = { name, preAssignedPoints, preferences };
    if (unavailable.size > 0) volunteer.unavailable = unavailable;
    const skills = splitList(row.text('skills'));
    if (skills.length > 0) volunteer.skills = skills;
    for (const [column, edge] of [['arrives', 'start'], ['leaves', 'end']] as const) {
      const value = row.get(column);
      if (value === undefined || !calendar) continue;
      const moment = calendar.moment(value, edge, eventStart);
      if (moment) volunteer[column] = moment;
      else problems.errors.push(`${name}: could not read "${String(value)}" as the day they ${column === 'arrives' ? 'arrive' : 'leave'}.`);
    }
    volunteers.push(volunteer);
  }

  if (unreadable.length > 0) {
    problems.warnings.push(`Ignored entries that are neither a rank nor an X: ${listed(unreadable, 5)}.`);
  }
  if (volunteers.length === 0 && problems.errors.length === 0) {
    problems.errors.push('No volunteers found. The Prefs sheet needs a Volunteer column with a name on each row.');
  }

  // A blank row of rankings is legitimate: someone who never filled the form
  // in still has to work. Say so once rather than one alarming line each.
  const blank = volunteers.filter(v => v.preferences.size === 0);
  if (blank.length > 0) {
    problems.warnings.push(
      `${blank.length} volunteer(s) submitted no preferences and will be placed wherever ` +
      `they fit best: ${blank.map(v => v.name).join(', ')}`
    );
  }
  const impossible = volunteers.flatMap(v =>
    shifts.filter(s => v.preferences.has(s.id) && !canWork(v, s)).map(s => `${v.name}, shift ${s.id}`)
  );
  if (impossible.length > 0) {
    problems.warnings.push(`Some people ranked shifts they cannot work: ${listed(impossible, 5)}.`);
  }
  return volunteers;
}

export function parseExcelFile(buffer: ArrayBuffer): ParsedData {
  const problems = new Problems();
  const settings = defaultSettings();
  let shifts: Shift[] = [];
  let volunteers: Volunteer[] = [];

  try {
    // Dates stay as Excel's own numbers. Letting the library build Date objects
    // drags time zones into cells that have none.
    const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
    const shiftSheet = findSheet(workbook, SHIFT_SHEETS);
    const prefSheet = findSheet(workbook, PREF_SHEETS);
    const found = workbook.SheetNames.join(', ');
    const context: { calendar?: Calendar } = {};

    if (shiftSheet) {
      const read = readShifts(shiftSheet, problems, context);
      shifts = read.shifts;
      for (const [name, max] of read.limits) settings.blockRules[name] = { mode: 'limit', max };
    } else {
      problems.errors.push(`This file has no "Shifts" sheet. Sheets found: ${found}.`);
    }
    if (prefSheet) volunteers = readVolunteers(prefSheet, shifts, context.calendar, problems);
    else problems.errors.push(`This file has no "Prefs" sheet. Sheets found: ${found}.`);
  } catch {
    problems.errors.push('This file could not be opened. Check that it is an Excel file (.xlsx or .xls) without a password.');
  }

  return { shifts, volunteers, settings, errors: problems.errors, warnings: problems.warnings };
}
