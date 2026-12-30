import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../../store/appStore';
import { fileStamp, newRunId } from '../runId';

describe('the ID of a run', () => {
  const store = () => useAppStore.getState();
  const id = () => store().solverResult?.runId;
  const sort = () => store().setSolverResult({ status: 'optimal', assignments: [{ volunteerName: 'Ana', shiftId: '1' }] });
  beforeEach(() => store().clearData());

  it('is four characters that cannot be misread', () => {
    for (let i = 0; i < 500; i++) expect(newRunId()).toMatch(/^[2-9B-DF-HJKMNP-TV-Z]{4}$/);
  });

  it('is new for each sort, even with the same answer, and survives hand changes', () => {
    sort();
    const first = id();
    store().removeAssignment('Ana', '1');
    expect(id()).toBe(first);
    sort();
    expect(id()).not.toBe(first);
  });

  it('ends a file name with the date and the ID', () => {
    expect(fileStamp('K7QM', new Date(2027, 0, 5))).toBe('27-01-05_K7QM');
    expect(fileStamp(undefined, new Date(2026, 11, 30))).toBe('26-12-30');
  });
});
