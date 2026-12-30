import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formOptions } from '../signupConverter';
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

describe('parseExcelFile - repeated columns', () => {
  const file = (second: string) => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['ShiftID', 'Date', 'Role', 'StartTime', 'EndTime', 'Capacity', 'Hours', 'Block', 'Block'],
      ['1', '2026-08-01', 'Kitchen', '9:00 AM', '11:00 AM', 1, 2, '', second]
    ]), 'Shifts');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Volunteer', '1'], ['Ana', 1]]), 'Prefs');
    return XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  };

  it('stops when a second column of the same name holds something', () => {
    expect(parseExcelFile(file('Dinner')).errors).toEqual(['The Shifts sheet has more than one column called Block. Keep one of them.']);
  });

  it('ignores an empty one', () => {
    expect(parseExcelFile(file('')).errors).toEqual([]);
  });

  it('has none in the template', () => {
    const wb = XLSX.read(fs.readFileSync(TEMPLATE));
    for (const name of wb.SheetNames) {
      const [headers] = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1 });
      expect(new Set(headers.map(String)).size, name).toBe(headers.length);
    }
  });
});

describe('parseExcelFile - shifts nobody could tell apart', () => {
  const shift = { Date: '2026-08-01', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1, Hours: 2 };
  const errorsFor = (...others: Record<string, unknown>[]) => parseExcelFile(workbookOf(
    [shift, ...others].map((s, i) => ({ ShiftID: i + 1, ...s })), [{ Volunteer: 'Ana' }]
  )).errors;

  it('refuses the same date, time and role twice', () => {
    expect(errorsFor({ ...shift, Role: 'kitchen ' }).join()).toMatch(/same date, time and role.*\(1, 2\)/);
  });

  it('accepts a different date, time or role, and shifts with no role', () => {
    expect(errorsFor(
      { ...shift, Date: '2026-08-02' }, { ...shift, StartTime: '10:00 AM' }, { ...shift, EndTime: '12:00 PM' },
      { ...shift, Role: 'Bar' }, { ...shift, Role: '' }, { ...shift, Role: '' }
    )).toEqual([]);
  });

  it('gives every template shift a form option of its own', () => {
    const { options, errors } = formOptions(toArrayBuffer(fs.readFileSync(TEMPLATE)), false);
    expect(errors).toEqual([]);
    expect(new Set(options).size).toBe(50);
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

describe('parseExcelFile - full-camp blocks', () => {
  const shiftBase = { Date: '2026-08-01', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1, Hours: 2 };

  it('reads the Block column and leaves blank cells unblocked', () => {
    const parsed = parseExcelFile(workbookOf(
      [
        { ShiftID: 1, ...shiftBase, Block: 'Cleanup' },
        { ShiftID: 2, ...shiftBase, Block: '  Cleanup  ' },
        { ShiftID: 3, ...shiftBase, Block: '' },
        { ShiftID: 4, ...shiftBase }
      ],
      [{ Volunteer: 'Ana', 1: 1 }]
    ));

    expect(parsed.shifts.map(s => s.block)).toEqual(['Cleanup', 'Cleanup', undefined, undefined]);
  });

  it('accepts the FullCampBlock spelling too', () => {
    const parsed = parseExcelFile(workbookOf(
      [{ ShiftID: 1, ...shiftBase, FullCampBlock: 'Greeter' }],
      [{ Volunteer: 'Ana', 1: 1 }]
    ));

    expect(parsed.shifts[0].block).toBe('Greeter');
  });

  it('leaves every shift unblocked when the column is absent', () => {
    const parsed = parseExcelFile(workbookOf(
      [{ ShiftID: 1, ...shiftBase }],
      [{ Volunteer: 'Ana', 1: 1 }]
    ));

    expect(parsed.shifts[0].block).toBeUndefined();
  });
});

describe('parseExcelFile - blank preference forms', () => {
  it('names everyone who submitted nothing in a single warning', () => {
    const parsed = parseExcelFile(workbookOf(
      [{ ShiftID: 1, Date: '2026-08-01', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 3, Hours: 2 }],
      [{ Volunteer: 'Ana', 1: 1 }, { Volunteer: 'Ben' }, { Volunteer: 'Cleo' }]
    ));

    const blankFormWarnings = parsed.warnings.filter(w => /no preferences/i.test(w));
    expect(blankFormWarnings).toHaveLength(1);
    expect(blankFormWarnings[0]).toMatch(/Ben/);
    expect(blankFormWarnings[0]).toMatch(/Cleo/);
    expect(parsed.errors).toEqual([]);
  });
});

describe('parseExcelFile - data that would corrupt the model', () => {
  const shiftBase = { Date: '2026-08-01', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1, Hours: 2 };

  it('rejects duplicate shift ids, including ones that only match after normalization', () => {
    const parsed = parseExcelFile(workbookOf(
      [{ ShiftID: 1, ...shiftBase }, { ShiftID: '001', ...shiftBase }],
      [{ Volunteer: 'Ana', 1: 1 }]
    ));

    expect(parsed.errors.join(' ')).toMatch(/Duplicate ShiftID/);
    expect(parsed.errors.join(' ')).toMatch(/"1" appears 2 times/);
  });

  it('accepts distinct ids without complaint', () => {
    const parsed = parseExcelFile(workbookOf(
      [{ ShiftID: 1, ...shiftBase }, { ShiftID: 2, ...shiftBase, Role: 'Bar' }],
      [{ Volunteer: 'Ana', 1: 1 }]
    ));

    expect(parsed.errors).toEqual([]);
  });

  it('warns when block names differ only in capitalization', () => {
    const parsed = parseExcelFile(workbookOf(
      [
        { ShiftID: 1, ...shiftBase, Block: 'Cleanup' },
        { ShiftID: 2, ...shiftBase, Block: 'cleanup' }
      ],
      [{ Volunteer: 'Ana', 1: 1 }]
    ));

    const warning = parsed.warnings.find(w => /capitalization/.test(w));
    expect(warning).toBeDefined();
    expect(warning).toMatch(/"Cleanup"/);
    expect(warning).toMatch(/"cleanup"/);
  });

  it('does not warn when a block name is spelled consistently', () => {
    const parsed = parseExcelFile(workbookOf(
      [
        { ShiftID: 1, ...shiftBase, Block: 'Cleanup' },
        { ShiftID: 2, ...shiftBase, Block: 'Cleanup' }
      ],
      [{ Volunteer: 'Ana', 1: 1 }]
    ));

    expect(parsed.warnings.filter(w => /capitalization/.test(w))).toEqual([]);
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
