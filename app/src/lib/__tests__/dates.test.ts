import { describe, it, expect } from 'vitest';
import { fromSerial, groupByDay, parseClock, parseDay, usesDayFirst } from '../dates';
import { makeShift } from '../solver/testFixtures';

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d);

describe('parseDay', () => {
  it.each([
    ['2026-08-23', day(2026, 8, 23)],
    ['8/23/2026', day(2026, 8, 23)],
    ['8/23/26', day(2026, 8, 23)],
    ['23/8/2026', day(2026, 8, 23)],
    ['23.08.2026', day(2026, 8, 23)],
    ['August 23, 2026', day(2026, 8, 23)],
    ['23 Aug 2026', day(2026, 8, 23)],
    ['Sun Aug 23rd 2026', day(2026, 8, 23)]
  ])('reads %s', (text, expected) => {
    expect(parseDay(text)?.date).toEqual(expected);
  });

  it('works out a missing year from the weekday', () => {
    const today = day(2026, 1, 15);
    expect(parseDay('Saturday, Aug 23', { today })?.date).toEqual(day(2025, 8, 23));
    expect(parseDay('Sunday, Aug 23', { today })?.date).toEqual(day(2026, 8, 23));
  });

  it('uses this year when nothing says otherwise', () => {
    expect(parseDay('Aug 23', { today: day(2026, 1, 15) })?.date).toEqual(day(2026, 8, 23));
  });

  it('reads day-first dates once the sheet shows it uses them', () => {
    expect(usesDayFirst(['13/08/2026', '01/09/2026'])).toBe(true);
    expect(parseDay('01/09/2026', { dayFirst: true })?.date).toEqual(day(2026, 9, 1));
    expect(parseDay('01/09/2026')?.date).toEqual(day(2026, 1, 9));
  });

  it('returns null for labels and impossible dates', () => {
    for (const text of ['Friday', 'Day 2', 'Setup', '2026-02-31', '', null, 3]) {
      expect(parseDay(text), String(text)).toBeNull();
    }
  });

  it('keeps a time that comes with the date', () => {
    expect(parseDay('8/23/2026 9:30 PM')).toEqual({ date: day(2026, 8, 23), minutes: 21 * 60 + 30 });
    expect(fromSerial(46257.5)).toEqual({ date: day(2026, 8, 23), minutes: 720 });
  });
});

describe('parseClock', () => {
  it.each([
    ['9:00 AM', 540], ['12:00 AM', 0], ['12:15 pm', 735], ['21:30', 1290], ['9am', 540],
    ['10:00:00 PM', 1320], ['noon', 720], ['midnight', 0], ['24:00', 0], [0.375, 540], [46257.5, 720]
  ])('reads %s', (value, minutes) => {
    expect(parseClock(value)).toBe(minutes);
  });

  it('rejects what is not a time', () => {
    for (const value of ['25:00', '13:00 PM', 'late', '', null, 'TBD']) expect(parseClock(value), String(value)).toBeNull();
  });
});

describe('groupByDay', () => {
  it('orders days by date, not by the alphabet', () => {
    const groups = groupByDay([
      makeShift('c', '2026-08-31', 8, 10), makeShift('a', '2026-08-29', 14, 16),
      makeShift('b', '2026-08-29', 8, 10), makeShift('d', '2026-09-01', 8, 10)
    ]);
    expect(groups.map(g => g.shifts.map(s => s.id))).toEqual([['b', 'a'], ['c'], ['d']]);
  });
});
