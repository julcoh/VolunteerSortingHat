import * as XLSX from 'xlsx';
import * as fs from 'fs';
import * as path from 'path';
import {
  DAY_ROSTER,
  EVENT_DAYS,
  SeededRandom,
  assertNoOvernightShifts,
  formatDate,
  formatTime,
  type PreferencePattern,
  type ShiftType
} from './campModel';

/**
 * Generates realistic camp input files across a grid of camp sizes and
 * workloads, in the exact .xlsx shape the app expects, so the same files can be
 * uploaded by hand or driven through the solver by benchmark.ts.
 *
 *   npm run generate --prefix stress-test
 */

const CAMPER_SIZES = [20, 40, 60, 80];
const HOURS_PER_PERSON = [6, 7, 8, 9];
const PATTERNS: PreferencePattern[] = ['mixed', 'spread', 'polarized'];

/**
 * Real camps to reproduce exactly, alongside the size/workload grid.
 * Named after what they are so their results are easy to find.
 */
const NAMED_CAMPS: { label: string; campers: number; totalHours: number }[] = [
  // the sample camp as it actually stands: 21 campers, ~150 hours of shifts to
  // fill across the 10-day run.
  { label: 'samplecamp', campers: 21, totalHours: 150 }
];
const PREFS_PER_VOLUNTEER = 5;   // matches the template's "rank your top 5"
const PRE_ASSIGNED_FRACTION = 0.1;

const OUTPUT_DIR = path.join(__dirname, '..', 'generated-inputs');

interface GeneratedShift {
  id: string;
  date: string;
  role: string;
  startHour: number;
  durationHours: number;
  capacity: number;
  points: number;
}

export interface CampSummary {
  file: string;
  campers: number;
  targetHoursPerPerson: number;
  pattern: PreferencePattern;
  seed: number;
  shifts: number;
  slots: number;
  totalPoints: number;
  totalHours: number;
  pointsPerPerson: number;
  hoursPerPerson: number;
  peakConcurrentSlots: number;
  slotsPerPerson: number;
  /** Share of all slots that sit in the 3 most-wanted roles. */
  topRoleShare: number;
  /** Mean number of volunteers ranking each shift, and the busiest shift. */
  avgDemandPerShift: number;
  maxDemandPerShift: number;
}

/**
 * Build a schedule worth roughly `targetPoints`, shaped like a real camp.
 *
 * Camp size drives how many people stand a given shift, not how many separate
 * shifts exist: a 20-person camp runs a handful of jobs a day with two people
 * on each, not eighty different one-person jobs. The sample camp template sits at
 * 50 shifts for 38 people - about 2.6 people per shift - and that ratio is what
 * this reproduces. Getting it wrong does not just look odd, it changes the
 * difficulty: dozens of capacity-1 shifts make the assignment far more tightly
 * constrained than any real camp would be.
 */
function buildSchedule(campers: number, targetPoints: number, rand: SeededRandom): GeneratedShift[] {
  const popularityOf = (role: string) =>
    DAY_ROSTER.find((t: ShiftType) => t.role === role)?.popularity ?? 0.5;

  const avgRosterPoints = DAY_ROSTER.reduce((sum, t) => sum + t.points, 0) / DAY_ROSTER.length;

  // Bigger camp, more people per shift - held inside a believable range.
  const targetCapacity = Math.min(5, Math.max(2, Math.round(campers / 20) + 1));
  const wantedShifts = Math.max(
    EVENT_DAYS,
    Math.min(EVENT_DAYS * DAY_ROSTER.length, Math.round(targetPoints / (avgRosterPoints * targetCapacity)))
  );

  // Spread the chosen shifts evenly over the days, taking the more essential
  // roles first so a thin schedule still looks like a working camp.
  const perDay = Math.max(1, Math.round(wantedShifts / EVENT_DAYS));
  const schedule: GeneratedShift[] = [];

  for (let day = 0; day < EVENT_DAYS && schedule.length < wantedShifts; day++) {
    // Rotate the starting point so different days keep different jobs.
    const offset = rand.int(0, DAY_ROSTER.length - 1);
    for (let k = 0; k < perDay && schedule.length < wantedShifts; k++) {
      const type = DAY_ROSTER[(offset + k) % DAY_ROSTER.length];
      schedule.push({
        id: '',
        date: formatDate(day),
        role: type.role,
        startHour: type.startHour,
        durationHours: type.durationHours,
        capacity: 1,
        points: type.points
      });
    }
  }

  const total = () => schedule.reduce((sum, s) => sum + s.capacity * s.points, 0);

  // Grow capacity - not shift count - until the schedule is worth what the camp
  // needs, favouring the popular roles so they are genuinely the bigger crews.
  let guard = 0;
  while (total() < targetPoints && guard++ < 50000) {
    const idx = rand.weightedIndex(schedule.map(s => popularityOf(s.role)));
    if (total() + schedule[idx].points > targetPoints + 0.5) {
      const fits = schedule.findIndex(s => total() + s.points <= targetPoints + 0.5);
      if (fits === -1) break;
      schedule[fits].capacity += 1;
    } else {
      schedule[idx].capacity += 1;
    }
  }

  // Trim back if the last additions overshot.
  guard = 0;
  while (total() > targetPoints + 0.5 && guard++ < 50000) {
    const trimmable = schedule.findIndex(s => s.capacity > 1);
    if (trimmable === -1) break;
    schedule[trimmable].capacity -= 1;
  }

  // Stable IDs, ordered by day then time.
  schedule.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.startHour - b.startHour));
  schedule.forEach((s, i) => { s.id = String(i + 1); });

  return schedule;
}

