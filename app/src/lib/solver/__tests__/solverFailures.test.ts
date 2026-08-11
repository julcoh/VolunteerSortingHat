import { describe, it, expect } from 'vitest';
import { solveShiftAssignment } from '../shiftSolver';
import { classifyStatus, type HighsLike } from '../highsTypes';
import { makeShift, makeVolunteer, makeSettings } from '../testFixtures';

/**
 * A broken solver must never be mistaken for an impossible schedule.
 *
 * The old code caught WASM crashes and returned status 'infeasible', so a
 * solver failure mid-binary-search silently produced a worse schedule (or a
 * "no solution exists" message) with nothing to indicate anything went wrong.
 */

const shifts = [
  makeShift('1', '2026-08-01', 8, 12),
  makeShift('2', '2026-08-01', 12, 16)
];

const volunteers = [
  makeVolunteer('Ana', { '1': 1, '2': 2 }),
  makeVolunteer('Ben', { '2': 1, '1': 2 })
];

const settings = makeSettings({ minPoints: 1, maxOver: 1, maxShifts: 2, guaranteeLevel: 2 });

function fakeHighs(behaviour: () => { Status: string; Columns: Record<string, unknown> }): HighsLike {
  return { solve: () => behaviour() };
}

describe('classifyStatus', () => {
  it('treats solved statuses as answers', () => {
    expect(classifyStatus('Optimal')).toBe('solved');
    expect(classifyStatus('Time limit reached')).toBe('solved');
  });

  it('treats proven infeasibility as infeasible', () => {
    expect(classifyStatus('Infeasible')).toBe('infeasible');
    expect(classifyStatus('Primal infeasible or unbounded')).toBe('infeasible');
  });

  it('treats solver failures as errors', () => {
    expect(classifyStatus('Model error')).toBe('error');
    expect(classifyStatus('Solve error')).toBe('error');
    expect(classifyStatus('Unknown')).toBe('error');
  });
});

describe('solveShiftAssignment - solver failures', () => {
  it('reports an error when the solver throws', async () => {
    const highs = fakeHighs(() => {
      throw new Error('table index is out of bounds');
    });

    const result = await solveShiftAssignment({ shifts, volunteers, settings, highs });

    expect(result.status).toBe('error');
    expect(result.message).toMatch(/optimizer/i);
    expect(result.message).toMatch(/try running it again/i);
  });

  it('reports an error when the solver returns a failure status', async () => {
    const highs = fakeHighs(() => ({ Status: 'Model error', Columns: {} }));

    const result = await solveShiftAssignment({ shifts, volunteers, settings, highs });

    expect(result.status).toBe('error');
  });

  it('does not claim a schedule is impossible when it merely ran out of time', async () => {
    // Running out of time proves nothing about whether a schedule exists, so
    // this must not be reported as either a solver fault or a proven dead end.
    const highs = fakeHighs(() => ({ Status: 'Time limit reached', Columns: {} }));

    const result = await solveShiftAssignment({ shifts, volunteers, settings, highs });

    expect(result.status).not.toBe('error');
    expect(result.timeLimited).toBe(true);
    expect(result.message).toMatch(/ran out of time/i);
    expect(result.message).toMatch(/does not necessarily mean no schedule exists/i);
    expect(result.infeasibilityDiagnosis).toBeUndefined();
  });

  it('still reports infeasible when the solver proves infeasibility', async () => {
    const highs = fakeHighs(() => ({ Status: 'Infeasible', Columns: {} }));

    const result = await solveShiftAssignment({ shifts, volunteers, settings, highs });

    expect(result.status).toBe('infeasible');
  });
});
