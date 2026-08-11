import * as fs from 'fs';
import * as path from 'path';
import { parseExcelFile } from '../../app/src/lib/parser/excelParser';
import { detectOptimalSettings } from '../../app/src/lib/solver/feasibilityChecker';
import { solveShiftAssignment, getSatisfactionWeight } from '../../app/src/lib/solver/shiftSolver';
import { loadHighs } from '../../app/src/lib/solver/loadHighs.node';
import type { Shift, Volunteer, Settings, SolverResult } from './types';

/**
 * Drives generated camp files through the full app path: the app's parser, the
 * app's settings auto-detection, and the app's solver. Reports the quality
 * measures that matter for fairness rather than just success/failure.
 *
 *   npm run bench --prefix stress-test               # representative subset
 *   npm run bench --prefix stress-test -- --all      # all 48 files
 *   npm run bench --prefix stress-test -- --tag after
 */

const INPUT_DIR = path.join(__dirname, '..', 'generated-inputs');
const RESULTS_DIR = path.join(__dirname, '..', 'benchmark-results');

/** Spans every camp size, every workload and all three preference patterns. */
const SUBSET = [
  'camp_samplecamp_mixed_s1343.xlsx',
  'camp_samplecamp_polarized_s1357.xlsx',
  'camp_20p_6h_mixed_s1007.xlsx',
  'camp_40p_9h_spread_s1161.xlsx',
  'camp_40p_7h_polarized_s1126.xlsx',
  'camp_60p_8h_spread_s1224.xlsx',
  'camp_80p_6h_mixed_s1259.xlsx',
  'camp_80p_9h_polarized_s1336.xlsx'
];

interface BenchmarkRow {
  file: string;
  campers: number;
  shifts: number;
  slots: number;
  guaranteeLevel: number;
  minPoints: number;
  maxOver: number;
  maxShifts: number;
  status: string;
  phase: number;
  message: string;
  solveMs: number;
  relaxation?: string;
  fairnessAchieved?: number;
  fairnessUsed?: number;
  autoAdjust?: string;

  // Fairness measures
  slotsFilledPct?: number;
  worstAvgSatisfaction?: number;    // the max-min objective's actual value
  medianAvgSatisfaction?: number;
  pctWithNoTopFive?: number;        // guarantee failures
  pctGotTopOne?: number;
  pctGotTopThree?: number;
  minHoursAssigned?: number;
  maxHoursAssigned?: number;
  /** Spread in hours the solver handed out - widened by pre-assigned hours. */
  assignedHoursSpread?: number;
  /** Spread in total commitment. This is what the workload band guarantees. */
  commitmentSpread?: number;
}

/**
 * Deliberately imported rather than reimplemented: a local copy of the scoring
 * curve is exactly how the old stress harness ended up measuring a different
 * model than the one that shipped.
 */
function satisfactionWeight(rank: number | undefined): number {
  return getSatisfactionWeight(rank ?? Infinity);
}

function analyse(
  result: SolverResult,
  shifts: Shift[],
  volunteers: Volunteer[]
): Partial<BenchmarkRow> {
  const shiftById = new Map(shifts.map(s => [s.id, s]));
  const assigned = new Map<string, string[]>();
  for (const a of result.assignments) {
    assigned.set(a.volunteerName, [...(assigned.get(a.volunteerName) ?? []), a.shiftId]);
  }

  const filled = new Map<string, number>();
  for (const a of result.assignments) {
    filled.set(a.shiftId, (filled.get(a.shiftId) ?? 0) + 1);
  }
  const totalSlots = shifts.reduce((sum, s) => sum + s.capacity, 0);
  const filledSlots = shifts.reduce((sum, s) => sum + Math.min(filled.get(s.id) ?? 0, s.capacity), 0);

  const avgSatisfactions: number[] = [];
  const hoursAssigned: number[] = [];
  const totalCommitment: number[] = [];
  let noTopFive = 0;
  let gotTopOne = 0;
  let gotTopThree = 0;

  for (const v of volunteers) {
    const mine = assigned.get(v.name) ?? [];
    const ranks = mine.map(id => v.preferences.get(id));
    const weights = ranks.map(satisfactionWeight);

    avgSatisfactions.push(mine.length ? weights.reduce((a, b) => a + b, 0) / mine.length : 0);

    // Hours the solver handed this person, and what they are carrying in
    // total. The workload band is enforced on the total - pre-assigned hours
    // shift each person's band down - so the spread in assigned hours alone
    // always looks wider than the guarantee actually is.
    const given = mine.reduce((sum, id) => sum + (shiftById.get(id)?.points ?? 0), 0);
    hoursAssigned.push(given);
    totalCommitment.push(given + v.preAssignedPoints);

    const best = ranks.reduce<number>((lo, r) => (r !== undefined && r < lo ? r : lo), Infinity);
    if (best > 5) noTopFive++;
    if (best === 1) gotTopOne++;
    if (best <= 3) gotTopThree++;
  }

  const sorted = [...avgSatisfactions].sort((a, b) => a - b);
  const median = sorted.length
    ? sorted[Math.floor(sorted.length / 2)]
    : 0;

  const round = (n: number) => Number(n.toFixed(2));

  return {
    slotsFilledPct: round((filledSlots / totalSlots) * 100),
    worstAvgSatisfaction: round(Math.min(...avgSatisfactions)),
    medianAvgSatisfaction: round(median),
    pctWithNoTopFive: round((noTopFive / volunteers.length) * 100),
    pctGotTopOne: round((gotTopOne / volunteers.length) * 100),
    pctGotTopThree: round((gotTopThree / volunteers.length) * 100),
    minHoursAssigned: round(Math.min(...hoursAssigned)),
    maxHoursAssigned: round(Math.max(...hoursAssigned)),
    assignedHoursSpread: round(Math.max(...hoursAssigned) - Math.min(...hoursAssigned)),
    // The one that measures the actual fairness guarantee.
    commitmentSpread: round(Math.max(...totalCommitment) - Math.min(...totalCommitment))
  };
}

