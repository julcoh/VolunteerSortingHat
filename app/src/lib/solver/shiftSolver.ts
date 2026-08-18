import type { Shift, Volunteer, Settings, SolverResult, Assignment } from '../../types';
import { classifyStatus, columnValue, type HighsLike } from './highsTypes';
import {
  activeBlockLimits,
  bindingFullCampBlocks,
  hasSubmittedPreferences,
  undersizedFullCampBlocks
} from '../dataModel';

/**
 * Total wall-clock budget for a solve, in seconds.
 *
 * This is a backstop, not a target: it exists so a pathological camp cannot
 * run forever. A typical camp (around 50 people at ~7 hours each) finishes in
 * well under a minute; the largest and most contested schedules tested - 80
 * people at 9 hours with everyone chasing the same shifts - take a bit over
 * one minute.
 *
 * Every call into HiGHS is capped at whatever is left of this, and the search
 * stops refining once it is spent. Anything already found is kept; the budget
 * only ever cuts short the search for something better.
 */
const TOTAL_TIME_BUDGET = 300;

// Per-attempt ceilings, further limited by whatever remains of the budget.
const PHASE1_TIME_LIMIT = 30;
const PHASE2_TIME_LIMIT = 60;

// How close to optimal each phase has to get before it stops searching.
// Both objectives only rank schedules that already satisfy the fairness and
// coverage constraints, so the last fraction of a percent is not worth the
// time - and phase 2 carries the fairness floor, which makes it much the
// harder model of the two.
const PHASE1_GAP = 0.01;
const PHASE2_GAP = 0.05;

// Random number generator with seed
class SeededRandom {
  private seed: number;

  constructor(seed: number) {
    this.seed = seed;
  }

  next(): number {
    this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  }

  randInt(min: number, max: number): number {
    return Math.floor(this.next() * (max - min + 1)) + min;
  }
}

// Check if two shifts overlap in time
export function shiftsOverlap(s1: Shift, s2: Shift): boolean {
  // Must be same day (compare date strings)
  if (s1.date !== s2.date) return false;
  // Overlap if s1 starts before s2 ends AND s2 starts before s1 ends
  return s1.startTime < s2.endTime && s2.startTime < s1.endTime;
}

// Check if two shifts are sequential (s2 starts within gapHours after s1 ends)
export function shiftsSequential(s1: Shift, s2: Shift, gapHours: number): boolean {
  if (s1.date !== s2.date) return false;
  const gapMs = gapHours * 60 * 60 * 1000;
  const gap = s2.startTime.getTime() - s1.endTime.getTime();
  return gap >= 0 && gap <= gapMs;
}

/**
 * Satisfaction score for one assigned shift.
 *
 * Ranks 1-5 score 5 down to 1, as before. Ranks beyond 5 score a small but
 * strictly positive amount rather than zero: a shift someone ranked 7th is
 * genuinely better for them than one they never asked for, and scoring both as
 * zero made the fairness floor collapse. Because the floor is the minimum
 * across everyone, a single volunteer whose only reachable options sat at rank
 * 6+ dragged the achievable minimum to 0 for the entire camp, at which point
 * the egalitarian phase degenerated into plain total-satisfaction optimisation.
 *
 * It also makes deep guarantee levels coherent: the app can auto-detect a
 * "top 7" guarantee, which was previously a promise to hand someone a shift
 * the model scored as worthless.
 */
export function getSatisfactionWeight(rank: number): number {
  if (rank >= 1 && rank <= 5) return 6 - rank;
  if (rank > 5 && Number.isFinite(rank)) return 1 / (rank - 4);  // 6th -> 0.5, 7th -> 0.33, ...
  return 0;  // never ranked
}

/**
 * Peak number of volunteers needed at one moment, on the busiest single day.
 *
 * Grouped by the shift's `date` string rather than sweeping every timestamp
 * into one timeline. When a sheet stores times as Excel serial fractions, each
 * `startTime` resolves against the 1899 epoch regardless of its real date - so
 * a single sweep stacks the whole event onto one day and reports a peak
 * several times the true one. That figure is quoted back to users in the
 * infeasibility diagnosis, exactly when they most need it to be right.
 */
export function maxConcurrentCapacity(shifts: Shift[]): number {
  const byDate = new Map<string, Shift[]>();
  for (const shift of shifts) {
    byDate.set(shift.date, [...(byDate.get(shift.date) ?? []), shift]);
  }

  let max = 0;
  for (const daysShifts of byDate.values()) {
    const events: { time: number; delta: number }[] = [];
    for (const shift of daysShifts) {
      events.push({ time: shift.startTime.getTime(), delta: shift.capacity });
      events.push({ time: shift.endTime.getTime(), delta: -shift.capacity });
    }
    // Ends before starts at equal timestamps: a shift finishing as another
    // begins does not need two people at once.
    events.sort((a, b) => a.time - b.time || a.delta - b.delta);

    let current = 0;
    for (const event of events) {
      current += event.delta;
      max = Math.max(max, current);
    }
  }

  return max;
}

export interface ProgressInfo {
  message: string;
  phase?: 1 | 2;
  phaseLabel?: string;
  progress?: number; // 0-100 percentage
}

export interface SolverInput {
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  /**
   * A loaded HiGHS instance. Injected rather than loaded here so the browser
   * (bundled wasm, inside a worker) and Node (tests, stress-test) can each
   * supply their own without this module knowing which it is running in.
   */
  highs: HighsLike;
  onProgress?: (message: string | ProgressInfo) => void;
}

/**
 * Result of a single call into HiGHS. Four distinct things can happen and
 * conflating any two of them produces a wrong answer:
 *
 * - 'solved'     a schedule came back.
 * - 'infeasible' HiGHS proved no schedule satisfies these constraints. A real
 *                fact about the data.
 * - 'timeout'    nothing was found in the time available. Says nothing about
 *                whether a schedule exists - a search step treats this as "too
 *                ambitious, try something easier", never as proof.
 * - 'error'      the solver itself failed (WASM crash, malformed model). Stops
 *                the run and tells the user, because the results cannot be
 *                trusted.
 */
type SolveOutcome =
  | { kind: 'solved'; status: 'optimal' | 'feasible'; assignments: Assignment[] }
  | { kind: 'infeasible' }
  | { kind: 'timeout' }
  | { kind: 'error'; message: string };

