import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { useAppStore } from '../../store/appStore';
import { buildEventFile, SCHEDULE_SHEET, SETTINGS_SHEET } from '../eventFile';
import { zipFiles } from '../exports/download';
import { openFile } from '../parser/openFile';
import { formOptions } from '../parser/signupConverter';

/**
 * The promise of an event file is that nothing is lost: what comes back is
 * what was saved. These save through the real workbook and open it through the
 * real reader, into the same store the app uses.
 */

const TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../public/ShiftSortingHat_InputTemplate.xlsx');
const template = () => new Uint8Array(fs.readFileSync(TEMPLATE)).buffer as ArrayBuffer;
const store = () => useAppStore.getState();

const write = (book: XLSX.WorkBook) => XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
const build = () => {
  const s = store();
  return buildEventFile({ shifts: s.shifts, volunteers: s.volunteers, settings: s.settings, result: s.solverResult, manual: s.manualAssignments, locked: s.locked, stale: s.resultStale });
};
const reopen = (bytes = write(build()), name = 'event-file.xlsx') => store().setData(openFile(name, bytes));

const sorted = (list: { volunteerName: string; shiftId: string }[]) => list.map(a => `${a.shiftId} ${a.volunteerName}`).sort();
const snapshot = () => {
  const { shifts, volunteers, settings, solverResult, manualAssignments, locked, resultStale, step } = store();
  return {
    shifts, volunteers, settings, resultStale, step, locked: sorted(locked),
    manual: manualAssignments && sorted(manualAssignments),
    result: solverResult && { ...solverResult, assignments: sorted(solverResult.assignments) }
  };
};

const workbook = (shifts: Record<string, unknown>[], people: Record<string, unknown>[]) => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(shifts), 'Shifts');
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(people), 'Prefs');
  return write(book);
};
const shift = { Date: 'Friday, Aug 28', Role: 'Kitchen', StartTime: '9:00 AM', EndTime: '11:00 AM', Capacity: 1, Hours: 2 };

beforeEach(() => store().clearData());
afterEach(() => vi.useRealTimers());

describe('saving an event and opening it again', () => {
  const makeSchedule = () => {
    reopen(template(), 'template.xlsx');
    store().updateSettings({ minPoints: 3, maxOver: 2.5, maxShifts: 7, forbidBackToBack: true, evenShifts: false, backToBackGap: 1.5, guaranteeLevel: 4 });
    store().updateShift('3', { capacity: 5, points: 2.75 });
    store().updateVolunteer(store().volunteers[2].name, { preAssignedPoints: 1.5 });
    const [a, b, c, d] = store().volunteers.map(v => v.name);
    store().setSolverResult({
      status: 'feasible', timeLimited: true, autoAdjustments: { maxOverIncrease: 1, guaranteeLoweredTo: 0, minHoursFactor: 0.5, maxShiftsRaisedTo: 9 },
      assignments: [{ volunteerName: a, shiftId: '1' }, { volunteerName: b, shiftId: '2' }, { volunteerName: c, shiftId: '3' }]
    });
    return [a, b, c, d];
  };

  it('brings back the data, settings, schedule, hand edits and pins', () => {
    const [a, b, , d] = makeSchedule();
    store().moveAssignment(a, '1', '5');
    store().addAssignment(d, '2');
    store().toggleLock(b, '2');
    const before = snapshot();
    reopen();
    expect(store().parseErrors).toEqual([]);
    expect(snapshot()).toEqual(before);
    expect(before).toMatchObject({ step: 'results', resultStale: false, result: { runId: expect.stringMatching(/^\w{4}$/) } });
  });

  it('brings back a schedule that was never touched, or was out of date', () => {
    makeSchedule();
    const untouched = snapshot();
    reopen();
    expect(snapshot()).toEqual(untouched);
    store().updateSettings({ maxShifts: 3 });
    reopen();
    expect(store()).toMatchObject({ resultStale: true, settings: { maxShifts: 3 } });
  });

  it('opens from inside the zip of everything', () => {
    makeSchedule();
    const before = snapshot();
    const zip = zipFiles([{ name: 'schedule.xlsx', content: 'x' }, { name: 'event-file_26-12-30_K7QM.xlsx', content: new Uint8Array(write(build())) }]);
    reopen(zip.buffer, 'schedule-everything.zip');
    expect(snapshot()).toEqual(before);
  });

  it('keeps the year and the wording of dates written without one', () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 1), toFake: ['Date'] });
    reopen(workbook([{ ShiftID: 1, ...shift }], [{ Volunteer: 'Ana', Arrives: 'Friday, Aug 28', Leaves: 'Aug 30, 2026 6:00 PM' }]));
    const before = snapshot();
    expect(before.shifts[0].startTime).toEqual(new Date(2026, 7, 28, 9));
    const bytes = write(build());
    vi.setSystemTime(new Date(2033, 0, 1));
    reopen(bytes);
    expect(snapshot()).toEqual(before);
    expect(formOptions(bytes, false).options).toEqual(['Friday, Aug 28, 9:00 AM - 11:00 AM: Kitchen']);
  });

  it('keeps overnight and day-long shifts, blocks, skills, and days without dates', () => {
    reopen(workbook([
      { ShiftID: 'A1', ...shift, StartTime: '9:00 PM', EndTime: '1:00 AM', Block: 'Bar', MaxPerPerson: 1 },
      { ShiftID: 'A2', ...shift, Requires: 'driver, first aid', Block: 'Cleanup', 'Form Label': 'Fri early' },
      { ShiftID: 'A3', ...shift, StartTime: '2026-08-28 9:00', EndTime: '2026-08-30 9:00' }
    ], [{ Volunteer: 'Ana', Skills: 'driver, first aid', A1: 1, A2: 'X' }, { Volunteer: '=Ben', A3: 2 }]));
    let before = snapshot();
    expect(before.settings.blockRules).toEqual({ Bar: { mode: 'limit', max: 1 } });
    reopen();
    expect(snapshot()).toEqual(before);

    reopen(workbook([{ ShiftID: 1, ...shift, Date: 'Friday' }, { ShiftID: 2, ...shift, Date: 'Saturday' }, { ShiftID: 3, ...shift, Date: 'Sunday' }],
      [{ Volunteer: 'Ana', Arrives: 'Saturday', Leaves: 'Saturday' }]));
    before = snapshot();
    expect(before.volunteers[0].arrives).toBeDefined();
    reopen();
    expect(snapshot()).toEqual(before);
  });
});

