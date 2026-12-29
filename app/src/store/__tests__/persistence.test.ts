import { describe, it, expect, beforeEach } from 'vitest';
import { replacer, reviver } from '../persistence';
import { useAppStore } from '../appStore';
import { defaultSettings } from '../../lib/defaultSettings';
import { makeShift, makeVolunteer } from '../../lib/solver/testFixtures';

describe('saved work', () => {
  it('survives the trip through JSON with maps, sets and dates intact', () => {
    const before = {
      shifts: [makeShift('1', '2026-08-01', 22, 23)],
      volunteers: [{ ...makeVolunteer('Ana', { '1': 1 }), unavailable: new Set(['2']), arrives: new Date(2026, 7, 1) }]
    };
    expect(JSON.parse(JSON.stringify(before, replacer), reviver)).toEqual(before);
  });
});

describe('settings that follow the data', () => {
  const store = () => useAppStore.getState();
  beforeEach(() => store().setData({
    shifts: ['1', '2', '3', '4'].map((id, i) => makeShift(id, `2026-08-0${i + 1}`, 8, 10, { points: 2 })),
    volunteers: [makeVolunteer('Ana', { '1': 1 }), makeVolunteer('Ben', { '2': 1 })],
    settings: defaultSettings(), errors: [], warnings: []
  }));

  it('re-works recommendations when a shift changes, keeping what was set by hand', () => {
    store().updateSettings({ maxShifts: 9 });
    const before = store().settings.minPoints;
    store().updateShift('1', { capacity: 5 });
    expect(store().settings.minPoints).toBeGreaterThan(before);
    expect(store().settings.maxShifts).toBe(9);
  });

  it('flags a schedule as out of date once its inputs change', () => {
    store().setSolverResult({ status: 'optimal', assignments: [{ volunteerName: 'Ana', shiftId: '1' }] });
    expect(store()).toMatchObject({ step: 'results', resultStale: false });
    store().updateShift('1', { points: 1 });
    expect(store().resultStale).toBe(true);
  });

  it('goes back to Review with the old schedule when a run is stopped', () => {
    store().setSolverResult({ status: 'optimal', assignments: [{ volunteerName: 'Ana', shiftId: '1' }] });
    store().startSolve();
    store().abandonSolve();
    expect(store().step).toBe('review');
    expect(store().getAssignments()).toHaveLength(1);
  });
});
