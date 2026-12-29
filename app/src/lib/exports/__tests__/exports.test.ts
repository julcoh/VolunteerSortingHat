import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { strFromU8, unzipSync } from 'fflate';
import { buildCalendar, hasCalendarDates } from '../ics';
import { buildWorkbook } from '../workbook';
import { buildDailyRoster, buildPersonalSchedules } from '../pdf';
import { safeFilename, zipFiles } from '../download';
import { makeSettings, makeShift, makeVolunteer } from '../../solver/testFixtures';
import type { Assignment } from '../../../types';

const shifts = [
  { ...makeShift('9', '2026-08-31', 8, 10, { capacity: 2 }), role: 'Monday gate', hasRealDate: true },
  { ...makeShift('1', '2026-08-29', 8, 10, { points: 2 }), role: 'Kitchen, early; "A"', hasRealDate: true },
  { ...makeShift('2', '2026-08-30', 20, 22, { points: 3 }), role: 'Bar', hasRealDate: true }
];
const people = [makeVolunteer('Ana', { '1': 1 }), makeVolunteer('Zoë Łucka', { '2': 2, '9': 1 }, 4)];
const settings = makeSettings({ minPoints: 0, maxOver: 20 });
const at = (volunteerName: string, shiftId: string): Assignment => ({ volunteerName, shiftId });
const assignments = [at('Ana', '1'), at('Zoë Łucka', '2'), at('Zoë Łucka', '9')];
const data = { shifts, volunteers: people, settings, assignments, result: null, edited: true };

const pdfText = (doc: { output(): string }) => doc.output();

describe('Excel export', () => {
  const read = (name: string) =>
    XLSX.utils.sheet_to_json<Record<string, unknown>>(buildWorkbook(data).Sheets[name]);

  it('lists days in calendar order with everyone on each shift', () => {
    expect(read('Schedule').map(r => r.ShiftID)).toEqual(['1', '2', '9']);
    expect(read('Schedule')[2]).toMatchObject({ Needed: 2, Filled: 1, 'Person 1': 'Zoë Łucka' });
  });

  it('follows the schedule it is given, not the one the optimizer made', () => {
    const book = buildWorkbook({ ...data, assignments: [at('Ana', '2')] });
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets['By person']);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ Volunteer: 'Ana', ShiftID: '2', 'Their choice': 'Not ranked' });
  });

  it('counts hours already worked', () => {
    expect(read('Totals')[1]).toMatchObject({ 'Already worked': 4, 'Assigned hours': 4, 'Total hours': 8 });
  });
});

describe('PDF exports', () => {
  it('puts days in calendar order and shows hand edits', async () => {
    const text = pdfText(await buildDailyRoster(shifts, [at('Ana', '2')]));
    const order = ['Aug 29', 'Aug 30', 'Aug 31'].map(d => text.indexOf(d));
    expect(order.every(i => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text.split('(Ana)')).toHaveLength(2);
  });

  it('gives each person their own list', async () => {
    const text = pdfText(await buildPersonalSchedules(shifts, people, settings, assignments));
    expect(text).toContain('(Ana)');
    expect(text).toContain('(Monday gate)');
  });

  it('survives a busy event without error', async () => {
    const many = Array.from({ length: 120 }, (_, i) => makeShift(String(i), '2026-08-29', 8, 10, { capacity: 6 }));
    const doc = await buildDailyRoster(many, many.map(s => at('Ana', s.id)));
    expect(doc.getNumberOfPages()).toBeGreaterThan(3);
  });
});

describe('calendars', () => {
  const ics = buildCalendar('Ana', [shifts[1]], new Date('2026-01-01T00:00:00Z'));

  it('writes local times and escapes punctuation', () => {
    expect(ics).toContain('DTSTART:20260829T080000\r\n');
    expect(ics).toContain('SUMMARY:Kitchen\\, early\\; "A"');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
  });

  it('keeps lines within 75 bytes', () => {
    const long = buildCalendar('Ana', [{ ...shifts[0], role: 'Ünïcode '.repeat(30) }]);
    for (const line of long.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  });

  it('is only offered for real dates', () => {
    expect(hasCalendarDates(shifts)).toBe(true);
    expect(hasCalendarDates([{ ...shifts[0], hasRealDate: false }])).toBe(false);
  });
});

describe('zip of files', () => {
  it('holds every file once, even when two names clash', () => {
    const zip = zipFiles([{ name: 'Ana.ics', content: 'one' }, { name: 'Ana.ics', content: 'two' }]);
    const back = unzipSync(zip);
    expect(Object.keys(back)).toEqual(['Ana.ics', 'Ana-2.ics']);
    expect(Object.values(back).map(f => strFromU8(f))).toEqual(['one', 'two']);
  });

  it('makes names safe for any system', () => {
    expect(safeFilename('Zoë "Z" / Łucka')).toBe('Zoë-Z-Łucka');
    expect(safeFilename('???')).toBe('person');
  });
});
