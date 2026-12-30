import type { Assignment, AutoAdjustments, Settings, Shift, SolverResult, Volunteer } from '../../types';
import { classifyStatus, columnValue, type HighsLike } from './highsTypes';
import {
  activeBlockLimits,
  bindingFullCampBlocks,
  canWork,
  getSatisfactionWeight,
  hasSubmittedPreferences,
  hoursBand,
  rankOf,
  shiftsSequential
} from '../dataModel';
import { diagnoseInfeasibility } from './diagnose';

export { getSatisfactionWeight, shiftsOverlap, shiftsSequential } from '../dataModel';
export { maxConcurrentCapacity } from './diagnose';

/**
 * The optimizer.
 *
 * Every schedule it returns staffs every shift. It works in three steps:
 *
 *   1. Fill   - find the strictest set of rules under which every slot can be
 *               staffed. Normally that is the rules exactly as set; if they
 *               cannot work, the fewest possible give way, and are reported.
 *   2. Fair   - search for the best deal that can be given to the least lucky
 *               person, measured as their average satisfaction per shift.
 *   3. Polish - holding that floor, get as many people as possible their top
 *               choices, avoid back-to-back shifts, and keep the number of
 *               shifts people get close together.
 *
 * Steps 1 and 2 only ask "is there a schedule like this?", so each stops at the
 * first answer it finds. Only step 3 searches for the best one.
 */

/** Hard stop for the whole run, in seconds. A backstop, not a target. */
const TOTAL_TIME_BUDGET = 240;
const FILL_TIME_LIMIT = 40;
const FAIR_TIME_LIMIT = 25;
const POLISH_TIME_LIMIT = 40;

/** How close to the best possible the final step has to get. */
const POLISH_GAP = 0.01;
/** Stops the solver at the first schedule that obeys the rules. */
const ANY_SOLUTION = 1e6;

/**
 * Largest number of shifts per person the fairness search tells apart.
 *
 * Someone's average is always a simple fraction - three shifts scoring 5, 2 and
 * 1 average 8/3 - so only simple fractions are worth asking for. Besides being
 * the values that can actually occur, they keep the numbers in the model whole,
 * which the solver handles far faster than an arbitrary target like 1.78.
 */
const MAX_DENOMINATOR = 5;

/** What a back-to-back pair costs, against 5 for a first choice. */
const BACK_TO_BACK_PENALTY = 10;

/**
 * What each shift above or below the typical number costs. Equal hours can be
 * two long shifts or four short ones, and people compare the count. A cost per
 * shift stands in for squared deviation, which would not be linear.
 */
const UNEVEN_PENALTY = 5;

/** Hours are compared in hundredths, so quarter hours stay exact. */
const HOUR_SCALE = 100;

export type SolveStage = 'fill' | 'fair' | 'polish';

export interface ProgressInfo {
  message: string;
  stage?: SolveStage;
  progress?: number; // 0-100
}

export interface SolverInput {
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  /** Assignments the user has pinned. They are kept even where they break a rule. */
  locked?: Assignment[];
  /**
   * A loaded HiGHS instance. Injected rather than loaded here so the browser
   * (bundled wasm, inside a worker) and Node (tests, stress-test) can each
   * supply their own.
   */
  highs: HighsLike;
  onProgress?: (info: ProgressInfo) => void;
}

/** Whether to look for the best schedule, or stop at the first that obeys the rules. */
type Goal = 'any' | 'best';

/** One rung of the ladder: the rules, with whatever has been loosened. */
interface Rules {
  extraHours: number;
  guarantee: number;
  minHoursFactor: number;
  maxShifts: number;
}

/**
 * What a call into HiGHS can mean. Conflating any two gives a wrong answer:
 * 'infeasible' is a proven fact about the data, 'timeout' proves nothing, and
 * 'error' means the solver itself broke and its results cannot be trusted.
 */
type Outcome =
  | { kind: 'solved'; assignments: Assignment[]; complete: boolean }
  | { kind: 'infeasible' }
  | { kind: 'timeout' }
  | { kind: 'error'; message: string };

class SolverFailure extends Error {}

/** Small deterministic generator, so a seed always gives the same schedule. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/**
 * Every rung from the rules as set to the loosest fallback. Each allows
 * everything the one before it did.
 *
 * Hours give way first: too narrow a range is what most often makes a full
 * schedule arithmetically impossible, and widening it costs the least in
 * preferences. Then the guarantee, and the minimum hours last of all.
 */