async function runFile(file: string): Promise<BenchmarkRow> {
  const buffer = fs.readFileSync(path.join(INPUT_DIR, file));
  const parsed = parseExcelFile(
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  );

  if (parsed.errors.length > 0) {
    throw new Error(`${file}: ${parsed.errors.join('; ')}`);
  }

  // Mirror the Review screen's blocking validation. Without this the harness
  // will happily solve input the app would reject - e.g. a shift whose end
  // time precedes its start, where overlap detection silently stops working.
  const inverted = parsed.shifts.filter(s => s.endTime <= s.startTime);
  if (inverted.length > 0) {
    throw new Error(
      `${file}: ${inverted.length} shift(s) end before they start ` +
      `(${inverted.slice(0, 3).map(s => s.id).join(', ')}) - the app would refuse this file`
    );
  }

  // Mirror what the app's store does after a successful parse.
  const detected = detectOptimalSettings(parsed.volunteers, parsed.shifts);
  const settings: Settings = {
    ...parsed.settings,
    minPoints: detected.minPoints,
    maxOver: detected.maxOver,
    maxShifts: detected.maxShifts,
    guaranteeLevel: detected.guaranteeLevel,
    detectedGuarantee: detected.guaranteeLevel,
    detectedMinPoints: detected.minPointsRange,
    detectedMaxOver: detected.maxOverRange,
    detectedMaxShifts: detected.maxShiftsRange,
    seed: 4242
  };

  const start = Date.now();
  const highs = await loadHighs();
  const result = await solveShiftAssignment({
    shifts: parsed.shifts,
    volunteers: parsed.volunteers,
    settings,
    highs
  });
  const solveMs = Date.now() - start;

  const row: BenchmarkRow = {
    file,
    campers: parsed.volunteers.length,
    shifts: parsed.shifts.length,
    slots: parsed.shifts.reduce((sum, s) => sum + s.capacity, 0),
    guaranteeLevel: settings.guaranteeLevel,
    minPoints: settings.minPoints,
    maxOver: settings.maxOver,
    maxShifts: settings.maxShifts,
    status: result.status,
    phase: result.phase,
    message: result.message ?? '',
    solveMs,
    relaxation: result.relaxation?.level,
    fairnessAchieved: result.fairness?.achievedFloor ?? result.minAverageSatisfaction,
    fairnessUsed: result.fairness?.usedFloor,
    autoAdjust: result.autoAdjustments
      ? [
          result.autoAdjustments.maxOverIncrease !== undefined
            ? `+${result.autoAdjustments.maxOverIncrease}pts`
            : null,
          result.autoAdjustments.guaranteeLoweredTo !== undefined
            ? `guar->${result.autoAdjustments.guaranteeLoweredTo}`
            : null
        ].filter(Boolean).join(' ')
      : undefined
  };

  if (result.assignments.length > 0) {
    Object.assign(row, analyse(result, parsed.shifts, parsed.volunteers));
  }

  return row;
}