function peakConcurrency(shifts: GeneratedShift[]): number {
  const events: { t: number; delta: number }[] = [];
  for (const s of shifts) {
    const start = new Date(`${s.date}T00:00:00`).getTime() + s.startHour * 3600000;
    events.push({ t: start, delta: s.capacity });
    events.push({ t: start + s.durationHours * 3600000, delta: -s.capacity });
  }
  events.sort((a, b) => a.t - b.t || a.delta - b.delta);
  let current = 0;
  let max = 0;
  for (const e of events) {
    current += e.delta;
    max = Math.max(max, current);
  }
  return max;
}

function preferenceWeights(shifts: GeneratedShift[], pattern: PreferencePattern): number[] {
  const popularityOf = (role: string) =>
    DAY_ROSTER.find(t => t.role === role)?.popularity ?? 0.5;

  return shifts.map(s => {
    const p = popularityOf(s.role);
    switch (pattern) {
      case 'spread': return 1;
      case 'polarized': return Math.pow(p, 4);
      case 'mixed':
      default: return p;
    }
  });
}

function generateCamp(
  campers: number,
  hoursPerPerson: number,
  pattern: PreferencePattern,
  seed: number,
  options: { label?: string; totalHours?: number } = {}
): { summary: CampSummary; workbook: XLSX.WorkBook } {
  const rand = new SeededRandom(seed);

  // Points and hours are close but not equal - short unpleasant chores are
  // weighted above their clock time. When a camp is specified by total HOURS,
  // build once to measure the ratio, then rebuild against a corrected points
  // target so the hours land where they were asked to.
  let targetPoints = options.totalHours ?? campers * hoursPerPerson;
  if (options.totalHours !== undefined) {
    const probe = buildSchedule(campers, options.totalHours, new SeededRandom(seed));
    const probeHours = probe.reduce((sum, s) => sum + s.capacity * s.durationHours, 0);
    const probePoints = probe.reduce((sum, s) => sum + s.capacity * s.points, 0);
    if (probeHours > 0) targetPoints = options.totalHours * (probePoints / probeHours);
  }

  const shifts = buildSchedule(campers, targetPoints, rand);

  const shiftRows = shifts.map(s => ({
    ShiftID: s.id,
    Date: s.date,
    Role: s.role,
    StartTime: formatTime(s.startHour),
    EndTime: formatTime(s.startHour + s.durationHours),
    Capacity: s.capacity,
    Hours: s.points
  }));

  // Volunteer preferences, drawn without replacement from the weighted pool.
  const weights = preferenceWeights(shifts, pattern);
  const demand = new Map<string, number>();
  const prefRows: Record<string, string | number>[] = [];

  for (let v = 0; v < campers; v++) {
    const row: Record<string, string | number> = {
      Volunteer: `Camper ${String(v + 1).padStart(2, '0')}`,
      PreAssignedHours: rand.next() < PRE_ASSIGNED_FRACTION ? rand.int(1, 2) : 0
    };

    const pool = shifts.map((s, i) => ({ id: s.id, w: weights[i] }));
    for (let rank = 1; rank <= Math.min(PREFS_PER_VOLUNTEER, pool.length); rank++) {
      const idx = rand.weightedIndex(pool.map(p => p.w));
      const picked = pool.splice(idx, 1)[0];
      row[picked.id] = rank;
      demand.set(picked.id, (demand.get(picked.id) ?? 0) + 1);
    }
    prefRows.push(row);
  }

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(shiftRows), 'Shifts');
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.json_to_sheet(prefRows, {
      header: ['Volunteer', 'PreAssignedHours', ...shifts.map(s => s.id)]
    }),
    'Prefs'
  );

  const totalPoints = shifts.reduce((sum, s) => sum + s.capacity * s.points, 0);
  const totalHours = shifts.reduce((sum, s) => sum + s.capacity * s.durationHours, 0);
  const slots = shifts.reduce((sum, s) => sum + s.capacity, 0);

  const topRoles = [...DAY_ROSTER].sort((a, b) => b.popularity - a.popularity).slice(0, 3).map(t => t.role);
  const topRoleSlots = shifts.filter(s => topRoles.includes(s.role)).reduce((sum, s) => sum + s.capacity, 0);

  const demandValues = shifts.map(s => demand.get(s.id) ?? 0);

  const file = options.label
    ? `camp_${options.label}_${pattern}_s${seed}.xlsx`
    : `camp_${campers}p_${hoursPerPerson}h_${pattern}_s${seed}.xlsx`;

  return {
    workbook,
    summary: {
      file,
      campers,
      targetHoursPerPerson: hoursPerPerson,
      pattern,
      seed,
      shifts: shifts.length,
      slots,
      totalPoints: Number(totalPoints.toFixed(1)),
      totalHours: Number(totalHours.toFixed(1)),
      pointsPerPerson: Number((totalPoints / campers).toFixed(2)),
      hoursPerPerson: Number((totalHours / campers).toFixed(2)),
      peakConcurrentSlots: peakConcurrency(shifts),
      slotsPerPerson: Number((slots / campers).toFixed(2)),
      topRoleShare: Number((topRoleSlots / slots).toFixed(3)),
      avgDemandPerShift: Number((demandValues.reduce((a, b) => a + b, 0) / shifts.length).toFixed(2)),
      maxDemandPerShift: Math.max(...demandValues)
    }
  };
}