function rulesLadder(settings: Settings): Rules[] {
  const base: Rules = {
    extraHours: 0,
    guarantee: settings.guaranteeLevel,
    minHoursFactor: 1,
    maxShifts: settings.maxShifts
  };
  const ladder = [base, ...[0.5, 1, 1.5, 2, 3].map(extraHours => ({ ...base, extraHours }))];
  if (settings.guaranteeLevel > 0) {
    for (const guarantee of [2, 4, 6].map(n => settings.guaranteeLevel + n)) {
      ladder.push({ ...base, extraHours: 3, guarantee });
    }
    ladder.push({ ...base, extraHours: 3, guarantee: 0 });
  }
  const ceiling = settings.minPoints + settings.maxOver;
  ladder.push(
    { extraHours: Math.max(3, ceiling / 2), guarantee: 0, minHoursFactor: 0.5, maxShifts: Math.ceil(settings.maxShifts * 1.5) },
    { extraHours: Math.max(3, ceiling), guarantee: 0, minHoursFactor: 0, maxShifts: settings.maxShifts * 2 }
  );
  return ladder;
}

/**
 * The next average to try between two bounds: the simplest fraction near the
 * middle, so the range still shrinks quickly. Null when none are left.
 */
function nextTarget(low: number, high: number, includeHigh: boolean): { value: number; parts: number } | null {
  const margin = 1e-4;
  const middle = (low + high) / 2;
  const candidates: { value: number; parts: number }[] = [];
  for (let parts = 1; parts <= MAX_DENOMINATOR; parts++) {
    for (let n = Math.ceil(low * parts); n / parts <= high + margin; n++) {
      const value = n / parts;
      if (value <= low + margin || (!includeHigh && value >= high - margin)) continue;
      if (!candidates.some(c => Math.abs(c.value - value) < margin)) candidates.push({ value, parts });
    }
  }
  const central = candidates.filter(c => Math.abs(c.value - middle) <= (high - low) * 0.3);
  const pool = central.length > 0 ? central : candidates;
  pool.sort((a, b) => a.parts - b.parts || Math.abs(a.value - middle) - Math.abs(b.value - middle));
  return pool[0] ?? null;
}

function describeAdjustments(rules: Rules, settings: Settings): AutoAdjustments | undefined {
  const changes: AutoAdjustments = {};
  if (rules.extraHours > 0) changes.maxOverIncrease = rules.extraHours;
  if (rules.guarantee !== settings.guaranteeLevel) changes.guaranteeLoweredTo = rules.guarantee;
  if (rules.minHoursFactor < 1) changes.minHoursFactor = rules.minHoursFactor;
  if (rules.maxShifts > settings.maxShifts) changes.maxShiftsRaisedTo = rules.maxShifts;
  return Object.keys(changes).length > 0 ? changes : undefined;
}

