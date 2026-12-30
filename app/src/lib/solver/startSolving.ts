import { useAppStore } from '../../store/appStore';
import { runSolver, SolveCancelled } from './solverClient';

let cancel: (() => void) | null = null;

/** Make a schedule from whatever is on the Review page, pins included. */
export async function startSolving(): Promise<void> {
  const { shifts, volunteers, settings, locked, startSolve, setProgress, setSolverResult, abandonSolve } = useAppStore.getState();
  startSolve();
  try {
    setSolverResult(await runSolver({
      shifts, volunteers, settings, locked,
      onProgress: setProgress,
      onCancelHandle: handle => { cancel = handle; }
    }));
  } catch (error) {
    if (error instanceof SolveCancelled) abandonSolve();
    else {
      setSolverResult({
        status: 'error',
        assignments: [],
        message: error instanceof Error ? error.message : 'The optimizer stopped unexpectedly.'
      });
    }
  } finally {
    cancel = null;
  }
}

export function stopSolving(): void {
  cancel?.();
}