function main() {
  assertNoOvernightShifts();
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const summaries: CampSummary[] = [];
  let seed = 1000;

  for (const campers of CAMPER_SIZES) {
    for (const hours of HOURS_PER_PERSON) {
      for (const pattern of PATTERNS) {
        seed += 7;
        const { summary, workbook } = generateCamp(campers, hours, pattern, seed);
        XLSX.writeFile(workbook, path.join(OUTPUT_DIR, summary.file));
        summaries.push(summary);
        console.log(
          `${summary.file.padEnd(40)} ${String(summary.shifts).padStart(3)} shifts, ` +
          `${String(summary.slots).padStart(3)} slots, ` +
          `${(summary.slots / summary.shifts).toFixed(1)} per shift, ` +
          `${summary.pointsPerPerson} pts/person, ${summary.hoursPerPerson} h/person`
        );
      }
    }
  }

  for (const camp of NAMED_CAMPS) {
    for (const pattern of PATTERNS) {
      seed += 7;
      const { summary, workbook } = generateCamp(
        camp.campers,
        camp.totalHours / camp.campers,
        pattern,
        seed,
        { label: camp.label, totalHours: camp.totalHours }
      );
      XLSX.writeFile(workbook, path.join(OUTPUT_DIR, summary.file));
      summaries.push(summary);
      console.log(
        `${summary.file.padEnd(40)} ${String(summary.shifts).padStart(3)} shifts, ` +
        `${String(summary.slots).padStart(3)} slots, ` +
        `${(summary.slots / summary.shifts).toFixed(1)} per shift, ` +
        `${summary.totalHours} total hours, ${summary.hoursPerPerson} h/person`
      );
    }
  }

  fs.writeFileSync(
    path.join(OUTPUT_DIR, 'manifest.json'),
    JSON.stringify({ generated: new Date().toISOString(), camps: summaries }, null, 2)
  );

  console.log(`\n${summaries.length} input files written to ${OUTPUT_DIR}`);
}

main();