export async function solveShiftAssignment(input: SolverInput): Promise<SolverResult> {
  const { shifts, volunteers, settings, highs, locked = [] } = input;
  const report = (stage: SolveStage, message: string, progress: number) =>
    input.onProgress?.({ stage, message, progress });

  const deadline = Date.now() + TOTAL_TIME_BUDGET * 1000;
  const secondsLeft = () => Math.max(0.5, (deadline - Date.now()) / 1000);
  let ranOutOfTime = false;

  const model = createModel(shifts, volunteers, settings, locked);

  /** Run one model, throwing only when the solver itself has failed. */
  function solve(rules: Rules, floor: number, timeLimit: number, goal: Goal): Outcome {
    const problem = model.build(rules, floor, goal);
    if (problem === null) return { kind: 'infeasible' };
    let outcome: Outcome;
    try {
      const solution = highs.solve(problem, {
        output_flag: false,
        time_limit: Math.min(timeLimit, secondsLeft()),
        random_seed: settings.seed % 2147483647,
        mip_rel_gap: goal === 'best' ? POLISH_GAP : ANY_SOLUTION
      });
      outcome = model.read(solution);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      outcome = { kind: 'error', message: `The optimizer stopped unexpectedly (${detail}).` };
    }
    if (outcome.kind === 'error') throw new SolverFailure(outcome.message);
    if (outcome.kind === 'timeout') ranOutOfTime = true;
    return outcome;
  }

  try {
    // ---- 1. Fill ----
    report('fill', 'Finding a way to staff every shift', 5);
    const ladder = rulesLadder(settings);
    let rules = ladder[0];
    let best = solve(rules, 0, FILL_TIME_LIMIT, 'any');

    if (best.kind !== 'solved') {
      // Try the loosest rules next. If even those fail nothing in between can
      // work; if they succeed, close in on the strictest rung that does.
      report('fill', 'Your rules are tight. Looking for the smallest change that works', 12);
      let failing = 0;
      let working = ladder.length - 1;
      rules = ladder[working];
      best = solve(rules, 0, FILL_TIME_LIMIT, 'any');
      while (best.kind === 'solved' && working - failing > 1) {
        const middle = Math.floor((failing + working) / 2);
        const attempt = solve(ladder[middle], 0, FAIR_TIME_LIMIT, 'any');
        if (attempt.kind === 'solved') {
          working = middle;
          rules = ladder[middle];
          best = attempt;
        } else {
          failing = middle;
        }
      }
    }

    if (best.kind !== 'solved') return cannotFill(ranOutOfTime);

    // ---- 2. Fair ----
    // Each schedule found says how well its own least lucky person did, which
    // is often better than what was asked for, so the search starts from there.
    let schedule = best.assignments;
    let low = model.fairness(schedule);
    let high = Math.max(low, model.fairnessCeiling);
    let ceilingOpen = true;
    const span = high - low;
    let fairSearchComplete = true;
    for (let target = nextTarget(low, high, ceilingOpen); target !== null; target = nextTarget(low, high, ceilingOpen)) {
      report('fair', 'Improving the deal for whoever is least lucky', Math.round(25 + 50 * (1 - (high - low) / span)));
      const attempt = solve(rules, target.value, FAIR_TIME_LIMIT, 'any');
      if (attempt.kind === 'solved') {
        schedule = attempt.assignments;
        low = Math.max(target.value, model.fairness(schedule));
      } else {
        if (attempt.kind === 'timeout') fairSearchComplete = false;
        high = target.value;
        // The ceiling itself has now been ruled out as well.
        ceilingOpen = false;
      }
      if (Date.now() >= deadline) break;
    }

    // ---- 3. Polish ----
    report('polish', 'Handing out as many top choices as possible', 80);
    const polished = solve(rules, Math.max(0, low), POLISH_TIME_LIMIT, 'best');
    if (polished.kind === 'solved' && model.quality(polished.assignments) >= model.quality(schedule)) {
      schedule = polished.assignments;
    }
    const complete = fairSearchComplete && polished.kind === 'solved' && polished.complete;
    report('polish', 'Done', 100);

    const adjustments = describeAdjustments(rules, settings);
    return {
      status: complete ? 'optimal' : 'feasible',
      assignments: schedule,
      message: 'Every shift is staffed.',
      minAverageSatisfaction: model.fairness(schedule),
      ...(complete ? {} : { timeLimited: true }),
      ...(adjustments ? { autoAdjustments: adjustments } : {})
    };
  } catch (error) {
    if (!(error instanceof SolverFailure)) throw error;
    return {
      status: 'error',
      assignments: [],
      message: `${error.message} This is a problem with the optimizer, not necessarily with your data - please try running it again.`
    };
  }

  function cannotFill(timedOut: boolean): SolverResult {
    // Running out of time never proves that no schedule exists, so it must not
    // be reported as if it did.
    if (timedOut) {
      return {
        status: 'infeasible',
        assignments: [],
        timeLimited: true,
        message:
          'The optimizer ran out of time before it could staff every shift. This does not ' +
          'necessarily mean no schedule exists. Try again, or widen the hours range or the ' +
          'number of shifts per person.'
      };
    }
    const diagnosis = diagnoseInfeasibility(shifts, volunteers, settings);
    return { status: 'infeasible', assignments: [], message: diagnosis.summary, infeasibilityDiagnosis: diagnosis };
  }
}

// ---------------------------------------------------------------------------
// The mathematical model: one yes/no variable per person and shift.
// ---------------------------------------------------------------------------

/** Something allowed at a price: a variable of 0 or more, and its cost. */
type Penalty = { variable: number; cost: number };
type Row = { vars: number[]; coefs: number[]; lower: number; upper: number };

