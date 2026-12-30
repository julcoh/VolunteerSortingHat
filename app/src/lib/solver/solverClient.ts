import type { Assignment, Shift, Volunteer, Settings, SolverResult } from '../../types';
import type { ProgressInfo } from './shiftSolver';
import type { SolveRequest, SolveResponse } from './shiftSolver.worker';

export interface RunSolverInput {
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  locked?: Assignment[];
  onProgress?: (info: ProgressInfo) => void;
  /** Call to stop the solve early; the promise rejects with SolveCancelled. */
  onCancelHandle?: (cancel: () => void) => void;
}

/** Thrown when the user stops a solve themselves - not a failure. */
export class SolveCancelled extends Error {
  constructor() {
    super('Optimization stopped.');
    this.name = 'SolveCancelled';
  }
}

/**
 * Run the optimizer in a Web Worker.
 *
 * HiGHS solves synchronously and can occupy the CPU for many seconds. On the
 * main thread that freezes the whole page - the progress bar cannot repaint
 * and the tab stops responding. In a worker the UI stays live and progress
 * messages arrive as they happen.
 *
 * A fresh worker is created per solve and terminated afterwards, so every run
 * starts with a clean WASM heap.
 */
export function runSolver(input: RunSolverInput): Promise<SolverResult> {
  const { shifts, volunteers, settings, locked = [], onProgress, onCancelHandle } = input;

  return new Promise<SolverResult>((resolve, reject) => {
    let worker: Worker;

    try {
      worker = new Worker(new URL('./shiftSolver.worker.ts', import.meta.url), {
        type: 'module'
      });
    } catch {
      reject(new Error('This browser could not start the optimizer. Please try a recent version of Chrome, Firefox, Edge or Safari.'));
      return;
    }

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      fn();
    };

    // Terminating the worker kills the synchronous HiGHS call outright, which
    // is the only way to interrupt it - there is no cooperative cancellation
    // point inside a running solve.
    onCancelHandle?.(() => finish(() => reject(new SolveCancelled())));

    worker.onmessage = (event: MessageEvent<SolveResponse>) => {
      const message = event.data;
      switch (message.type) {
        case 'progress':
          onProgress?.(message.payload);
          break;
        case 'result':
          finish(() => resolve(message.payload));
          break;
        case 'failure':
          finish(() => reject(new Error(message.message)));
          break;
      }
    };

    worker.onerror = (event) => {
      finish(() => reject(new Error(event.message || 'The optimizer stopped unexpectedly.')));
    };

    const request: SolveRequest = { shifts, volunteers, settings, locked };
    worker.postMessage(request);
  });
}