export async function solveShiftAssignment(input: SolverInput): Promise<SolverResult> {
  const { shifts, volunteers, settings, highs, onProgress } = input;
  const rawLog = onProgress || (() => {});

  // Helper to send progress with phase info
  const log = (msg: string, phase?: 1 | 2, phaseLabel?: string, progress?: number) => {
    rawLog({
      message: msg,
      phase,
      phaseLabel,
      progress
    });
  };

  const deadline = Date.now() + TOTAL_TIME_BUDGET * 1000;
  /** Seconds left in the overall budget, floored just above zero. */
  const timeLeft = () => Math.max(0.5, (deadline - Date.now()) / 1000);
  const outOfTime = () => Date.now() >= deadline;
  let hitTimeBudget = false;

  const rand = new SeededRandom(settings.seed);
  const shiftIds = shifts.map(s => s.id);
  const volunteerNames = volunteers.map(v => v.name);

  /**
   * Full-camp blocks: groups of shifts everyone must take at least one of.
   *
   * "At least one" rather than "exactly one" on purpose. Every slot has to be
   * staffed, so if a block holds more slots than the camp holds people, an
   * exactly-one rule would make the whole schedule arithmetically impossible;
   * at-least-one still guarantees nobody sits the block out, and lets the
   * spare slots go to whoever they suit best.
   *
   * Only blocks with room for the whole camp bind. One holding fewer slots
   * than there are people cannot give everyone a shift however it is solved,
   * so it obliges nobody and its shifts fill by preference like any other.
   */
  const fullCampBlocks = bindingFullCampBlocks(shifts, volunteers.length, settings.blockRules)
    .map(b => b.shifts);
  const looseBlocks = undersizedFullCampBlocks(shifts, volunteers.length, settings.blockRules);

  /**
   * People who never submitted preferences. They are excluded from every
   * measure of preference quality - a satisfaction score they could not
   * possibly influence would otherwise pin the camp-wide fairness floor at
   * zero. Every other rule (workload, overlaps, blocks) still applies, and the
   * objective is flat across their options, so the solver is free to use them
   * wherever they help most.
   */
  const noPreferences = new Set(
    volunteers.filter(v => !hasSubmittedPreferences(v)).map(v => v.name)
  );

  /**
   * Caps on how many shifts one person may take from a group - "at most one
   * dinner shift each". The exact mirror of a full-camp block, which is a
   * floor on the same count.
   */
  const blockLimits = activeBlockLimits(shifts, settings.blockRules);

  // Build lookup maps
  const shiftById = new Map(shifts.map(s => [s.id, s]));
  const volByName = new Map(volunteers.map(v => [v.name, v]));

  // Compute volunteer min/max points
  // Effective minPoints = global minPoints - preAssignedPoints (but not below 0)
  const volMinPoints = new Map<string, number>();
  const volMaxPoints = new Map<string, number>();
  for (const v of volunteers) {
    const effectiveMin = Math.max(0, settings.minPoints - v.preAssignedPoints);
    volMinPoints.set(v.name, effectiveMin);
    volMaxPoints.set(v.name, effectiveMin + settings.maxOver);
  }

  // Find overlapping and sequential shift pairs
  const overlappingPairs: [string, string][] = [];
  const sequentialPairs: [string, string][] = [];

  for (let i = 0; i < shifts.length; i++) {
    for (let j = i + 1; j < shifts.length; j++) {
      if (shiftsOverlap(shifts[i], shifts[j])) {
        overlappingPairs.push([shifts[i].id, shifts[j].id]);
      }
    }
    for (let j = 0; j < shifts.length; j++) {
      if (i !== j && shiftsSequential(shifts[i], shifts[j], settings.backToBackGap)) {
        sequentialPairs.push([shifts[i].id, shifts[j].id]);
      }
    }
  }

  log(`Found ${overlappingPairs.length} overlapping shift pairs`, 1, 'Analyzing Data', 5);
  log(`Found ${sequentialPairs.length} sequential shift pairs`, 1, 'Analyzing Data', 10);
  log(`Guarantee level: ${settings.guaranteeLevel > 0 ? `Top ${settings.guaranteeLevel}` : 'None (at least 1 shift)'}`, 1, 'Analyzing Data', 15);
  if (fullCampBlocks.length > 0) {
    log(
      `${fullCampBlocks.length} full-camp block(s): everyone takes a shift from each`,
      1, 'Analyzing Data', 16
    );
  }
  if (looseBlocks.length > 0) {
    log(
      `${looseBlocks.length} block(s) hold fewer slots than volunteers - filling those by preference`,
      1, 'Analyzing Data', 16
    );
  }
  if (noPreferences.size > 0) {
    log(
      `${noPreferences.size} volunteer(s) submitted no preferences - placing them wherever they fit best`,
      1, 'Analyzing Data', 17
    );
  }
  for (const { block, limit } of blockLimits) {
    log(
      `Limit: at most ${limit} "${block.name}" shift(s) per person`,
      1, 'Analyzing Data', 18
    );
  }

  // Get preference rank (infinity if not ranked)
  function getRank(volName: string, shiftId: string): number {
    const vol = volByName.get(volName);
    if (!vol) return Infinity;
    return vol.preferences.get(shiftId) ?? Infinity;
  }

  type Constraint = { row: number[]; val: number[]; lower: number; upper: number };

  /**
   * One row per full-camp block: this volunteer takes at least one of its
   * shifts. Shared by both phases so the rule cannot drift between them.
   */
  function addFullCampBlockConstraints(
    vName: string,
    varIndex: Map<string, number>,
    constraints: Constraint[]
  ): void {
    for (const blockShifts of fullCampBlocks) {
      const row = blockShifts.map(shift => varIndex.get(`${vName}|${shift.id}`)!);
      if (row.length === 0) continue;
      constraints.push({ row, val: row.map(() => 1), lower: 1, upper: Infinity });
    }
  }

  /**
   * One row per capped group: this volunteer takes no more than the limit.
   * Also shared by both phases, for the same reason.
   */
  function addBlockLimitConstraints(
    vName: string,
    varIndex: Map<string, number>,
    constraints: Constraint[]
  ): void {
    for (const { block, limit } of blockLimits) {
      const row = block.shifts.map(shift => varIndex.get(`${vName}|${shift.id}`)!);
      if (row.length === 0) continue;
      constraints.push({ row, val: row.map(() => 1), lower: -Infinity, upper: limit });
    }
  }

  /**
   * Hand a model to HiGHS and classify what came back.
   *
   * Every exception and every non-solved status is reported as an outcome
   * rather than thrown, so callers can decide whether a failure means "search
   * lower" (infeasible) or "stop and tell the user" (error).
   */
  function runSolve(
    problem: string,
    varIndex: Map<string, number>,
    timeLimit: number,
    relativeGap: number
  ): SolveOutcome {
    let result;
    try {
      result = highs.solve(problem, {
        output_flag: false,
        time_limit: Math.min(timeLimit, timeLeft()),
        random_seed: settings.seed % 2147483647,
        // Fairness lives in the constraints, not the objective - the objective
        // is only breaking ties between equally fair schedules. Chasing the
        // last 0.01% of it (the HiGHS default) costs far more time than the
        // difference is worth on a large camp.
        mip_rel_gap: relativeGap
      });
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      return {
        kind: 'error',
        message: `The optimizer stopped unexpectedly (${errorMsg}).`
      };
    }

    const outcome = classifyStatus(result.Status);

    if (outcome === 'infeasible') {
      return { kind: 'infeasible' };
    }

    if (outcome === 'error') {
      return {
        kind: 'error',
        message: `The optimizer could not complete this calculation (solver reported: ${result.Status}).`
      };
    }

    const assignments: Assignment[] = [];
    for (const vName of volunteerNames) {
      for (const sId of shiftIds) {
        const idx = varIndex.get(`${vName}|${sId}`)!;
        if (columnValue(result, `x${idx}`) > 0.5) {
          assignments.push({ volunteerName: vName, shiftId: sId });
        }
      }
    }

    // A limit status with no incumbent means the search ran out of time before
    // finding anything - not that nothing exists, and not that the solver
    // broke. Callers decide what to do with that.
    if (assignments.length === 0 && result.Status !== 'Optimal') {
      hitTimeBudget = true;
      return { kind: 'timeout' };
    }

    return {
      kind: 'solved',
      status: result.Status === 'Optimal' ? 'optimal' : 'feasible',
      assignments
    };
  }

  // ========== MAIN OPTIMIZATION ==========
  log('Running egalitarian optimization with guarantee constraints...', 1, 'Optimizing', 20);

  const result = await runEgalitarianSolver();

  if (result.status === 'error') {
    return result;
  }

  if (result.status === 'optimal' || result.status === 'feasible') {
    // Check if all shifts are fully staffed
    const assignmentCounts = new Map<string, number>();
    for (const a of result.assignments) {
      assignmentCounts.set(a.shiftId, (assignmentCounts.get(a.shiftId) ?? 0) + 1);
    }

    let allFilled = true;
    for (const shift of shifts) {
      const assigned = assignmentCounts.get(shift.id) ?? 0;
      if (assigned < shift.capacity) {
        allFilled = false;
        log(`Shift ${shift.id} underfilled: ${assigned}/${shift.capacity}`, 1, 'Validating', 90);
      }
    }

    if (allFilled) {
      log('All shifts fully staffed!', 1, 'Complete', 100);
      return result;
    } else {
      log('Some shifts underfilled, running hard-fill phase...', 2, 'Hard-Fill Phase', 0);
      return await runHardFillPhase(result.assignments, result.minAverageSatisfaction ?? 0);
    }
  } else {
    log('Egalitarian optimization failed, trying hard-fill approach...', 2, 'Hard-Fill Phase', 0);
    return await runHardFillPhase([], 0);
  }

  // ========== Egalitarian Solver with Average Satisfaction ==========
  // Uses binary search to find the maximum achievable minimum AVERAGE satisfaction per shift
  // This ensures proportional fairness: volunteers with fewer shifts get similar quality
  async function runEgalitarianSolver(): Promise<SolverResult> {
    log('Using average satisfaction optimization for proportional fairness...', 1, 'Optimizing', 30);

    // Binary search for maximum achievable minimum average satisfaction
    // Range: 0 to 5 (max possible avg if all rank 1)
    let low = 0;
    let high = 5;
    let bestResult: SolverResult | null = null;
    let bestAvg = 0;
    const tolerance = 0.1;
    let iteration = 0;
    const maxIterations = Math.ceil(Math.log2(5 / tolerance)); // ~6 iterations

    while (high - low > tolerance) {
      iteration++;
      const targetAvg = (low + high) / 2;
      // Progress from 30% to 80% during binary search
      const progress = 30 + Math.round((iteration / maxIterations) * 50);
      log(`Trying target average satisfaction: ${targetAvg.toFixed(2)}`, 1, 'Binary Search', progress);

      const outcome = tryWithTargetAverage(targetAvg);

      if (outcome.kind === 'error') {
        // The solver broke. Continuing the binary search would silently treat
        // this as "infeasible" and return a worse schedule than is achievable.
        log('The optimizer hit a problem during the fairness search.', 1, 'Failed', progress);
        return {
          status: 'error',
          phase: 1,
          assignments: [],
          message: `${outcome.message} This is a problem with the optimizer, not necessarily with your data - please try running it again.`
        };
      }

      if (outcome.kind === 'solved') {
        // Feasible at this target, try higher
        bestResult = {
          status: outcome.status,
          phase: 1,
          assignments: outcome.assignments,
          message: `Found solution with target avg ${targetAvg.toFixed(2)}`
        };
        bestAvg = targetAvg;
        low = targetAvg;
      } else {
        // Infeasible, or not reachable in the time available - either way the
        // next thing to try is a less ambitious target.
        high = targetAvg;
      }

      if (outOfTime()) {
        log('Time budget reached; using the best schedule found so far.', 1, 'Optimizing', 85);
        break;
      }
    }

    if (bestResult) {
      log(`Achieved minimum average satisfaction: ${bestAvg.toFixed(2)} per shift`, 1, 'Optimizing', 85);
      bestResult.message = `Optimization succeeded. Min avg satisfaction: ${bestAvg.toFixed(2)}/shift`;
      bestResult.minAverageSatisfaction = bestAvg;
      // If the search was cut short, the fairness level reported is the best
      // one found rather than the best one available - say so.
      if (hitTimeBudget) bestResult.timeLimited = true;
      return bestResult;
    }

    // No feasible solution found even at avg=0, return error
    return {
      status: 'infeasible',
      phase: 1,
      assignments: [],
      message: 'Unable to find any feasible solution with the given constraints.'
    };
  }

  // Try to solve with a target minimum average satisfaction
  function tryWithTargetAverage(targetAvg: number): SolveOutcome {
    const SCALE = 10;
    // Use the actual guarantee level - 0 means "no guarantee" (just require at least 1 shift)
    const guaranteeLevel = settings.guaranteeLevel;

    // Build variable indices: x[v,s] = 1 if volunteer v assigned to shift s
    const varIndex = new Map<string, number>();
    let varCount = 0;
    for (const vName of volunteerNames) {
      for (const sId of shiftIds) {
        varIndex.set(`${vName}|${sId}`, varCount++);
      }
    }

    // Sequential penalty variables (for soft constraints when not forbidden)
    const seqVarIndex = new Map<string, number>();
    if (!settings.forbidBackToBack) {
      for (const vName of volunteerNames) {
        for (const [s1, s2] of sequentialPairs) {
          seqVarIndex.set(`seq|${vName}|${s1}|${s2}`, varCount++);
        }
      }
    }

    const numVars = varCount;

    // Build LP - objective is to maximize total satisfaction (as tiebreaker)
    const colCost: number[] = new Array(numVars).fill(0);

    // Maximize total satisfaction
    for (const vName of volunteerNames) {
      for (const sId of shiftIds) {
        const idx = varIndex.get(`${vName}|${sId}`)!;
        const weight = getSatisfactionWeight(getRank(vName, sId));
        colCost[idx] = -weight;  // Negative because HiGHS minimizes
      }
    }

    // Penalty for sequential shifts (if not forbidden)
    const penaltyWeight = 100000;
    if (!settings.forbidBackToBack) {
      for (const vName of volunteerNames) {
        for (const [s1, s2] of sequentialPairs) {
          const idx = seqVarIndex.get(`seq|${vName}|${s1}|${s2}`)!;
          colCost[idx] = penaltyWeight;
        }
      }
    }

    // Build constraints
    const constraints: Constraint[] = [];

    // 1. Shift capacity constraints (soft - <= capacity)
    for (const shift of shifts) {
      const row: number[] = [];
      const val: number[] = [];
      for (const vName of volunteerNames) {
        const idx = varIndex.get(`${vName}|${shift.id}`)!;
        row.push(idx);
        val.push(1);
      }
      constraints.push({ row, val, lower: 0, upper: shift.capacity });
    }

    // 2. Volunteer constraints
    for (const vName of volunteerNames) {
      const minPtsScaled = Math.floor(volMinPoints.get(vName)! * SCALE);
      const maxPtsScaled = Math.ceil(volMaxPoints.get(vName)! * SCALE);

      // 2a. Min points constraint
      const minRow: number[] = [];
      const minVal: number[] = [];
      for (const sId of shiftIds) {
        const idx = varIndex.get(`${vName}|${sId}`)!;
        const pts = Math.round(shiftById.get(sId)!.points * SCALE);
        minRow.push(idx);
        minVal.push(pts);
      }
      constraints.push({ row: minRow, val: minVal, lower: minPtsScaled, upper: Infinity });

      // 2b. Max points constraint
      constraints.push({ row: [...minRow], val: [...minVal], lower: -Infinity, upper: maxPtsScaled });

      // 2c. Max shifts constraint
      const maxShiftRow: number[] = [];
      const maxShiftVal: number[] = [];
      for (const sId of shiftIds) {
        maxShiftRow.push(varIndex.get(`${vName}|${sId}`)!);
        maxShiftVal.push(1);
      }
      constraints.push({ row: maxShiftRow, val: maxShiftVal, lower: 0, upper: settings.maxShifts });

      // 2d. GUARANTEE: At least one from top-N preferences
      if (guaranteeLevel > 0) {
        const eligibleRow: number[] = [];
        const eligibleVal: number[] = [];
        for (const sId of shiftIds) {
          if (getRank(vName, sId) <= guaranteeLevel) {
            eligibleRow.push(varIndex.get(`${vName}|${sId}`)!);
            eligibleVal.push(1);
          }
        }
        if (eligibleRow.length > 0) {
          // Must get at least 1 shift from top-N preferences
          constraints.push({ row: eligibleRow, val: eligibleVal, lower: 1, upper: Infinity });
        } else {
          // Volunteer has no top-N preferences - still require at least 1 shift
          constraints.push({ row: [...maxShiftRow], val: [...maxShiftVal], lower: 1, upper: Infinity });
        }
      } else {
        // No guarantee level - just ensure at least one shift
        constraints.push({ row: [...maxShiftRow], val: [...maxShiftVal], lower: 1, upper: Infinity });
      }

      // 2e. No overlapping shifts
      for (const [s1, s2] of overlappingPairs) {
        const idx1 = varIndex.get(`${vName}|${s1}`)!;
        const idx2 = varIndex.get(`${vName}|${s2}`)!;
        constraints.push({ row: [idx1, idx2], val: [1, 1], lower: 0, upper: 1 });
      }

      // 2f. Sequential shift constraints
      if (settings.forbidBackToBack) {
        for (const [s1, s2] of sequentialPairs) {
          const idx1 = varIndex.get(`${vName}|${s1}`)!;
          const idx2 = varIndex.get(`${vName}|${s2}`)!;
          constraints.push({ row: [idx1, idx2], val: [1, 1], lower: 0, upper: 1 });
        }
      }

      // 2g. FULL-CAMP BLOCKS: one shift from each, for everybody
      addFullCampBlockConstraints(vName, varIndex, constraints);
      // 2g2. GROUP LIMITS: no more than N of any capped group
      addBlockLimitConstraints(vName, varIndex, constraints);

      // 2h. AVERAGE SATISFACTION CONSTRAINT
      // For avg satisfaction >= targetAvg:
      // sum(weight * x) >= targetAvg * sum(x)
      // sum(weight * x) - targetAvg * sum(x) >= 0
      // sum((weight - targetAvg) * x) >= 0
      //
      // Skipped for anyone who submitted no preferences: every weight of
      // theirs is zero, so the row would read "0 >= targetAvg * shifts",
      // which only holds when targetAvg is zero. One blank form would
      // otherwise collapse the fairness floor for the entire camp.
      if (!noPreferences.has(vName)) {
        const avgRow: number[] = [];
        const avgVal: number[] = [];
        for (const sId of shiftIds) {
          const idx = varIndex.get(`${vName}|${sId}`)!;
          const weight = getSatisfactionWeight(getRank(vName, sId));
          const adjustedWeight = weight - targetAvg;
          avgRow.push(idx);
          avgVal.push(adjustedWeight);
        }
        constraints.push({ row: avgRow, val: avgVal, lower: 0, upper: Infinity });
      }
    }

    // 3. Sequential shift penalty constraints (only when using soft penalties)
    if (!settings.forbidBackToBack) {
      for (const vName of volunteerNames) {
        for (const [s1, s2] of sequentialPairs) {
          const xIdx1 = varIndex.get(`${vName}|${s1}`)!;
          const xIdx2 = varIndex.get(`${vName}|${s2}`)!;
          const seqIdx = seqVarIndex.get(`seq|${vName}|${s1}|${s2}`)!;
          constraints.push({
            row: [xIdx1, xIdx2, seqIdx],
            val: [1, 1, -1],
            lower: -Infinity,
            upper: 1
          });
        }
      }
    }

    const problem = buildLpProblem(colCost, constraints, numVars);

    return runSolve(problem, varIndex, PHASE1_TIME_LIMIT, PHASE1_GAP);
  }

  // ========== Hard Fill Phase (for unfilled shifts) ==========
  /**
   * Fill every remaining slot, giving up as little of phase 1's fairness as
   * the data allows. The ladder, in order:
   *
   *   1. Full constraints, holding phase 1's fairness floor. Stepping the floor
   *      down only as far as needed (A).
   *   2. The user's relaxation levels, if they enabled them.
   *   3. Automatic loosenings - a wider points band, then a shallower
   *      guarantee - so a camp that would otherwise get "no solution" gets a
   *      workable schedule plus an explicit note about what it cost (D).
   */
  async function runHardFillPhase(
    existingAssignments: Assignment[],
    achievedFloor: number
  ): Promise<SolverResult> {
    log('Running hard-fill phase to ensure all shifts are staffed...', 2, 'Hard-Fill Phase', 10);

    const fullLevel = {
      name: 'full' as const,
      minPointsMultiplier: 1.0,
      maxShiftsMultiplier: 1.0,
      maxPointsMultiplier: 1.0
    };

    const succeed = (
      outcome: Extract<SolveOutcome, { kind: 'solved' }>,
      usedFloor: number,
      level: typeof fullLevel | { name: 'relaxed-points' | 'minimal'; minPointsMultiplier: number; maxShiftsMultiplier: number; maxPointsMultiplier: number },
      autoAdjustments?: SolverResult['autoAdjustments']
    ): SolverResult => {
      const result: SolverResult = {
        status: outcome.status,
        phase: 2,
        assignments: outcome.assignments,
        message: `Hard-fill phase succeeded with ${outcome.assignments.length} assignments`,
        fairness: { achievedFloor, usedFloor }
      };
      if (level.name !== 'full') {
        result.message += ` (used ${level.name} constraints)`;
        result.relaxation = {
          level: level.name,
          minPointsMultiplier: level.minPointsMultiplier,
          maxShiftsMultiplier: level.maxShiftsMultiplier,
          originalMinPoints: settings.minPoints,
          originalMaxShifts: settings.maxShifts
        };
      }
      if (autoAdjustments) result.autoAdjustments = autoAdjustments;
      if (hitTimeBudget) result.timeLimited = true;
      return result;
    };

    const failed = (outcome: Extract<SolveOutcome, { kind: 'error' }>): SolverResult => ({
      status: 'error',
      phase: 2,
      assignments: existingAssignments,
      message: `${outcome.message} This is a problem with the optimizer, not necessarily with your data - please try running it again.`
    });

    // --- Stage 1: keep as much of phase 1's fairness as will still fill ---
    // Try to hold the whole floor first; if that cannot fill every shift,
    // binary search for the highest floor that can, rather than dropping to
    // fixed fractions and giving away more fairness than the data demands.
    if (achievedFloor > 0) {
      log(
        `Filling all shifts while holding fairness at ${achievedFloor.toFixed(2)}/shift...`,
        2, 'Hard-Fill Phase', 20
      );
      const atFullFloor = tryHardFill(1.0, 1.0, 1.0, achievedFloor);
      if (atFullFloor.kind === 'error') return failed(atFullFloor);
      if (atFullFloor.kind === 'solved') {
        log(`All shifts filled with fairness intact (${achievedFloor.toFixed(2)}/shift)`, 2, 'Complete', 100);
        return succeed(atFullFloor, achievedFloor, fullLevel);
      }

      let low = 0;
      let high = achievedFloor;
      let best: { outcome: Extract<SolveOutcome, { kind: 'solved' }>; floor: number } | null = null;

      // Four steps lands within a sixteenth of the highest floor that can
      // still fill every shift. Each step costs a solve - and proving a floor
      // infeasible is the slowest kind - but measured on an 80-person camp the
      // fourth step lifted the worst-off volunteer from 2.25 to 2.5 and pulled
      // the workload spread from 3 points to 2.5, for about 7 seconds inside a
      // background worker. Worth it for a tool run once per event.
      for (let i = 0; i < 4; i++) {
        const mid = (low + high) / 2;
        log(
          `Fairness of ${achievedFloor.toFixed(2)} leaves shifts empty; trying ${mid.toFixed(2)}/shift...`,
          2, 'Hard-Fill Phase', 25 + i * 6
        );
        const outcome = tryHardFill(1.0, 1.0, 1.0, mid);
        if (outcome.kind === 'error') return failed(outcome);
        if (outcome.kind === 'solved') {
          best = { outcome, floor: mid };
          low = mid;
        } else {
          high = mid;
        }
        if (outOfTime()) break;
      }

      if (best) {
        log(
          `All shifts filled, holding fairness at ${best.floor.toFixed(2)} of ${achievedFloor.toFixed(2)}`,
          2, 'Complete', 100
        );
        return succeed(best.outcome, best.floor, fullLevel);
      }
    }

    log('Filling all shifts...', 2, 'Hard-Fill Phase', 50);
    const unconstrained = tryHardFill(1.0, 1.0, 1.0, 0);
    if (unconstrained.kind === 'error') return failed(unconstrained);
    if (unconstrained.kind === 'solved') {
      log('All shifts filled', 2, 'Complete', 100);
      return succeed(unconstrained, 0, fullLevel);
    }

    // --- Stage 2: the relaxation levels the user opted into ---
    if (settings.allowRelaxation) {
      const relaxationLevels = [
        { name: 'relaxed-points' as const, minPointsMultiplier: 0.5, maxShiftsMultiplier: 1.5, maxPointsMultiplier: 1.5 },
        { name: 'minimal' as const, minPointsMultiplier: 0, maxShiftsMultiplier: 2.0, maxPointsMultiplier: 2.0 }
      ];

      for (let i = 0; i < relaxationLevels.length; i++) {
        const level = relaxationLevels[i];
        const progressBase = 55 + i * 10;
        log(`Trying ${level.name} constraints...`, 2, 'Hard-Fill Phase', progressBase);
        const outcome = tryHardFill(
          level.minPointsMultiplier, level.maxShiftsMultiplier, level.maxPointsMultiplier, 0
        );
        if (outcome.kind === 'error') return failed(outcome);
        if (outcome.kind === 'solved') {
          log(`Hard-fill succeeded with ${level.name} constraints`, 2, 'Complete', 100);
          return succeed(outcome, 0, level);
        }
      }
    }

    // --- Stage 3: automatic loosenings, rather than giving up entirely ---
    // Widening the points band first: it is the constraint that most often
    // makes a full schedule arithmetically impossible, and it costs the least
    // in preference quality.
    for (const extraPoints of [0.5, 1, 1.5, 2, 3]) {
      log(`Trying with up to ${extraPoints} extra points per person...`, 2, 'Adjusting', 75);
      const outcome = tryHardFill(1.0, 1.0, 1.0, 0, { extraMaxPoints: extraPoints });
      if (outcome.kind === 'error') return failed(outcome);
      if (outcome.kind === 'solved') {
        log(`All shifts filled by allowing ${extraPoints} extra points per person`, 2, 'Complete', 100);
        return succeed(outcome, 0, fullLevel, { maxOverIncrease: extraPoints });
      }
    }

    // Then a shallower guarantee: some camps simply cannot give everyone one of
    // their top choices, and a schedule with an honest note beats no schedule.
    if (settings.guaranteeLevel > 0) {
      for (let level = settings.guaranteeLevel + 2; level <= settings.guaranteeLevel + 6; level += 2) {
        log(`Trying with a top ${level} guarantee...`, 2, 'Adjusting', 85);
        const outcome = tryHardFill(1.0, 1.0, 1.0, 0, { extraMaxPoints: 3, guaranteeLevel: level });
        if (outcome.kind === 'error') return failed(outcome);
        if (outcome.kind === 'solved') {
          log(`All shifts filled with a top ${level} guarantee`, 2, 'Complete', 100);
          return succeed(outcome, 0, fullLevel, { maxOverIncrease: 3, guaranteeLoweredTo: level });
        }
      }

      log('Trying without the preference guarantee...', 2, 'Adjusting', 90);
      const outcome = tryHardFill(1.0, 1.0, 1.0, 0, { extraMaxPoints: 3, guaranteeLevel: 0 });
      if (outcome.kind === 'error') return failed(outcome);
      if (outcome.kind === 'solved') {
        log('All shifts filled, but without the preference guarantee', 2, 'Complete', 100);
        return succeed(outcome, 0, fullLevel, { maxOverIncrease: 3, guaranteeLoweredTo: 0 });
      }
    }

    // Nothing filled every shift. If the search ran out of time along the way,
    // say so rather than claiming no schedule can exist - we never proved that.
    if (hitTimeBudget) {
      log('Ran out of time before a full schedule was found.', 2, 'Failed', 95);
      return {
        status: 'infeasible',
        phase: 2,
        assignments: existingAssignments,
        timeLimited: true,
        message:
          'The optimizer ran out of time before it could staff every shift. ' +
          'This does not necessarily mean no schedule exists - it may just be a ' +
          'large or tightly constrained one. Try again, or reduce the number of ' +
          'shifts, loosen the points range, or allow more shifts per person.'
      };
    }

    log('Analyzing infeasibility...', 2, 'Diagnosing', 95);
    const diagnosis = diagnoseInfeasibility();

    return {
      status: 'infeasible',
      phase: 2,
      assignments: existingAssignments,
      message: diagnosis.summary,
      infeasibilityDiagnosis: diagnosis
    };
  }

  // Diagnose why the problem is infeasible (#015)
  function diagnoseInfeasibility(): {
    summary: string;
    issues: { type: string; description: string; suggestion: string }[];
  } {
    const issues: { type: string; description: string; suggestion: string }[] = [];

    // 1. Check capacity vs. volunteers
    const totalCapacity = shifts.reduce((sum, s) => sum + s.capacity, 0);

    if (totalCapacity > volunteers.length * settings.maxShifts) {
      issues.push({
        type: 'capacity_excess',
        description: `Total shift capacity (${totalCapacity}) exceeds what volunteers can cover (${volunteers.length} volunteers × ${settings.maxShifts} max shifts = ${volunteers.length * settings.maxShifts} slots).`,
        suggestion: 'Add more volunteers, increase max shifts per person, or reduce shift capacity.'
      });
    }

    // 2. Check points balance
    const totalPoints = shifts.reduce((sum, s) => sum + s.capacity * s.points, 0);
    const minPointsNeeded = volunteers.reduce((sum, v) => sum + Math.max(0, settings.minPoints - v.preAssignedPoints), 0);
    const maxPointsAllowed = volunteers.reduce((sum, v) => sum + Math.max(0, settings.minPoints - v.preAssignedPoints) + settings.maxOver, 0);

    if (totalPoints < minPointsNeeded) {
      issues.push({
        type: 'points_shortage',
        description: `Total available points (${totalPoints.toFixed(1)}) is less than minimum required (${minPointsNeeded.toFixed(1)}).`,
        suggestion: 'Lower the minimum points requirement, add more shifts, or increase shift point values.'
      });
    }

    if (totalPoints > maxPointsAllowed * 1.5) {
      issues.push({
        type: 'points_excess',
        description: `Total points (${totalPoints.toFixed(1)}) far exceeds what volunteers can accept (max: ${maxPointsAllowed.toFixed(1)}).`,
        suggestion: 'Increase max points over minimum, add more volunteers, or reduce shift point values.'
      });
    }

    // 3. Check overlapping shifts
    const maxConcurrentCapacity = calculateMaxConcurrentCapacity();
    if (maxConcurrentCapacity > volunteers.length) {
      issues.push({
        type: 'concurrent_overlap',
        description: `At some times, overlapping shifts require ${maxConcurrentCapacity} volunteers simultaneously, but only ${volunteers.length} are available.`,
        suggestion: 'Stagger shift times, reduce capacity of overlapping shifts, or add more volunteers.'
      });
    }

    // 4. Check back-to-back constraint
    if (settings.forbidBackToBack && sequentialPairs.length > 0) {
      // Check if there are too many sequential constraints
      const avgSequentialPerShift = (sequentialPairs.length * 2) / shifts.length;
      if (avgSequentialPerShift > 2) {
        issues.push({
          type: 'back_to_back_tight',
          description: `With back-to-back shifts forbidden, the dense schedule creates ${sequentialPairs.length} sequential constraints that severely limit volunteer assignment options.`,
          suggestion: 'Switch from "Forbid" to "Minimize" back-to-back shifts, or add gaps between consecutive shifts.'
        });
      }
    }

    // 5. Full-camp blocks. Only blocks big enough to hold the camp bind, so
    // only those can be the reason a schedule cannot be built.
    const blockSummaries = bindingFullCampBlocks(shifts, volunteers.length, settings.blockRules);
    if (blockSummaries.length > 0) {
      // Pre-assigned hours shrink someone's whole band, so measure the block
      // floor against the tightest personal ceiling rather than the nominal one.
      const mandatoryHours = blockSummaries.reduce((sum, b) => sum + b.minHours, 0);
      const tightestCeiling = Math.min(...volunteers.map(v => volMaxPoints.get(v.name)!));
      if (mandatoryHours > tightestCeiling + 0.001) {
        issues.push({
          type: 'block_hours_exceed_band',
          description:
            `The ${blockSummaries.length} full-camp block(s) commit everyone to at least ` +
            `${mandatoryHours.toFixed(1)} hours before any choice is made, but the settings cap ` +
            `at least one person at ${tightestCeiling.toFixed(1)}.`,
          suggestion: 'Raise the maximum hours per person, or lower the hours on the block shifts.'
        });
      }

      // Two blocks whose shifts all collide in time force everyone to be in
      // two places at once. The generic concurrent-capacity check also fires
      // on this data, but naming the blocks tells the user what to move.
      for (let i = 0; i < blockSummaries.length; i++) {
        for (let j = i + 1; j < blockSummaries.length; j++) {
          const a = blockSummaries[i];
          const b = blockSummaries[j];
          const compatible = a.shifts.some(sa =>
            b.shifts.some(sb => !shiftsOverlap(sa, sb))
          );
          if (!compatible) {
            issues.push({
              type: 'block_conflict',
              description:
                `Every shift in full-camp block "${a.name}" overlaps every shift in block ` +
                `"${b.name}", but each volunteer must take one from both.`,
              suggestion: 'Move some shifts in one of these blocks to a different time or day.'
            });
          }
        }
      }

      if (blockSummaries.length > settings.maxShifts) {
        issues.push({
          type: 'block_count_exceeds_max_shifts',
          description:
            `There are ${blockSummaries.length} full-camp blocks - so everyone needs at least ` +
            `${blockSummaries.length} shifts - but the maximum is ${settings.maxShifts} per person.`,
          suggestion: `Raise the maximum shifts per person to at least ${blockSummaries.length}.`
        });
      }
    }

    // 5b. Group limits: a cap that cannot cover the group's own slots.
    for (const { block, limit } of blockLimits) {
      const reachable = volunteers.length * limit;
      if (reachable < block.capacity) {
        issues.push({
          type: 'block_limit_too_tight',
          description:
            `"${block.name}" has ${block.capacity} slot(s) to fill, but a limit of ${limit} per ` +
            `person across ${volunteers.length} volunteers only covers ${reachable}.`,
          suggestion: `Raise the per-person limit for "${block.name}", or reduce the capacity of its shifts.`
        });
      }
    }

    // 6. Check preference coverage for guarantee
    if (settings.guaranteeLevel > 0) {
      let volunteersWithNoEligibleShifts = 0;
      let volunteersWithFewOptions = 0;

      // People who submitted no preferences are outside the guarantee - the
      // model never applies it to them. Counting them here would blame the
      // guarantee for a failure it had nothing to do with, and advise
      // lowering it to no effect.
      for (const vol of volunteers.filter(hasSubmittedPreferences)) {
        const eligibleShifts = [...vol.preferences.entries()]
          .filter(([, rank]) => rank <= settings.guaranteeLevel)
          .map(([sId]) => sId);

        if (eligibleShifts.length === 0) {
          volunteersWithNoEligibleShifts++;
        } else {
          // Check if eligible shifts have enough capacity for this volunteer
          const eligibleCapacity = eligibleShifts.reduce((sum, sId) => {
            const shift = shiftById.get(sId);
            return sum + (shift?.capacity || 0);
          }, 0);
          if (eligibleCapacity < 2) {
            volunteersWithFewOptions++;
          }
        }
      }

      if (volunteersWithNoEligibleShifts > 0) {
        issues.push({
          type: 'guarantee_impossible',
          description: `${volunteersWithNoEligibleShifts} volunteer(s) have no shifts ranked in their top ${settings.guaranteeLevel}, making the guarantee impossible.`,
          suggestion: `Lower the guarantee level (currently: Top ${settings.guaranteeLevel}), or ensure all volunteers rank at least one available shift in their top ${settings.guaranteeLevel}.`
        });
      }

      if (volunteersWithFewOptions > 5) {
        issues.push({
          type: 'guarantee_bottleneck',
          description: `${volunteersWithFewOptions} volunteers have very limited options for their top ${settings.guaranteeLevel} preferences, creating bottlenecks.`,
          suggestion: 'Encourage volunteers to diversify their top preferences, or lower the guarantee level.'
        });
      }
    }

    // Generate summary
    let summary = 'Unable to find a valid assignment. ';
    if (issues.length === 0) {
      summary += 'The combination of constraints may be too restrictive. Try enabling constraint relaxation or adjusting settings.';
    } else if (issues.length === 1) {
      summary += issues[0].description;
    } else {
      summary += `Found ${issues.length} potential issues: ` + issues.map(i => i.type.replace(/_/g, ' ')).join(', ') + '.';
    }

    return { summary, issues };
  }

  function calculateMaxConcurrentCapacity(): number {
    return maxConcurrentCapacity(shifts);
  }

  function tryHardFill(
    minPointsMultiplier: number,
    maxShiftsMultiplier: number,
    maxPointsMultiplier: number,
    fairnessFloor: number,
    adjustments: { extraMaxPoints?: number; guaranteeLevel?: number } = {}
  ): SolveOutcome {
    const SCALE = 10;
    const extraMaxPoints = adjustments.extraMaxPoints ?? 0;

    // Build variable indices
    const varIndex = new Map<string, number>();
    let varCount = 0;
    for (const vName of volunteerNames) {
      for (const sId of shiftIds) {
        varIndex.set(`${vName}|${sId}`, varCount++);
      }
    }

    const numVars = varCount;
    const colCost: number[] = new Array(numVars).fill(0);

    // Objective: maximize preference satisfaction
    for (const vName of volunteerNames) {
      for (const sId of shiftIds) {
        const idx = varIndex.get(`${vName}|${sId}`)!;
        const rank = getRank(vName, sId);
        let weight = 1;
        if (rank === 1) weight = 500;
        else if (rank === 2) weight = 300;
        else if (rank === 3) weight = 200;
        else if (rank === 4) weight = 100;
        else if (rank === 5) weight = 50;
        weight += rand.randInt(0, 9);
        colCost[idx] = -weight;
      }
    }

    const constraints: Constraint[] = [];

    // 1. Shift capacity constraints - HARD (== capacity)
    for (const shift of shifts) {
      const row: number[] = [];
      const val: number[] = [];
      for (const vName of volunteerNames) {
        const idx = varIndex.get(`${vName}|${shift.id}`)!;
        row.push(idx);
        val.push(1);
      }
      constraints.push({ row, val, lower: shift.capacity, upper: shift.capacity });
    }

    // 2. Volunteer constraints
    for (const vName of volunteerNames) {
      // Apply relaxation multipliers
      const baseMinPts = volMinPoints.get(vName)! * minPointsMultiplier;
      const minPtsScaled = Math.floor(baseMinPts * SCALE);
      // Max points respects the multiplier, plus any automatic widening of the
      // band applied to avoid failing outright.
      const maxPtsScaled = Math.ceil(
        (volMaxPoints.get(vName)! * maxPointsMultiplier + extraMaxPoints) * SCALE
      );

      const minRow: number[] = [];
      const minVal: number[] = [];
      for (const sId of shiftIds) {
        const idx = varIndex.get(`${vName}|${sId}`)!;
        const pts = Math.round(shiftById.get(sId)!.points * SCALE);
        minRow.push(idx);
        minVal.push(pts);
      }
      if (minPtsScaled > 0) {
        constraints.push({ row: minRow, val: minVal, lower: minPtsScaled, upper: Infinity });
      }
      constraints.push({ row: [...minRow], val: [...minVal], lower: -Infinity, upper: maxPtsScaled });

      const maxShiftRow: number[] = [];
      const maxShiftVal: number[] = [];
      for (const sId of shiftIds) {
        maxShiftRow.push(varIndex.get(`${vName}|${sId}`)!);
        maxShiftVal.push(1);
      }
      const adjustedMaxShifts = Math.ceil(settings.maxShifts * maxShiftsMultiplier);
      constraints.push({ row: maxShiftRow, val: maxShiftVal, lower: 0, upper: adjustedMaxShifts });

      // GUARANTEE: At least one from top-N preferences (or at least 1 shift if no guarantee)
      const guaranteeLevel = adjustments.guaranteeLevel ?? settings.guaranteeLevel ?? 0;
      if (guaranteeLevel > 0) {
        const eligibleRow: number[] = [];
        const eligibleVal: number[] = [];
        for (const sId of shiftIds) {
          if (getRank(vName, sId) <= guaranteeLevel) {
            eligibleRow.push(varIndex.get(`${vName}|${sId}`)!);
            eligibleVal.push(1);
          }
        }
        if (eligibleRow.length > 0) {
          // Must get at least 1 shift from top-N preferences
          constraints.push({ row: eligibleRow, val: eligibleVal, lower: 1, upper: Infinity });
        } else {
          // Volunteer has no top-N preferences, just require at least 1 shift
          constraints.push({ row: [...maxShiftRow], val: [...maxShiftVal], lower: 1, upper: Infinity });
        }
      } else {
        // No guarantee level - just ensure at least one shift
        constraints.push({ row: [...maxShiftRow], val: [...maxShiftVal], lower: 1, upper: Infinity });
      }

      // These are always hard constraints (physical impossibility)
      for (const [s1, s2] of overlappingPairs) {
        const idx1 = varIndex.get(`${vName}|${s1}`)!;
        const idx2 = varIndex.get(`${vName}|${s2}`)!;
        constraints.push({ row: [idx1, idx2], val: [1, 1], lower: 0, upper: 1 });
      }

      if (settings.forbidBackToBack) {
        for (const [s1, s2] of sequentialPairs) {
          const idx1 = varIndex.get(`${vName}|${s1}`)!;
          const idx2 = varIndex.get(`${vName}|${s2}`)!;
          constraints.push({ row: [idx1, idx2], val: [1, 1], lower: 0, upper: 1 });
        }
      }

      // FULL-CAMP BLOCKS: one shift from each, for everybody
      addFullCampBlockConstraints(vName, varIndex, constraints);
      // GROUP LIMITS: no more than N of any capped group
      addBlockLimitConstraints(vName, varIndex, constraints);

      // FAIRNESS FLOOR: carry phase 1's result forward, so filling every shift
      // does not quietly throw away the egalitarian solution it worked out.
      // Skipped for volunteers who submitted no preferences, for the same
      // reason as in phase 1.
      if (fairnessFloor > 0 && !noPreferences.has(vName)) {
        const avgRow: number[] = [];
        const avgVal: number[] = [];
        for (const sId of shiftIds) {
          avgRow.push(varIndex.get(`${vName}|${sId}`)!);
          avgVal.push(getSatisfactionWeight(getRank(vName, sId)) - fairnessFloor);
        }
        constraints.push({ row: avgRow, val: avgVal, lower: 0, upper: Infinity });
      }
    }

    const problem = buildLpProblem(colCost, constraints, numVars);

    return runSolve(problem, varIndex, PHASE2_TIME_LIMIT, PHASE2_GAP);
  }
}