function createModel(shifts: Shift[], volunteers: Volunteer[], settings: Settings, locked: Assignment[]) {
  const random = seededRandom(settings.seed);
  const lockedByPerson = new Map<string, Set<string>>();
  for (const { volunteerName, shiftId } of locked) {
    lockedByPerson.set(volunteerName, (lockedByPerson.get(volunteerName) ?? new Set()).add(shiftId));
  }

  const limits = activeBlockLimits(shifts, settings.blockRules);
  const sharedBlocks = bindingFullCampBlocks(shifts, volunteers.length, settings.blockRules);
  const clashes = simultaneousGroups(shifts);
  const sequential = shifts.flatMap(a =>
    shifts.filter(b => b !== a && shiftsSequential(a, b, settings.backToBackGap)).map(b => [a.id, b.id] as const)
  );
  const hoursOf = new Map(shifts.map(s => [s.id, s.points]));

  // Only combinations that are possible get a variable. A pinned assignment is
  // the user's decision and always counts as possible.
  let count = 0;
  const people = volunteers.map(volunteer => {
    const pinned = lockedByPerson.get(volunteer.name) ?? new Set<string>();
    const options = new Map<string, number>();
    for (const shift of shifts) {
      if (pinned.has(shift.id) || canWork(volunteer, shift)) options.set(shift.id, count++);
    }
    const weights = new Map([...options.keys()].map(id => [id, getSatisfactionWeight(rankOf(volunteer, id))]));
    return {
      volunteer,
      pinned,
      options,
      weights,
      band: hoursBand(volunteer, shifts, settings),
      // Preference quality means nothing for someone who asked for nothing.
      scored: hasSubmittedPreferences(volunteer)
    };
  });
  type Person = (typeof people)[number];

  // A hair of randomness picks between otherwise equal schedules.
  const jitter = Array.from({ length: count }, () => random() * 0.01);

  /** Best single shift anyone could hope for, minimised over people. */
  const fairnessCeiling = Math.min(5, ...people.filter(p => p.scored).map(p => Math.max(0, ...p.weights.values())));

  /** A pinned shift someone dislikes is the user's call, not a floor for everybody. */
  const boundByFloor = (person: Person, floor: number) =>
    person.scored && ![...person.pinned].some(id => (person.weights.get(id) ?? 0) < floor);

  // Everyone within this range is as even as whole shifts allow.
  const slots = shifts.reduce((sum, s) => sum + s.capacity, 0);
  const typical = slots / Math.max(1, people.filter(p => p.options.size > 0).length);
  const fewest = Math.floor(typical + 1e-9);
  const most = Math.ceil(typical - 1e-9);
  /** Hours already worked are a fair reason for fewer shifts, so nobody is pulled up. */
  const mayHaveFewer = (person: Person) => person.volunteer.preAssignedPoints > 0;

  function build(rules: Rules, floor: number, goal: Goal): string | null {
    const rows: Row[] = [];
    const costs = new Array<number>(count).fill(0);
    let extraVars = 0;
    const penalties: Penalty[] = [];

    for (const shift of shifts) {
      const vars = people.flatMap(p => p.options.get(shift.id) ?? []);
      const pinnedHere = people.filter(p => p.pinned.has(shift.id)).length;
      const needed = Math.max(shift.capacity, pinnedHere);
      if (vars.length < needed) return null;
      rows.push({ vars, coefs: vars.map(() => 1), lower: needed, upper: needed });
    }

    for (const person of people) {
      const { options, pinned, weights, band } = person;
      // Someone who cannot work anything cannot be given anything.
      if (options.size === 0) continue;
      const ids = [...options.keys()];
      const all = [...options.values()];
      const atMost = (group: string[], limit: number) => {
        const vars = group.flatMap(id => options.get(id) ?? []);
        const upper = Math.max(limit, group.filter(id => pinned.has(id)).length);
        if (vars.length > upper) rows.push({ vars, coefs: vars.map(() => 1), lower: -Infinity, upper });
      };
      const atLeastOne = (vars: number[]) =>
        rows.push({ vars, coefs: vars.map(() => 1), lower: 1, upper: Infinity });

      for (const id of ids) {
        const variable = options.get(id)!;
        costs[variable] = goal === 'best'
          ? -(weights.get(id)! + jitter[variable])
          : -(guidingWeight(rankOf(person.volunteer, id)) + Math.floor(jitter[variable] * 1000));
        if (pinned.has(id)) rows.push({ vars: [variable], coefs: [1], lower: 1, upper: 1 });
      }

      // Hours and number of shifts
      const pinnedHours = [...pinned].reduce((sum, id) => sum + (hoursOf.get(id) ?? 0), 0);
      const hours = ids.map(id => Math.round(hoursOf.get(id)! * HOUR_SCALE));
      rows.push({
        vars: all,
        coefs: hours,
        lower: Math.floor(band.min * rules.minHoursFactor * HOUR_SCALE + 1e-6),
        upper: Math.ceil(Math.max(band.max + rules.extraHours, pinnedHours) * HOUR_SCALE - 1e-6)
      });
      atMost(ids, rules.maxShifts);
      if (goal === 'best' && settings.evenShifts) {
        const ones = all.map(() => 1);
        const over = count + extraVars++;
        penalties.push({ variable: over, cost: UNEVEN_PENALTY });
        rows.push({ vars: [...all, over], coefs: [...ones, -1], lower: -Infinity, upper: most });
        if (!mayHaveFewer(person)) {
          const under = count + extraVars++;
          penalties.push({ variable: under, cost: UNEVEN_PENALTY });
          rows.push({ vars: [...all, under], coefs: [...ones, 1], lower: fewest, upper: Infinity });
        }
      }

      // At least one shift, from their top choices where that is promised
      const promised = rules.guarantee > 0
        ? ids.filter(id => rankOf(person.volunteer, id) <= rules.guarantee).map(id => options.get(id)!)
        : [];
      atLeastOne(promised.length > 0 ? promised : all);

      // One place at a time
      for (const group of clashes) atMost(group, 1);

      // Back-to-back: impossible, or merely expensive
      for (const [first, second] of sequential) {
        const a = options.get(first);
        const b = options.get(second);
        if (a === undefined || b === undefined || (pinned.has(first) && pinned.has(second))) continue;
        if (settings.forbidBackToBack) {
          rows.push({ vars: [a, b], coefs: [1, 1], lower: -Infinity, upper: 1 });
        } else if (goal === 'best') {
          const both = count + extraVars++;
          penalties.push({ variable: both, cost: BACK_TO_BACK_PENALTY });
          rows.push({ vars: [a, b, both], coefs: [1, 1, -1], lower: -Infinity, upper: 1 });
        }
      }

      // Block rules. Nobody is held to a block they cannot work any part of.
      for (const block of sharedBlocks) {
        const vars = block.shifts.flatMap(s => options.get(s.id) ?? []);
        if (vars.length > 0) atLeastOne(vars);
      }
      for (const { block, limit } of limits) atMost(block.shifts.map(s => s.id), limit);

      // Fairness: average satisfaction per shift >= floor, rearranged so it is
      // linear - the sum of (satisfaction - floor) over their shifts is >= 0.
      if (floor > 0 && boundByFloor(person, floor)) {
        const scale = wholeNumberScale(floor);
        rows.push({ vars: all, coefs: ids.map(id => (weights.get(id)! - floor) * scale), lower: 0, upper: Infinity });
      }
    }

    return toLpFormat(costs, penalties, rows, count);
  }

  function read(solution: ReturnType<HighsLike['solve']>): Outcome {
    const outcome = classifyStatus(solution.Status);
    if (outcome === 'infeasible') return { kind: 'infeasible' };
    if (outcome === 'error') {
      return {
        kind: 'error',
        message: `The optimizer could not complete this calculation (solver reported: ${solution.Status}).`
      };
    }
    const assignments: Assignment[] = [];
    for (const { volunteer, options } of people) {
      for (const [shiftId, variable] of options) {
        if (columnValue(solution, `x${variable}`) > 0.5) assignments.push({ volunteerName: volunteer.name, shiftId });
      }
    }
    const complete = solution.Status === 'Optimal';
    // A time limit with nothing found is not proof that nothing exists.
    return assignments.length === 0 && !complete ? { kind: 'timeout' } : { kind: 'solved', assignments, complete };
  }

  function shiftsByPerson(assignments: Assignment[]): Map<string, string[]> {
    const result = new Map<string, string[]>();
    for (const a of assignments) result.set(a.volunteerName, [...(result.get(a.volunteerName) ?? []), a.shiftId]);
    return result;
  }

  /** Average satisfaction per shift of whoever got the worst deal. */
  function fairness(assignments: Assignment[]): number {
    const byPerson = shiftsByPerson(assignments);
    let worst = 5;
    for (const person of people) {
      const ids = byPerson.get(person.volunteer.name) ?? [];
      if (!person.scored || ids.length === 0 || person.pinned.size > 0) continue;
      worst = Math.min(worst, ids.reduce((sum, id) => sum + person.weights.get(id)!, 0) / ids.length);
    }
    return Math.min(worst, fairnessCeiling);
  }

  /** The same measure the polish step maximises. */
  function quality(assignments: Assignment[]): number {
    const byPerson = shiftsByPerson(assignments);
    let total = 0;
    for (const person of people) {
      const ids = new Set(byPerson.get(person.volunteer.name) ?? []);
      for (const id of ids) total += person.weights.get(id)!;
      if (settings.evenShifts && person.options.size > 0) {
        const short = mayHaveFewer(person) ? 0 : Math.max(0, fewest - ids.size);
        total -= UNEVEN_PENALTY * (Math.max(0, ids.size - most) + short);
      }
      if (settings.forbidBackToBack) continue;
      for (const [a, b] of sequential) if (ids.has(a) && ids.has(b)) total -= BACK_TO_BACK_PENALTY;
    }
    return total;
  }

  return { build, read, fairness, quality, fairnessCeiling };
}

