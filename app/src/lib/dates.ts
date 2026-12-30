import type { Shift } from '../types';

/**
 * Dates and times as people type them into spreadsheets.
 *
 * Everything becomes a plain local Date anchored to the right day, so the rest
 * of the app can compare shifts by time alone - including shifts that run past
 * midnight into the next day.
 */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Excel day numbers below this are 1954 or earlier: "3" means "day 3", not a date. */
const FIRST_PLAUSIBLE_SERIAL = 20000;

/** A calendar day, plus a time if the cell carried one. */
export interface ParsedDay {
  date: Date;
  minutes?: number;
}

function validDay(year: number, month: number, day: number): Date | null {
  const date = new Date(year, month, day);
  return date.getFullYear() === year && date.getMonth() === month && date.getDate() === day ? date : null;
}

/**
 * The year for a date written without one, such as "Saturday, Aug 23".
 *
 * A weekday pins it down: the nearest year in which that date really falls on
 * a Saturday. Without one, this year.
 */
function inferYear(month: number, day: number, weekday: number | null, today: Date): number {
  const thisYear = today.getFullYear();
  if (weekday === null) return thisYear;
  for (const offset of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5]) {
    const date = validDay(thisYear + offset, month, day);
    if (date && date.getDay() === weekday) return thisYear + offset;
  }
  return thisYear;
}

function indexOfPrefix(names: string[], text: string, pattern: RegExp): number | null {
  const match = text.match(pattern);
  if (!match) return null;
  const index = names.indexOf(match[1].slice(0, 3).toLowerCase());
  return index === -1 ? null : index;
}

/** Turn an Excel serial number into a local day and time. */
export function fromSerial(serial: number): ParsedDay {
  const whole = Math.floor(serial);
  const base = new Date(1899, 11, 30);
  const date = new Date(base.getFullYear(), base.getMonth(), base.getDate() + whole);
  const minutes = Math.round((serial - whole) * 24 * 60);
  return minutes > 0 ? { date, minutes } : { date };
}

/**
 * Read a date cell. Returns null for text that names no calendar date
 * ("Friday", "Day 2") - callers place those by the order they appear in.
 */
export function parseDay(value: unknown, options: { dayFirst?: boolean; today?: Date } = {}): ParsedDay | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const minutes = value.getHours() * 60 + value.getMinutes();
    const date = new Date(value.getFullYear(), value.getMonth(), value.getDate());
    return minutes > 0 ? { date, minutes } : { date };
  }
  if (typeof value === 'number') {
    return value >= FIRST_PLAUSIBLE_SERIAL && value < 200000 ? fromSerial(value) : null;
  }
  const text = String(value ?? '').trim();
  if (!text) return null;
  const minutes = /\d:\d{2}|\d\s*[ap]\.?m/i.test(text) ? parseClock(text) ?? undefined : undefined;
  const withTime = (date: Date | null): ParsedDay | null =>
    date ? (minutes === undefined ? { date } : { date, minutes }) : null;

  const iso = text.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return withTime(validDay(+iso[1], +iso[2] - 1, +iso[3]));

  const numeric = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/);
  if (numeric) {
    const [a, b] = [+numeric[1], +numeric[2]];
    const year = numeric[3].length === 2 ? 2000 + +numeric[3] : +numeric[3];
    const dayFirst = a > 12 || (options.dayFirst === true && b <= 12);
    return withTime(dayFirst ? validDay(year, b - 1, a) : validDay(year, a - 1, b));
  }

  const month = indexOfPrefix(MONTHS, text, /\b((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/i);
  if (month === null) return null;
  const withoutClock = text.replace(/\d{1,2}(:\d{2}){1,2}\s*([ap]\.?m\.?)?|\d{1,2}\s*[ap]\.?m\.?/gi, ' ');
  const year = withoutClock.match(/\b(\d{4})\b/);
  const day = withoutClock.replace(/\b\d{4}\b/, ' ').match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/i);
  if (!day) return null;
  const weekday = indexOfPrefix(WEEKDAYS, text, /\b((?:sun|mon|tue|wed|thu|fri|sat)[a-z]*)\b/i);
  const resolvedYear = year ? +year[1] : inferYear(month, +day[1], weekday, options.today ?? new Date());
  return withTime(validDay(resolvedYear, month, +day[1]));
}