/**
 * Render an objective and constraint set as a CPLEX LP-format problem.
 * All variables are binary and named x0..xN.
 */
function buildLpProblem(
  colCost: number[],
  constraints: { row: number[]; val: number[]; lower: number; upper: number }[],
  numVars: number
): string {
  const lpConstraints: string[] = [];
  let constraintNum = 0;

  for (const c of constraints) {
    const terms = c.row.map((idx, j) => `${c.val[j] >= 0 ? '+' : ''}${c.val[j]} x${idx}`).join(' ');

    if (c.lower !== -Infinity && c.upper !== Infinity && c.lower === c.upper) {
      lpConstraints.push(`c${constraintNum++}: ${terms} = ${c.lower}`);
    } else {
      if (c.lower !== -Infinity) {
        lpConstraints.push(`c${constraintNum++}: ${terms} >= ${c.lower}`);
      }
      if (c.upper !== Infinity) {
        lpConstraints.push(`c${constraintNum++}: ${terms} <= ${c.upper}`);
      }
    }
  }

  const binaryVars = Array.from({ length: numVars }, (_, i) => `x${i}`).join(' ');

  return `
Minimize
obj: ${colCost.map((c, i) => `${c >= 0 ? '+' : ''}${c} x${i}`).join(' ')}
Subject To
${lpConstraints.join('\n')}
Binary
${binaryVars}
End
`;
}