/**
 * Steeper scores used while only searching for some valid schedule. They steer
 * the solver toward top choices, where the fair schedules are, and in testing
 * found the hardest ones about three times sooner than the plain 5-to-1 scale.
 */
function guidingWeight(rank: number): number {
  return [500, 300, 200, 100, 50][rank - 1] ?? (Number.isFinite(rank) ? 20 : 1);
}

/** The multiplier that turns a simple fraction into a whole number. */
function wholeNumberScale(value: number): number {
  for (let parts = 1; parts <= MAX_DENOMINATOR; parts++) {
    if (Math.abs(value * parts - Math.round(value * parts)) < 1e-6) return parts;
  }
  return 1;
}

/**
 * Groups of shifts that are all running at one moment - nobody can take two
 * from the same group. One rule per group is much quicker to solve than one
 * per pair of shifts, and says the same thing.
 */
function simultaneousGroups(shifts: Shift[]): string[][] {
  const groups = shifts
    .map(at => shifts.filter(s => s.startTime <= at.startTime && s.endTime > at.startTime).map(s => s.id))
    .filter(group => group.length > 1);
  const unique = new Map(groups.map(group => [[...group].sort().join('\n'), group]));
  return [...unique.values()].filter(group =>
    ![...unique.values()].some(other => other !== group && other.length > group.length && group.every(id => other.includes(id)))
  );
}

