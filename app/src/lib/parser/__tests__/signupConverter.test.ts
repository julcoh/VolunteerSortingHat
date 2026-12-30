import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { convertSignups, formOptions, normalizeLabel } from '../signupConverter';
import { parseExcelFile } from '../excelParser';

/**
 * The converter's whole job is turning form labels back into shift ids. The
 * failure that matters is a label that quietly fails to match: the volunteer
 * loses a preference and nothing says so. These pin both the matching and the
 * reporting, and check the output is readable by the app's own parser -
 * which is the only definition of "correct" that counts.
 */

const SHIFT_HEADER = 'ShiftID,Date,Role,StartTime,EndTime,Capacity,Hours,Jotform Label';

function shiftsCsv(rows: string[]): ArrayBuffer {
  return new TextEncoder().encode([SHIFT_HEADER, ...rows].join('\n')).buffer as ArrayBuffer;
}

function signupCsv(body: string): ArrayBuffer {
  return new TextEncoder().encode(body).buffer as ArrayBuffer;
}

const THREE_SHIFTS = shiftsCsv([
  '001,2026-09-01,Kitchen,8:00 AM,11:00 AM,2,3,"Tuesday: Kitchen"',
  '002,2026-09-02,Bar,5:00 PM,8:00 PM,2,3,"Wednesday: Bar"',
  '003,2026-09-03,Trash,8:00 AM,10:00 AM,2,2,"Thursday: Trash"'
]);

describe('normalizeLabel', () => {
  it('ignores the things a form and a spreadsheet disagree about', () => {
    expect(normalizeLabel('  Tuesday:  Kitchen ')).toBe(normalizeLabel('Tuesday: Kitchen'));
    expect(normalizeLabel('TUESDAY: KITCHEN')).toBe(normalizeLabel('Tuesday: Kitchen'));
    expect(normalizeLabel('Ice Run – Set-Up')).toBe(normalizeLabel('Ice Run - Set-Up'));
    expect(normalizeLabel('Nobby’s Shift')).toBe(normalizeLabel("Nobby's Shift"));
  });

  it('keeps genuinely different labels apart', () => {
    expect(normalizeLabel('Tuesday: Kitchen')).not.toBe(normalizeLabel('Tuesday: Kitchens'));
  });
});

