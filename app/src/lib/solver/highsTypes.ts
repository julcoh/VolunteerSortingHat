// Minimal structural type for the HiGHS WASM solver.
//
// The solver module takes a HiGHS instance as an argument rather than loading
// one itself, so the same code can run in the browser (worker + bundled wasm)
// and in Node (tests, stress-test harness) without branching on environment.

export interface HighsSolution {
  Status: string;
  // Column shape differs by status (an infeasible result carries no Primal),
  // so callers read values through `columnValue` rather than indexing directly.
  Columns: Record<string, unknown>;
}

/** Read the solved value of a column, defaulting to 0 when absent. */
export function columnValue(solution: HighsSolution, name: string): number {
  const column = solution.Columns[name] as { Primal?: number } | undefined;
  return column?.Primal ?? 0;
}

export interface HighsLike {
  solve: (problem: string, options?: Record<string, unknown>) => HighsSolution;
}

/** HiGHS statuses that mean "the model was solved and an answer is available". */
const SOLVED_STATUSES = new Set(['Optimal', 'Time limit reached', 'Iteration limit reached']);

/** HiGHS statuses that mean "no assignment satisfies these constraints". */
const INFEASIBLE_STATUSES = new Set([
  'Infeasible',
  'Primal infeasible or unbounded',
  'Empty'
]);

export type HighsOutcome = 'solved' | 'infeasible' | 'error';

/**
 * Classify a HiGHS status string.
 *
 * Anything that is neither a solved status nor a proven-infeasible status
 * (load/model/presolve/solve errors, 'Unknown', 'Not Set') is a solver
 * failure, NOT a proof that the problem has no solution. Conflating the two
 * makes the app report "no valid schedule exists" when the solver simply
 * fell over.
 */
export function classifyStatus(status: string): HighsOutcome {
  if (SOLVED_STATUSES.has(status)) return 'solved';
  if (INFEASIBLE_STATUSES.has(status)) return 'infeasible';
  return 'error';
}
