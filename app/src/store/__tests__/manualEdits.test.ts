import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from '../appStore';
import { makeShift, makeVolunteer, makeSettings } from '../../lib/solver/testFixtures';
import type { SolverResult } from '../../types';

/**
 * Hand edits are only trustworthy if every downstream view reads them. The
 * rosters, the audit table and all three exports go through the store getters,
 * so these check the getters follow an edit rather than the solver's original.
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
  phase: 1,
  assignments: [
    { volunteerName: 'Ana', shiftId: '1' },
    { volunteerName: 'Cleo', shiftId: '1' },
    { volunteerName: 'Ben', shiftId: '2' }
  ],
  message: 'test'
};

beforeEach(() => {
  useAppStore.setState({
    shifts,
    volunteers,
    settings: makeSettings({ minPoints: 2, maxOver: 2, maxShifts: 3 }),
    solverResult: solved,
    manualAssignments: null,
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
    const byShift = store.getShiftAssignments();
    expect(byShift.find(s => s.shiftId === '1')!.volunteers).toEqual(['Ana']);
    expect(byShift.find(s => s.shiftId === '2')!.volunteers.sort()).toEqual(['Ben', 'Cleo']);
  });

  it('removes someone from a shift', () => {
    useAppStore.getState().removeAssignment('Ana', '1');
    const byShift = useAppStore.getState().getShiftAssignments();
    expect(byShift.find(s => s.shiftId === '1')!.volunteers).toEqual(['Cleo']);
  });

  it('adds someone to a shift, and refuses to add them twice', () => {
    const store = () => useAppStore.getState();
    store().addAssignment('Ben', '1');
    store().addAssignment('Ben', '1');
    expect(store().getShiftAssignments().find(s => s.shiftId === '1')!.volunteers)
      .toEqual(['Ana', 'Cleo', 'Ben']);
  });

  it('treats a move onto a shift they already have as a removal', () => {
    const store = () => useAppStore.getState();
    store().addAssignment('Ana', '2');
    store().moveAssignment('Ana', '1', '2');
    const byShift = store().getShiftAssignments();
    expect(byShift.find(s => s.shiftId === '1')!.volunteers).toEqual(['Cleo']);
    expect(byShift.find(s => s.shiftId === '2')!.volunteers.filter(v => v === 'Ana')).toHaveLength(1);
  });

  it('carries edits into the volunteer rosters, hours and all', () => {
    useAppStore.getState().moveAssignment('Cleo', '1', '2');
    const rosters = useAppStore.getState().getVolunteerRosters();

    const cleo = rosters.find(r => r.name === 'Cleo')!;
    expect(cleo.shifts).toEqual(['2']);
    expect(cleo.totalPoints).toBe(3);        // shift 2 is worth 3 hours
    expect(cleo.totalCommitment).toBe(3);

    const ana = rosters.find(r => r.name === 'Ana')!;
    expect(ana.totalPoints).toBe(2);
  });

  it('carries edits into the audit data, including rank hits', () => {
    useAppStore.getState().removeAssignment('Ana', '1');
    const audit = useAppStore.getState().getAuditData();

    const ana = audit.find(x => x.volunteer === 'Ana')!;
    expect(ana.numShifts).toBe(0);
    expect(ana.totalPoints).toBe(0);
    expect(ana.rankHits[1] ?? 0).toBe(0);   // lost her #1

    const ben = audit.find(x => x.volunteer === 'Ben')!;
    expect(ben.preAssignedPoints).toBe(1);
    expect(ben.totalCommitment).toBe(4);     // 3 assigned + 1 pre-assigned
  });

  it('undoes everything back to the solver\'s schedule', () => {
    const store = () => useAppStore.getState();
    store().moveAssignment('Cleo', '1', '2');
    store().removeAssignment('Ana', '1');
    expect(store().hasManualEdits()).toBe(true);

    store().resetAssignments();
    expect(store().hasManualEdits()).toBe(false);
    expect(store().getShiftAssignments().find(s => s.shiftId === '1')!.volunteers)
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
});