function toMarkdown(rows: BenchmarkRow[], tag: string): string {
  const lines: string[] = [];
  lines.push(`# Camp Benchmark - ${tag}`);
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Files: ${rows.length}`);
  lines.push('');

  const solved = rows.filter(r => r.status === 'optimal' || r.status === 'feasible');
  lines.push(`- Solved: ${solved.length}/${rows.length}`);
  if (solved.length) {
    const mean = (pick: (r: BenchmarkRow) => number | undefined) =>
      (solved.reduce((sum, r) => sum + (pick(r) ?? 0), 0) / solved.length).toFixed(2);
    lines.push(`- Mean worst-off satisfaction: ${mean(r => r.worstAvgSatisfaction)} / 5`);
    lines.push(`- Mean % with no top-5 shift: ${mean(r => r.pctWithNoTopFive)}%`);
    lines.push(`- Mean % who got their #1: ${mean(r => r.pctGotTopOne)}%`);
    lines.push(`- Mean slots filled: ${mean(r => r.slotsFilledPct)}%`);
    const worstCommitment = Math.max(...solved.map(r => r.commitmentSpread ?? 0));
    const allowed = Math.max(...solved.map(r => r.maxOver));
    lines.push(
      `- Workload spread (total commitment): mean ${mean(r => r.commitmentSpread)}, ` +
      `worst ${worstCommitment.toFixed(2)} against an allowed band of ${allowed}`
    );
    lines.push(
      `- Workload spread (assigned hours only, widened by pre-assigned hours): ` +
      `mean ${mean(r => r.assignedHoursSpread)}`
    );
  }
  lines.push('');

  lines.push('| File | Campers | Guar. | Status | Ph | Filled % | Worst avg sat | Median avg sat | No top-5 % | Got #1 % | Commitment spread | Assigned spread | Fairness kept | Adjusted | Time (ms) |');
  lines.push('|------|---------|-------|--------|----|----------|---------------|----------------|------------|----------|-------------------|-----------------|---------------|----------|-----------|');
  for (const r of rows) {
    const status = r.relaxation ? `${r.status} (${r.relaxation})` : r.status;
    const cell = (v: number | undefined) => (v === undefined ? '-' : String(v));
    const fairness = r.fairnessAchieved === undefined
      ? '-'
      : r.fairnessUsed === undefined
        ? `${r.fairnessAchieved.toFixed(2)} (phase 1)`
        : `${r.fairnessUsed.toFixed(2)} of ${r.fairnessAchieved.toFixed(2)}`;
    lines.push(
      `| ${r.file.replace('camp_', '').replace('.xlsx', '')} | ${r.campers} | top ${r.guaranteeLevel} | ${status} | ${r.phase} | ` +
      `${cell(r.slotsFilledPct)} | ${cell(r.worstAvgSatisfaction)} | ${cell(r.medianAvgSatisfaction)} | ` +
      `${cell(r.pctWithNoTopFive)} | ${cell(r.pctGotTopOne)} | ${cell(r.commitmentSpread)} | ${cell(r.assignedHoursSpread)} | ${fairness} | ` +
      `${r.autoAdjust ?? 'no'} | ${r.solveMs} |`
    );
  }

  const failures = rows.filter(r => r.status !== 'optimal' && r.status !== 'feasible');
  if (failures.length) {
    lines.push('');
    lines.push('## Failures');
    for (const f of failures) {
      lines.push(`- **${f.file}** (${f.status}): ${f.message}`);
    }
  }

  return lines.join('\n');
}

async function main() {
  const all = process.argv.includes('--all');
  const tagIndex = process.argv.indexOf('--tag');
  const tag = tagIndex >= 0 ? process.argv[tagIndex + 1] : 'baseline';

  const files = process.env.BENCH_FILES
    ? process.env.BENCH_FILES.split(',')
    : all
      ? fs.readdirSync(INPUT_DIR).filter(f => f.endsWith('.xlsx')).sort()
      : SUBSET;

  console.log(`Benchmarking ${files.length} file(s) [${tag}]\n`);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  const rows: BenchmarkRow[] = [];
  for (const file of files) {
    process.stdout.write(`  ${file.padEnd(40)}`);
    try {
      const row = await runFile(file);
      rows.push(row);
      console.log(
        `${row.status.padEnd(11)} worst=${row.worstAvgSatisfaction ?? '-'} ` +
        `noTop5=${row.pctWithNoTopFive ?? '-'}% ${row.solveMs}ms`
      );
    } catch (error) {
      console.log(`ERROR ${error instanceof Error ? error.message : String(error)}`);
      rows.push({
        file, campers: 0, shifts: 0, slots: 0, guaranteeLevel: 0, minPoints: 0, maxOver: 0,
        maxShifts: 0, status: 'exception', phase: 0,
        message: error instanceof Error ? error.message : String(error), solveMs: 0
      });
    }
  }

  const suffix = all ? 'full' : 'subset';
  fs.writeFileSync(path.join(RESULTS_DIR, `${tag}-${suffix}.json`), JSON.stringify(rows, null, 2));
  fs.writeFileSync(path.join(RESULTS_DIR, `${tag}-${suffix}.md`), toMarkdown(rows, `${tag} (${suffix})`));
  console.log(`\nWritten to benchmark-results/${tag}-${suffix}.md`);
}

main().catch(err => { console.error(err); process.exit(1); });