/** Write the model in the CPLEX LP text format that HiGHS reads. */
function toLpFormat(costs: number[], penalties: Penalty[], rows: Row[], binaries: number): string {
  const number = (value: number) => {
    const rounded = Math.round(value * 1e7) / 1e7;
    return `${rounded < 0 ? '-' : '+'} ${Math.abs(rounded).toFixed(7).replace(/\.?0+$/, '')}`;
  };
  const term = (coef: number, variable: number) => `${number(coef)} x${variable}`;
  const bound = (value: number) => (value < 0 ? `-${Math.abs(value)}` : String(value));

  const objective = [
    ...costs.map((cost, i) => term(cost, i)),
    ...penalties.map(({ variable, cost }) => term(cost, variable))
  ].join(' ');

  const lines: string[] = [];
  for (const row of rows) {
    const left = row.vars.map((variable, i) => term(row.coefs[i], variable)).join(' ');
    const add = (sign: string, value: number) => lines.push(`c${lines.length}: ${left} ${sign} ${bound(value)}`);
    if (row.lower === row.upper) {
      add('=', row.lower);
      continue;
    }
    if (row.lower !== -Infinity) add('>=', row.lower);
    if (row.upper !== Infinity) add('<=', row.upper);
  }

  return [
    'Minimize',
    `obj: ${objective}`,
    'Subject To',
    ...lines,
    'Binary',
    Array.from({ length: binaries }, (_, i) => `x${i}`).join(' '),
    'End',
    ''
  ].join('\n');
}