/** Do these cells use day/month/year? True once any first number exceeds 12. */
export function usesDayFirst(values: unknown[]): boolean {
  return values.some(v => {
    const match = typeof v === 'string' ? v.match(/^\s*(\d{1,2})[-/.]\d{1,2}[-/.]\d{2,4}\b/) : null;
    return match !== null && +match[1] > 12;
  });
}

/**
 * Read a time of day as minutes after midnight: "9:00 AM", "21:30", "9am",
 * "noon", or an Excel fraction of a day. Null when it is not a time.
 */
export function parseClock(value: unknown): number | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.getHours() * 60 + value.getMinutes();
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round((value - Math.floor(value)) * 24 * 60) % (24 * 60);
  }
  const text = String(value ?? '').trim();
  if (/^noon$/i.test(text)) return 12 * 60;
  if (/^midnight$/i.test(text)) return 0;
  const match = text.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?m?/i) ?? text.match(/(\d{1,2})()\s*([ap])\.?m/i);
  if (!match) return null;
  let hours = +match[1];
  const minutes = match[2] ? +match[2] : 0;
  const half = match[3]?.toLowerCase();
  if (half) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (half === 'p' ? 12 : 0);
  }
  if (hours === 24 && minutes === 0) return 0;
  return hours > 23 || minutes > 59 ? null : hours * 60 + minutes;
}

export function atMinutes(day: Date, minutes: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes);
}

export function addDays(day: Date, count: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + count, day.getHours(), day.getMinutes());
}

// ---- display ----

/** "1:30 PM", the same everywhere: for text that has to match later, whatever the device's language. */
export function clockText(minutes: number): string {
  const hours = Math.floor(minutes / 60) % 24;
  return `${hours % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

export function formatTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** "9:00 AM - 1:00 PM", marked when it finishes on a later day. */
export function formatTimeRange(shift: Pick<Shift, 'startTime' | 'endTime'>): string {
  const overnight = shift.endTime.toDateString() !== shift.startTime.toDateString() &&
    (shift.endTime.getHours() > 0 || shift.endTime.getMinutes() > 0);
  return `${formatTime(shift.startTime)} – ${formatTime(shift.endTime)}${overnight ? ' (+1 day)' : ''}`;
}

export function formatDate(date: Date): string {
  return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

/** The day a shift starts, as real dates where known and the sheet's own wording otherwise. */
export function shiftDay(shift: Shift): string {
  return shift.hasRealDate ? formatDate(shift.startTime) : shift.date || 'No date';
}

export interface DayGroup {
  key: string;
  label: string;
  shifts: Shift[];
}

/** Shifts grouped by day, days and shifts both in time order. */
export function groupByDay(shifts: Shift[]): DayGroup[] {
  const sorted = [...shifts].sort(
    (a, b) => a.startTime.getTime() - b.startTime.getTime() || a.endTime.getTime() - b.endTime.getTime()
  );
  const groups = new Map<string, DayGroup>();
  for (const shift of sorted) {
    const label = shiftDay(shift);
    const key = `${shift.startTime.toDateString()}|${label}`;
    const group = groups.get(key) ?? { key, label, shifts: [] };
    group.shifts.push(shift);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function formatHours(hours: number): string {
  return String(Math.round(hours * 100) / 100);
}

/** A stand-in day for the n-th label that names no calendar date. */
export function placeholderDay(index: number): Date {
  return new Date(2001, 0, 1 + index);
}
