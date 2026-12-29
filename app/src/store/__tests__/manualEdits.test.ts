import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from '../appStore';
import { makeShift, makeVolunteer, makeSettings } from '../../lib/solver/testFixtures';
import { computeMetrics } from '../../lib/metrics';
import type { SolverResult } from '../../types';

/**
 * Hand edits are only trustworthy if every downstream view reads them. The
 * figures and every export are built from getAssignments(), so these check that it
 * and everything computed from it follow an edit rather than the solver's original.
 */

const shifts = [
  makeShift('1', '2026-08-01', 8, 12, { capacity: 2, points: 2 }),
  makeShift('2', '2026-08-02', 8, 12, { capacity: 1, points: 3 })
];

const volunteers = [
  makeVolunteer('Ana', { '1': 1 }),
  makeVolunteer('Ben', { '2': 1 }, 1),
  makeVolunteer('Cleo', { '1': 2 })
];

const solved: SolverResult = {
  status: 'optimal',
  assignments: [
    { volunteerName: 'Ana', shiftId: '1' },
    { volunteerName: 'Cleo', shiftId: '1' },
    { volunteerName: 'Ben', shiftId: '2' }
  ],
  message: 'test'
};

/** Who is on a shift in the schedule as it stands now. */
function onShift(id: string): string[] {
  return useAppStore.getState().getAssignments().filter(a => a.shiftId === id).map(a => a.volunteerName);
}

function person(name: string) {
  const { getAssignments, settings } = useAppStore.getState();
  return computeMetrics(shifts, volunteers, settings, getAssignments()).people.find(p => p.name === name)!;
}

beforeEach(() => {
  useAppStore.setState({
    shifts,
    volunteers,
    settings: makeSettings({ minPoints: 2, maxOver: 2, maxShifts: 3 }),
    solverResult: solved,
    manualAssignments: null,
    locked: [],
    step: 'results'
  });
});

describe('manual assignment edits', () => {
  it('starts out reporting no edits and the solver\'s own schedule', () => {
    const store = useAppStore.getState();
    expect(store.hasManualEdits()).toBe(false);
    expect(store.getAssignments()).toHaveLength(3);
  });

  it('moves someone between shifts', () => {
    useAppStore.getState().moveAssignment('Cleo', '1', '2');
    const store = useAppStore.getState();

    expect(store.hasManualEdits()).toBe(true);
    expect(onShift('1')).toEqual(['Ana']);
    expect(onShift('2').sort()).toEqual(['Ben', 'Cleo']);
  });

  it('removes someone from a shift', () => {
    useAppStore.getState().removeAssignment('Ana', '1');
    expect(onShift('1')).toEqual(['Cleo']);
  });

  it('adds someone to a shift, and refuses to add them twice', () => {
    const store = () => useAppStore.getState();
    store().addAssignment('Ben', '1');
    store().addAssignment('Ben', '1');
    expect(onShift('1'))
      .toEqual(['Ana', 'Cleo', 'Ben']);
  });

  it('treats a move onto a shift they already have as a removal', () => {
    const store = () => useAppStore.getState();
    store().addAssignment('Ana', '2');
    store().moveAssignment('Ana', '1', '2');
    expect(onShift('1')).toEqual(['Cleo']);
    expect(onShift('2').filter(v => v === 'Ana')).toHaveLength(1);
  });

  it('carries edits into hours', () => {
    useAppStore.getState().moveAssignment('Cleo', '1', '2');
    expect(person('Cleo').shifts.map(s => s.id)).toEqual(['2']);
    expect(person('Cleo').assignedHours).toBe(3);  // shift 2 is worth 3 hours
    expect(person('Ana').assignedHours).toBe(2);
  });

  it('carries edits into preference results and total hours', () => {
    useAppStore.getState().removeAssignment('Ana', '1');
    expect(person('Ana').shifts).toEqual([]);
    expect(person('Ana').bestRank).toBeNull();     // lost their first choice
    expect(person('Ben').preAssignedHours).toBe(1);
    expect(person('Ben').totalHours).toBe(4);      // 3 assigned + 1 already worked
  });

  it('undoes everything back to the solver\'s schedule', () => {
    const store = () => useAppStore.getState();
    store().moveAssignment('Cleo', '1', '2');
    store().removeAssignment('Ana', '1');
    expect(store().hasManualEdits()).toBe(true);

    store().resetAssignments();
    expect(store().hasManualEdits()).toBe(false);
    expect(onShift('1'))
      .toEqual(['Ana', 'Cleo']);
  });

  it('reports no edits when changes happen to cancel out', () => {
    const store = () => useAppStore.getState();
    store().moveAssignment('Cleo', '1', '2');
    store().moveAssignment('Cleo', '2', '1');
    expect(store().hasManualEdits()).toBe(false);
  });

  it('drops hand edits when a new solve lands', () => {
    const store = () => useAppStore.getState();
    store().moveAssignment('Cleo', '1', '2');
    expect(store().hasManualEdits()).toBe(true);

    store().setSolverResult({ ...solved, message: 'a fresh run' });
    expect(store().hasManualEdits()).toBe(false);
    expect(store().manualAssignments).toBeNull();
  });

  it('swaps two people', () => {
    useAppStore.getState().swapAssignments(
      { volunteerName: 'Ana', shiftId: '1' },
      { volunteerName: 'Ben', shiftId: '2' }
    );
    expect(onShift('1').sort()).toEqual(['Ben', 'Cleo']);
    expect(onShift('2')).toEqual(['Ana']);
  });

  it('forgets a pin when its assignment is removed', () => {
    const store = () => useAppStore.getState();
    store().toggleLock('Ana', '1');
    expect(store().locked).toHaveLength(1);
    store().removeAssignment('Ana', '1');
    expect(store().locked).toEqual([]);
  });
});
