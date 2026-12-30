import type { Shift } from '../../types';

/** Escape text as the iCalendar format (RFC 5545) requires. */
function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Lines may be at most 75 bytes; longer ones continue after a space. */
function fold(line: string): string {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = '';
  for (const char of line) {
    if (encoder.encode(current + char).length > (parts.length === 0 ? 75 : 74)) {
      parts.push(current);
      current = '';
    }
    current += char;
  }
  return [...parts, current].join('\r\n ');
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local time with no zone: 9:00 means 9:00 wherever the event is held. */
function floating(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${pad(date.getHours())}${pad(date.getMinutes())}00`;
}

export function hash(text: string): string {
  let value = 5381;
  for (const char of text) value = ((value * 33) ^ char.codePointAt(0)!) >>> 0;
  return value.toString(36);
}

/** Calendars need real dates; a schedule of "Friday" and "Day 2" has none. */
export function hasCalendarDates(shifts: Shift[]): boolean {
  return shifts.length > 0 && shifts.every(s => s.hasRealDate);
}

/** One person's shifts as a calendar file. */
export function buildCalendar(person: string, shifts: Shift[], now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Shift Sorting Hat//EN',
    'CALSCALE:GREGORIAN',
    ...shifts.flatMap(shift => [
      'BEGIN:VEVENT',
      `UID:${hash(`${person}|${shift.id}|${floating(shift.startTime)}`)}@shift-sorting-hat`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${floating(shift.startTime)}`,
      `DTEND:${floating(shift.endTime)}`,
      `SUMMARY:${escapeText(shift.role || `Shift ${shift.id}`)}`,
      `DESCRIPTION:${escapeText(`Shift ${shift.id}`)}`,
      'END:VEVENT'
    ]),
    'END:VCALENDAR'
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}
