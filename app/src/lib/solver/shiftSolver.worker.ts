/// <reference lib="webworker" />
import { solveShiftAssignment, type ProgressInfo } from './shiftSolver';
import { loadHighs } from './loadHighs.browser';
import type { Shift, Volunteer, Settings, SolverResult } from '../../types';

export interface SolveRequest {
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
}

export type SolveResponse =
  | { type: 'progress'; payload: ProgressInfo }
  | { type: 'result'; payload: SolverResult }
  | { type: 'failure'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function post(message: SolveResponse) {
  ctx.postMessage(message);
}

ctx.onmessage = async (event: MessageEvent<SolveRequest>) => {
  const { shifts, volunteers, settings } = event.data;

  try {
    post({
      type: 'progress',
      payload: { message: 'Loading solver...', phase: 1, phaseLabel: 'Starting Up', progress: 2 }
    });

    const highs = await loadHighs();

    const result = await solveShiftAssignment({
      shifts,
      volunteers,
      settings,
      highs,
      onProgress: (msg) => {
        post({
          type: 'progress',
          payload: typeof msg === 'string' ? { message: msg } : msg
        });
      }
    });

    post({ type: 'result', payload: result });
  } catch (error) {
    post({
      type: 'failure',
      message: error instanceof Error ? error.message : String(error)
    });
  }
};