describe('convertSignups', () => {
  it('turns ranked labels into a Prefs tab the app can read back', () => {
    const result = convertSignups(THREE_SHIFTS, true, signupCsv(
      'Submission Date,Name,#1 Shift Preference,#2 Shift Preference\n' +
      '2026-08-18,Ana,"Wednesday: Bar","Tuesday: Kitchen"\n' +
      '2026-08-18,Ben,"Thursday: Trash",\n'
    ));

    expect(result.errors).toEqual([]);
    expect(result.unmatched).toEqual([]);
    expect(result.matchedCount).toBe(3);
    expect(result.volunteers).toEqual(['Ana', 'Ben']);

    const reparsed = parseExcelFile(result.workbook);
    expect(reparsed.errors).toEqual([]);
    expect(reparsed.shifts.map(s => s.id)).toEqual(['1', '2', '3']);

    const ana = reparsed.volunteers.find(v => v.name === 'Ana')!;
    expect(ana.preferences.get('2')).toBe(1);
    expect(ana.preferences.get('1')).toBe(2);
    const ben = reparsed.volunteers.find(v => v.name === 'Ben')!;
    expect(ben.preferences.get('3')).toBe(1);
    expect(ben.preferences.size).toBe(1);
  });

  it('reads the rank from the column heading, not the column order', () => {
    const result = convertSignups(THREE_SHIFTS, true, signupCsv(
      'Name,#3 Shift Preference,#1 Shift Preference\n' +
      'Ana,"Tuesday: Kitchen","Wednesday: Bar"\n'
    ));

    const ana = parseExcelFile(result.workbook).volunteers[0];
    expect(ana.preferences.get('1')).toBe(3);
    expect(ana.preferences.get('2')).toBe(1);
  });

  it('reports every choice that matched no shift instead of dropping it', () => {
    const result = convertSignups(THREE_SHIFTS, true, signupCsv(
      'Name,#1 Shift Preference,#2 Shift Preference\n' +
      'Ana,"Tuesday: Kitchen","Friday: Nonexistent Shift"\n'
    ));

    expect(result.matchedCount).toBe(1);
    expect(result.unmatched).toEqual([
      { volunteer: 'Ana', rank: 2, label: 'Friday: Nonexistent Shift' }
    ]);
  });

  it('matches despite whitespace, case and curly punctuation differences', () => {
    const shifts = shiftsCsv(['001,2026-09-01,Ice,8:00 AM,11:00 AM,2,3,"Tuesday: Ice Run - Set-Up"']);
    const result = convertSignups(shifts, true, signupCsv(
      'Name,#1 Shift Preference\n' +
      'Ana,"tuesday:  Ice Run – Set-Up "\n'
    ));

    expect(result.unmatched).toEqual([]);
    expect(result.matchedCount).toBe(1);
  });

  it('keeps a volunteer whose form was blank, with no preferences', () => {
    const result = convertSignups(THREE_SHIFTS, true, signupCsv(
      'Name,#1 Shift Preference\n' +
      'Ana,"Tuesday: Kitchen"\n' +
      'Ben,\n'
    ));

    expect(result.volunteersWithoutPreferences).toEqual(['Ben']);
    expect(result.warnings.join(' ')).toMatch(/Ben/);

    const reparsed = parseExcelFile(result.workbook);
    expect(reparsed.volunteers.map(v => v.name)).toEqual(['Ana', 'Ben']);
    expect(reparsed.volunteers.find(v => v.name === 'Ben')!.preferences.size).toBe(0);
  });

  it('uses the later submission when someone fills the form twice', () => {
    const result = convertSignups(THREE_SHIFTS, true, signupCsv(
      'Name,#1 Shift Preference\n' +
      'Ana,"Tuesday: Kitchen"\n' +
      'Ana,"Wednesday: Bar"\n'
    ));

    expect(result.volunteers).toEqual(['Ana']);
    expect(result.warnings.join(' ')).toMatch(/more than once/);
    const ana = parseExcelFile(result.workbook).volunteers[0];
    expect(ana.preferences.get('2')).toBe(1);
    expect(ana.preferences.has('1')).toBe(false);
  });

  it('keeps the better rank when someone picks one shift twice', () => {
    const result = convertSignups(THREE_SHIFTS, true, signupCsv(
      'Name,#1 Shift Preference,#2 Shift Preference\n' +
      'Ana,"Tuesday: Kitchen","Tuesday: Kitchen"\n'
    ));

    const ana = parseExcelFile(result.workbook).volunteers[0];
    expect(ana.preferences.get('1')).toBe(1);
  });

  it('passes the Shifts tab through untouched, including the Block column', () => {
    const shifts = new TextEncoder().encode([
      'ShiftID,Date,Role,StartTime,EndTime,Capacity,Hours,Block,Jotform Label',
      '001,2026-09-01,Kitchen,8:00 AM,11:00 AM,4,3,Camp Cleanup,"Tuesday: Kitchen"'
    ].join('\n')).buffer as ArrayBuffer;

    const result = convertSignups(shifts, true, signupCsv('Name,#1 Shift Preference\nAna,"Tuesday: Kitchen"\n'));

    const reparsed = parseExcelFile(result.workbook);
    expect(reparsed.shifts[0].block).toBe('Camp Cleanup');
    expect(reparsed.shifts[0].capacity).toBe(4);
    expect(reparsed.shifts[0].points).toBe(3);
  });

  it('accepts a shifts spreadsheet as well as a shifts CSV', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{
      ShiftID: '001', Date: '2026-09-01', Role: 'Kitchen', StartTime: '8:00 AM',
      EndTime: '11:00 AM', Capacity: 2, Hours: 3, 'Jotform Label': 'Tuesday: Kitchen'
    }]), 'Shifts');
    const xlsx = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;

    const result = convertSignups(xlsx, false, signupCsv('Name,#1 Shift Preference\nAna,"Tuesday: Kitchen"\n'));

    expect(result.errors).toEqual([]);
    expect(result.matchedCount).toBe(1);
  });

  it('never spreads one answer across several shifts: it asks which was meant', () => {
    const shifts = shiftsCsv([
      '001,"Tuesday, Sep 1",Kitchen,8:00 AM,11:00 AM,2,3,',
      '002,"Tuesday, Sep 1",Kitchen,1:00 PM,3:00 PM,2,3,'
    ]);
    const file = signupCsv('Name,#1 Shift Preference\nAna,"Tuesday, Sep 1: Kitchen"\n');
    const result = convertSignups(shifts, true, file);
    expect(result.matchedCount).toBe(0);
    expect(result.unmatched).toEqual([{ volunteer: 'Ana', rank: 1, label: 'Tuesday, Sep 1: Kitchen' }]);

    const settled = convertSignups(shifts, true, file, { matches: { [normalizeLabel('Tuesday, Sep 1: Kitchen')]: '2' } });
    expect([...parseExcelFile(settled.workbook).volunteers[0].preferences]).toEqual([['2', 1]]);
  });

  it('tells the same job at two times apart, however the times are typed', () => {
    const shifts = shiftsCsv([
      '001,"Tuesday, Sep 1",Kitchen,08:00,11:00,2,3,',
      '002,"Tuesday, Sep 1",Kitchen,1:00:00 PM,3:00 PM,2,3,'
    ]);
    expect(formOptions(shifts, true).options).toEqual([
      'Tuesday, Sep 1, 8:00 AM - 11:00 AM: Kitchen', 'Tuesday, Sep 1, 1:00 PM - 3:00 PM: Kitchen'
    ]);
    const result = convertSignups(shifts, true, signupCsv(
      'Name,Choice 1,Choice 2\nAna,"Tuesday, Sep 1, 01:00pm–3:00 p.m.: Kitchen","Tuesday, Sep 1, 8:00 AM - 11:00 AM: Kitchen"\n'
    ));
    expect(result.unmatched).toEqual([]);
    expect([...parseExcelFile(result.workbook).volunteers[0].preferences].sort()).toEqual([['1', 2], ['2', 1]]);
  });

  it('refuses two shifts with the same date, time and role', () => {
    const shifts = shiftsCsv([
      '001,2026-09-01,Kitchen,8:00 AM,11:00 AM,2,3,', '002,2026-09-01,kitchen,8:00,11:00,2,3,'
    ]);
    expect(formOptions(shifts, true)).toEqual({ options: [], errors: [expect.stringMatching(/same date, time and role.*\(1, 2\)/)] });
    expect(convertSignups(shifts, true, signupCsv('Name,Choice 1\nAna,x\n')).errors).toHaveLength(1);
  });

  it('matches on Date and Role when there is no label column at all', () => {
    // The common case: the form's options were written from the shift list,
    // so "<Date>: <Role>" is exactly what people saw.
    const shifts = new TextEncoder().encode([
      'ShiftID,Date,Role,StartTime,EndTime,Capacity,Hours',
      '001,"Sunday, Aug 30","Trash, Compost",2:00 PM,3:00 PM,1,2',
      '002,"Monday, August 31","Dinner Prep, Food Run",5:00 PM,7:00 PM,2,2'
    ].join('\n')).buffer as ArrayBuffer;

    const result = convertSignups(shifts, true, signupCsv(
      'Name,#1 Shift Preference,#2 Shift Preference\n' +
      'Ana,"Monday, August 31: Dinner Prep, Food Run","Sunday, Aug 30: Trash, Compost"\n'
    ));

    expect(result.errors).toEqual([]);
    expect(result.unmatched).toEqual([]);
    expect(result.strategiesUsed).toEqual(['date-and-role']);

    const ana = parseExcelFile(result.workbook).volunteers[0];
    expect(ana.preferences.get('2')).toBe(1);
    expect(ana.preferences.get('1')).toBe(2);
  });

  it('prefers an explicit label but still accepts Date and Role', () => {
    const shifts = shiftsCsv([
      '001,2026-09-01,Kitchen,8:00 AM,11:00 AM,2,3,"Tuesday Brunch Crew"',
      '002,2026-09-02,Bar,5:00 PM,8:00 PM,2,3,'
    ]);
    const result = convertSignups(shifts, true, signupCsv(
      'Name,#1 Shift Preference,#2 Shift Preference\n' +
      'Ana,"Tuesday Brunch Crew","2026-09-02: Bar"\n'
    ));

    expect(result.unmatched).toEqual([]);
    expect([...result.strategiesUsed].sort()).toEqual(['date-and-role', 'label-column']);
  });

  it('names shifts with nothing at all to match on', () => {
    const shifts = new TextEncoder().encode([
      'ShiftID,Date,Role,StartTime,EndTime,Capacity,Hours,Jotform Label',
      '001,2026-09-01,Kitchen,8:00 AM,11:00 AM,2,3,"Tuesday: Kitchen"',
      '002,,,5:00 PM,8:00 PM,2,3,'
    ].join('\n')).buffer as ArrayBuffer;

    const result = convertSignups(shifts, true, signupCsv('Name,#1 Shift Preference\nAna,"Tuesday: Kitchen"\n'));

    expect(result.shiftsWithoutLabels).toEqual(['2']);
    expect(result.warnings.join(' ')).toMatch(/neither a form label nor a Date and Role/);
  });

  it('explains a signup file with no name column', () => {
    const result = convertSignups(THREE_SHIFTS, true, signupCsv(
      'Who,#1 Shift Preference\nAna,"Tuesday: Kitchen"\n'
    ));

    expect(result.errors.join(' ')).toMatch(/need a "Name" column/);
  });

  it('reads the columns it is told to, in the order given', () => {
    const file = signupCsv('Who,Favourite,Backup\nAna,"Tuesday: Kitchen","Wednesday: Bar"\n');
    const result = convertSignups(THREE_SHIFTS, true, file, { nameColumn: 'Who', choiceColumns: ['Backup', 'Favourite'] });

    expect(result.errors).toEqual([]);
    const ana = parseExcelFile(result.workbook).volunteers[0];
    expect(ana.preferences.get('2')).toBe(1);
    expect(ana.preferences.get('1')).toBe(2);
  });

  it('finds the choice columns by their answers when headings do not help', () => {
    const result = convertSignups(THREE_SHIFTS, true, signupCsv(
      'Timestamp,Name,Shirt size,Favourite,Backup\n1/1/26,Ana,M,"Tuesday: Kitchen","Wednesday: Bar"\n'
    ));
    expect(result.columns).toMatchObject({ name: 'Name', choices: ['Favourite', 'Backup'] });
    expect(result.unmatched).toEqual([]);
  });

  it('accepts an answer matched to a shift by hand', () => {
    const file = signupCsv('Name,Choice 1\nAna,"Weds bar"\n');
    expect(convertSignups(THREE_SHIFTS, true, file).unmatched).toHaveLength(1);

    const fixed = convertSignups(THREE_SHIFTS, true, file, { matches: { [normalizeLabel('Weds bar')]: '2' } });
    expect(fixed.unmatched).toEqual([]);
    expect(parseExcelFile(fixed.workbook).volunteers[0].preferences.get('2')).toBe(1);
  });

  it('matches real date cells by how the sheet shows them, and reads answers from a spreadsheet', () => {
    const book = (name: string, rows: Record<string, unknown>[]) => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows, { dateNF: 'yyyy-mm-dd' }), name);
      return XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    };
    const result = convertSignups(
      book('Shifts', [{ ShiftID: 1, Date: new Date(2026, 8, 1), Role: 'Bar', StartTime: '8:00 AM', EndTime: '9:00 AM', Capacity: 1, Hours: 1 }]),
      false,
      book('Form Responses 1', [{ Name: 'Ana', 'Choice 1': '2026-09-01: Bar' }]),
      { signupIsCsv: false }
    );
    expect(result.errors).toEqual([]);
    expect(result.unmatched).toEqual([]);
    expect(parseExcelFile(result.workbook).shifts[0].startTime).toEqual(new Date(2026, 8, 1, 8));
  });
});
