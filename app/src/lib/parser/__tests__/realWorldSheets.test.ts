import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { parseExcelFile } from '../excelParser';
import { canWork, shiftsOverlap } from '../../dataModel';
import { shiftDay } from '../../dates';

type Rows = Record<string, unknown>[];

function parse(shifts: Rows, prefs: Rows, names = ['Shifts', 'Prefs']) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(shifts), names[0]);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(prefs), names[1]);
  return parseExcelFile(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
}

const shift = (id: number | string, extra: Record<string, unknown> = {}) => ({
  ShiftID: id, Date: '2026-08-22', Role: 'Bar', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1, Hours: 2, ...extra
});
const ana = [{ Volunteer: 'Ana', 1: 1 }];

describe('dates and times as real sheets hold them', () => {
  it('keeps a shift whose date is a date cell and whose times are text', () => {
    // Regression: these rows used to vanish with only a warning.
    const { shifts, errors } = parse([shift(1, { Date: new Date(2026, 7, 22) })], ana);
    expect(errors).toEqual([]);
    expect(shifts[0].startTime).toEqual(new Date(2026, 7, 22, 9));
    expect(shifts[0].date).toBe('2026-08-22');
    expect(shiftDay(shifts[0])).not.toMatch(/GMT/);
  });

  it('puts time-only cells on their own day', () => {
    // Excel stores a bare time as a fraction with no date at all.
    const { shifts } = parse([
      shift(1, { StartTime: 0.375, EndTime: 0.5 }),
      shift(2, { Date: '2026-08-23', StartTime: 0.375, EndTime: 0.5 })
    ], ana);
    expect(shifts[0].startTime).toEqual(new Date(2026, 7, 22, 9));
    expect(shiftsOverlap(shifts[0], shifts[1])).toBe(false);
  });

  it('runs a shift that ends before it starts into the next day', () => {
    const { shifts, errors } = parse([
      shift(1, { StartTime: '10:00 PM', EndTime: '2:00 AM' }),
      shift(2, { Date: '2026-08-23', StartTime: '1:00 AM', EndTime: '3:00 AM' }),
      shift(3, { Date: '2026-08-23', StartTime: '9:00 AM', EndTime: '11:00 AM' })
    ], ana);
    expect(errors).toEqual([]);
    expect(shifts[0].endTime).toEqual(new Date(2026, 7, 23, 2));
    expect(shiftsOverlap(shifts[0], shifts[1])).toBe(true);
    expect(shiftsOverlap(shifts[0], shifts[2])).toBe(false);
  });

  it('keeps named days apart and in order', () => {
    const { shifts } = parse([
      shift(1, { Date: 'Friday', StartTime: '10:00 PM', EndTime: '2:00 AM' }),
      shift(2, { Date: 'Saturday', StartTime: '1:00 AM', EndTime: '3:00 AM' }),
      shift(3, { Date: 'Friday', StartTime: '9:00 PM', EndTime: '11:00 PM' })
    ], ana);
    expect(shifts.map(s => s.hasRealDate)).toEqual([false, false, false]);
    expect(shiftsOverlap(shifts[0], shifts[1])).toBe(true);
    expect(shiftsOverlap(shifts[0], shifts[2])).toBe(true);
    expect(shiftDay(shifts[1])).toBe('Saturday');
  });

  it('stops on a time it cannot read instead of dropping the shift', () => {
    const { errors } = parse([shift(1), shift(2, { StartTime: 'after lunch' })], ana);
    expect(errors.join()).toMatch(/shift 2/);
  });
});

describe('forgiving names, strict numbers', () => {
  it('accepts any capitalization and spacing for sheets and headers', () => {
    const { errors, shifts, volunteers } = parse(
      [{ 'Shift ID': 1, date: '2026-08-22', ROLE: 'Bar', 'Start Time': '9am', end_time: '11am', capacity: 2, hours: 1.5 }],
      [{ name: 'Ana', 1: 1 }],
      ['shifts ', 'PREFERENCES']
    );
    expect(errors).toEqual([]);
    expect(shifts[0]).toMatchObject({ id: '1', capacity: 2, points: 1.5 });
    expect(volunteers[0].preferences.get('1')).toBe(1);
  });

  it.each([['Capacity', 'two'], ['Capacity', 1.5], ['Hours', 'lots'], ['Hours', -1]])('refuses %s = %s', (column, value) => {
    expect(parse([shift(1, { [column]: value })], ana).errors.join()).toMatch(new RegExp(`Shift 1: ${column}`));
  });

  it('uses the clock when Hours is missing, and says so', () => {
    const { shifts, warnings } = parse([shift(1, { Hours: undefined, EndTime: '11:30 AM' })], ana);
    expect(shifts[0].points).toBe(2.5);
    expect(warnings.join()).toMatch(/No Hours given/);
  });

  it('ignores columns that are not shifts, such as phone numbers', () => {
    const { volunteers } = parse([shift(1)], [{ Volunteer: 'Ana', Phone: 5551234, 1: 1 }]);
    expect([...volunteers[0].preferences.keys()]).toEqual(['1']);
  });
});

describe('who can work what', () => {
  it('reads an X as "cannot work this one"', () => {
    const { shifts, volunteers } = parse([shift(1), shift(2)], [{ Volunteer: 'Ana', 1: 1, 2: 'x' }]);
    expect(shifts.map(s => canWork(volunteers[0], s))).toEqual([true, false]);
  });

  it('honours arrival and departure days', () => {
    const days = ['2026-08-21', '2026-08-22', '2026-08-23'];
    const { shifts, volunteers, errors } = parse(
      days.map((Date, i) => shift(i + 1, { Date })),
      [{ Volunteer: 'Ana', Arrives: '8/22/2026', 1: 1 }, { Volunteer: 'Ben', Leaves: 'Aug 22', 1: 1 }]
    );
    expect(errors).toEqual([]);
    expect(shifts.map(s => canWork(volunteers[0], s))).toEqual([false, true, true]);
    expect(shifts.map(s => canWork(volunteers[1], s))).toEqual([true, true, false]);
  });

  it('honours arrival by a named day', () => {
    const { shifts, volunteers } = parse(
      ['Friday', 'Saturday'].map((Date, i) => shift(i + 1, { Date })),
      [{ Volunteer: 'Ana', Arrives: 'saturday' }]
    );
    expect(shifts.map(s => canWork(volunteers[0], s))).toEqual([false, true]);
  });

  it('matches required skills', () => {
    const { shifts, volunteers } = parse(
      [shift(1, { Requires: 'Bar license' }), shift(2)],
      [{ Volunteer: 'Ana', Skills: 'First aid, bar License' }, { Volunteer: 'Ben' }]
    );
    expect(shifts.map(s => canWork(volunteers[0], s))).toEqual([true, true]);
    expect(shifts.map(s => canWork(volunteers[1], s))).toEqual([false, true]);
  });
});
