import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseExcelFile } from '../excelParser';

/**
 * Parsing is the messiest surface in the app - Excel hands times over as
 * strings, as Date objects, or as serial fractions of a day, and each path
 * lands somewhere different. These pin the behaviour, including the shipped
 * template that every user starts from.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.resolve(here, '../../../../public/ShiftSortingHat_InputTemplate.xlsx');

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

/** Build an .xlsx in memory from plain rows. */
function workbookOf(
  shiftRows: Record<string, unknown>[],
  prefRows: Record<string, unknown>[]
): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(shiftRows), 'Shifts');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(prefRows), 'Prefs');
  return XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
}

describe('parseExcelFile - the shipped template', () => {
  it('parses the template every user starts from', () => {
    const parsed = parseExcelFile(toArrayBuffer(fs.readFileSync(TEMPLATE)));

    expect(parsed.errors).toEqual([]);
    expect(parsed.shifts.length).toBe(50);
    expect(parsed.volunteers.length).toBe(38);
  });

  it('gives every template shift a usable time range', () => {
    const parsed = parseExcelFile(toArrayBuffer(fs.readFileSync(TEMPLATE)));

    for (const shift of parsed.shifts) {
      expect(Number.isNaN(shift.startTime.getTime()), `${shift.id} start`).toBe(false);
      expect(Number.isNaN(shift.endTime.getTime()), `${shift.id} end`).toBe(false);
      expect(shift.endTime.getTime(), `${shift.id} range`).toBeGreaterThan(shift.startTime.getTime());
    }
  });

  it('reads preferences as ranks against real shift ids', () => {
    const parsed = parseExcelFile(toArrayBuffer(fs.readFileSync(TEMPLATE)));
    const shiftIds = new Set(parsed.shifts.map(s => s.id));

    const withPrefs = parsed.volunteers.filter(v => v.preferences.size > 0);
    expect(withPrefs.length).toBeGreaterThan(0);

    for (const vol of withPrefs) {
      for (const [shiftId, rank] of vol.preferences) {
        expect(shiftIds.has(shiftId), `${vol.name} -> ${shiftId}`).toBe(true);
        expect(rank).toBeGreaterThanOrEqual(1);
      }
    }
  });
});

describe('parseExcelFile - Hours and legacy Points columns', () => {
  const shiftBase = { ShiftID: 1, Date: '2026-08-01', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1 };

  it('reads the Hours column', () => {
    const parsed = parseExcelFile(workbookOf(
      [{ ...shiftBase, Hours: 2.5 }],
      [{ Volunteer: 'Ana', PreAssignedHours: 3, 1: 1 }]
    ));

    expect(parsed.shifts[0].points).toBe(2.5);
    expect(parsed.volunteers[0].preAssignedPoints).toBe(3);
  });

  it('still reads files written with the old Points columns', () => {
    // Last year's spreadsheets must keep working untouched.
    const parsed = parseExcelFile(workbookOf(
      [{ ...shiftBase, Points: 2.5 }],
      [{ Volunteer: 'Ana', PreAssignedPoints: 3, 1: 1 }]
    ));

    expect(parsed.errors).toEqual([]);
    expect(parsed.shifts[0].points).toBe(2.5);
    expect(parsed.volunteers[0].preAssignedPoints).toBe(3);
  });

  it('prefers Hours when a file somehow carries both', () => {
    const parsed = parseExcelFile(workbookOf(
      [{ ...shiftBase, Hours: 4, Points: 2 }],
      [{ Volunteer: 'Ana', 1: 1 }]
    ));

    expect(parsed.shifts[0].points).toBe(4);
  });

  it('does not mistake a workload column for a shift id', () => {
    for (const column of ['PreAssignedHours', 'PreAssignedPoints', 'MinPoints']) {
      const parsed = parseExcelFile(workbookOf(
        [{ ...shiftBase, Hours: 2 }],
        [{ Volunteer: 'Ana', [column]: 3, 1: 1 }]
      ));

      expect([...parsed.volunteers[0].preferences.keys()], column).toEqual(['1']);
    }
  });
});

describe('parseExcelFile - shift ids', () => {
  it('treats "001", 1 and "1.0" as the same shift', () => {
    const buffer = workbookOf(
      [
        { ShiftID: '001', Date: '2026-08-01', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1, Points: 2 },
        { ShiftID: 2.0, Date: '2026-08-01', Role: 'Bar', StartTime: '1:00 PM', EndTime: '3:00 PM', Capacity: 1, Points: 2 }
      ],
      [{ Volunteer: 'Ana', PreAssignedPoints: 0, 1: 1, 2: 2 }]
    );

    const parsed = parseExcelFile(buffer);

    expect(parsed.shifts.map(s => s.id)).toEqual(['1', '2']);
    expect([...parsed.volunteers[0].preferences.entries()]).toEqual([['1', 1], ['2', 2]]);
  });
});

describe('parseExcelFile - missing or malformed input', () => {
  it('reports a missing Shifts sheet rather than throwing', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ Volunteer: 'Ana' }]), 'Prefs');
    const parsed = parseExcelFile(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);

    expect(parsed.errors.join(' ')).toMatch(/Shifts/);
  });

  it('reports a missing Prefs sheet rather than throwing', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([{ ShiftID: 1, Date: '2026-08-01', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1, Points: 2 }]),
      'Shifts'
    );
    const parsed = parseExcelFile(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);

    expect(parsed.errors.join(' ')).toMatch(/Prefs/);
  });

  it('does not throw on a file that is not a spreadsheet at all', () => {
    const junk = new TextEncoder().encode('this is not a spreadsheet').buffer;
    const parsed = parseExcelFile(junk as ArrayBuffer);

    expect(parsed.errors.length).toBeGreaterThan(0);
    expect(parsed.shifts).toEqual([]);
  });

  it('warns about a volunteer with no preferences instead of dropping them', () => {
    const buffer = workbookOf(
      [{ ShiftID: 1, Date: '2026-08-01', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1, Points: 2 }],
      [{ Volunteer: 'Ana', PreAssignedPoints: 0, 1: 1 }, { Volunteer: 'Ben', PreAssignedPoints: 0 }]
    );

    const parsed = parseExcelFile(buffer);

    expect(parsed.volunteers.map(v => v.name)).toEqual(['Ana', 'Ben']);
    expect(parsed.warnings.join(' ')).toMatch(/Ben/);
  });

  it('defaults PreAssignedPoints to zero when the column is absent', () => {
    const buffer = workbookOf(
      [{ ShiftID: 1, Date: '2026-08-01', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1, Points: 2 }],
      [{ Volunteer: 'Ana', 1: 1 }]
    );

    const parsed = parseExcelFile(buffer);

    expect(parsed.volunteers[0].preAssignedPoints).toBe(0);
  });
});