describe('a saved event changed in Excel', () => {
  const saved = () => {
    reopen(workbook([{ ShiftID: 1, ...shift }, { ShiftID: 2, ...shift, Role: 'Bar' }], [{ Volunteer: 'Ana', 1: 1 }, { Volunteer: 'Ben', 2: 1 }]));
    store().setSolverResult({ status: 'optimal', assignments: [{ volunteerName: 'Ana', shiftId: '1' }, { volunteerName: 'Ben', shiftId: '2' }] });
    return build();
  };
  const setting = (book: XLSX.WorkBook, label: string, value: unknown) => {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[SETTINGS_SHEET], { header: 1 });
    rows.find(r => r[0] === label)![1] = value;
    book.Sheets[SETTINGS_SHEET] = XLSX.utils.aoa_to_sheet(rows);
  };

  it('uses the new setting and marks the old schedule out of date', () => {
    const book = saved();
    const maxShifts = store().settings.maxShifts + 1;
    setting(book, 'Maximum shifts', maxShifts);
    reopen(write(book));
    expect(store()).toMatchObject({ step: 'results', resultStale: true, settings: { maxShifts } });
  });

  it('says so when a setting makes no sense, and uses the suggested one', () => {
    const book = saved();
    const suggested = store().settings.maxShifts;
    setting(book, 'Maximum shifts', 'lots');
    reopen(write(book));
    expect(store().settings.maxShifts).toBe(suggested);
    expect(store().parseWarnings.join()).toMatch(/"lots" is not a usable value for Maximum shifts/);
  });

  it('drops places for people who are gone', () => {
    const book = saved();
    book.Sheets.Prefs = XLSX.utils.json_to_sheet([{ Volunteer: 'Ana', 1: 1 }]);
    reopen(write(book));
    expect(store().getAssignments()).toEqual([{ volunteerName: 'Ana', shiftId: '1' }]);
    expect(store().resultStale).toBe(true);
    expect(store().parseWarnings.join()).toMatch(/1 place in the saved schedule/);
  });

  it('opens at Review when the saved schedule was taken out', () => {
    const book = saved();
    delete book.Sheets[SCHEDULE_SHEET];
    book.SheetNames = book.SheetNames.filter(n => n !== SCHEDULE_SHEET);
    reopen(write(book));
    expect(store()).toMatchObject({ step: 'review', solverResult: null });
  });
});

describe('files that are not an event', () => {
  const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

  it('explains a zip that is broken or has no event in it', () => {
    expect(openFile('a.zip', bytes('nope')).errors).toEqual([expect.stringMatching(/could not be opened/)]);
    expect(openFile('a.zip', zipFiles([{ name: 'x.ics', content: 'x' }]).buffer).errors).toEqual([expect.stringMatching(/no event-file inside/)]);
  });

  it('points from a finished schedule to the event file', () => {
    const book = XLSX.utils.book_new();
    for (const name of ['Schedule', 'By person']) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['a']]), name);
    expect(openFile('schedule.xlsx', write(book)).errors).toEqual([expect.stringMatching(/finished schedule.*starts with event-file/)]);
  });
});
