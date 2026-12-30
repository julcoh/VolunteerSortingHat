import type { InfeasibilityDiagnosis, InfeasibilityIssue, Settings, Shift, Volunteer } from '../../types';
import {
  activeBlockLimits,
  bindingFullCampBlocks,
  canWork,
  hasSubmittedPreferences,
  hoursBand,
  shiftsOverlap,
  shiftsSequential
} from '../dataModel';
import { formatHours } from '../dates';

/** Most people needed at one moment. */
export function maxConcurrentCapacity(shifts: Shift[]): number {
  const events = shifts.flatMap(shift => [
    { time: shift.startTime.getTime(), delta: shift.capacity },
    { time: shift.endTime.getTime(), delta: -shift.capacity }
  ]);
  // Ends before starts at equal timestamps: a shift finishing as another
  // begins does not need two people at once.
  events.sort((a, b) => a.time - b.time || a.delta - b.delta);
  let current = 0;
  let max = 0;
  for (const event of events) {
    current += event.delta;
    max = Math.max(max, current);
  }
  return max;
}

/** Work out, in plain terms, why no schedule can staff every shift. */
export function diagnoseInfeasibility(
  shifts: Shift[],
  volunteers: Volunteer[],
  settings: Settings
): InfeasibilityDiagnosis {
  const issues: InfeasibilityIssue[] = [];
  const people = volunteers.length;

  const shortHanded = shifts
    .map(shift => ({ shift, able: volunteers.filter(v => canWork(v, shift)).length }))
    .filter(({ shift, able }) => able < shift.capacity);
  if (shortHanded.length > 0) {
    issues.push({
      type: 'not_enough_able_people',
      description: shortHanded.slice(0, 5)
        .map(({ shift, able }) => `Shift ${shift.id} (${shift.role}) needs ${shift.capacity}, but only ${able} can work it.`)
        .join(' '),
      suggestion: 'Lower the capacity of those shifts, or check who is available and what skills they require.'
    });
  }

  const totalCapacity = shifts.reduce((sum, s) => sum + s.capacity, 0);
  if (totalCapacity > people * settings.maxShifts) {
    issues.push({
      type: 'capacity_excess',
      description: `There are ${totalCapacity} slots, but ${people} people at ${settings.maxShifts} shifts each only cover ${people * settings.maxShifts}.`,
      suggestion: 'Allow more shifts per person, reduce shift capacity, or add people.'
    });
  }

  const bands = volunteers.map(v => ({ volunteer: v, ...hoursBand(v, shifts, settings) }));
  const totalHours = shifts.reduce((sum, s) => sum + s.capacity * s.points, 0);
  const minNeeded = bands.reduce((sum, b) => sum + b.min, 0);
  const maxAllowed = bands.reduce((sum, b) => sum + b.max, 0);
  if (totalHours < minNeeded) {
    issues.push({
      type: 'hours_shortage',
      description: `The shifts add up to ${formatHours(totalHours)} hours, less than the ${formatHours(minNeeded)} everyone's minimum adds up to.`,
      suggestion: 'Lower the minimum hours per person.'
    });
  }
  if (totalHours > maxAllowed * 1.5) {
    issues.push({
      type: 'hours_excess',
      description: `The shifts add up to ${formatHours(totalHours)} hours, far more than the ${formatHours(maxAllowed)} people may be given.`,
      suggestion: 'Raise the maximum hours per person, or add people.'
    });
  }

  const concurrent = maxConcurrentCapacity(shifts);
  if (concurrent > people) {
    issues.push({
      type: 'concurrent_overlap',
      description: `At the busiest moment ${concurrent} people are needed at once, but there are only ${people}.`,
      suggestion: 'Stagger the shift times, or reduce the capacity of shifts that overlap.'
    });
  }

  if (settings.forbidBackToBack && shifts.length > 0) {
    const pairs = shifts.flatMap(a => shifts.filter(b => a !== b && shiftsSequential(a, b, settings.backToBackGap))).length;
    if ((pairs * 2) / shifts.length > 2) {
      issues.push({
        type: 'back_to_back_tight',
        description: 'Back-to-back shifts are forbidden, and many shifts here follow straight after another.',
        suggestion: 'Choose "Avoid" instead of "Never" for back-to-back shifts.'
      });
    }
  }

  const blocks = bindingFullCampBlocks(shifts, people, settings.blockRules);
  if (blocks.length > 0) {
    const mandatoryHours = blocks.reduce((sum, b) => sum + b.minHours, 0);
    const tightest = bands.reduce((low, b) => (b.max < low.max ? b : low));
    if (mandatoryHours > tightest.max + 0.001) {
      issues.push({
        type: 'block_hours_exceed_band',
        description:
          `The blocks everyone takes part in add up to at least ${formatHours(mandatoryHours)} hours, ` +
          `but ${tightest.volunteer.name} may be given at most ${formatHours(tightest.max)}.`,
        suggestion: 'Raise the maximum hours per person, or lower the hours on those shifts.'
      });
    }
    blocks.forEach((a, i) => {
      for (const b of blocks.slice(i + 1)) {
        if (a.shifts.some(sa => b.shifts.some(sb => !shiftsOverlap(sa, sb)))) continue;
        issues.push({
          type: 'block_conflict',
          description: `Every shift in "${a.name}" overlaps every shift in "${b.name}", but everyone must take one from both.`,
          suggestion: 'Move some shifts in one of these blocks to a different time.'
        });
      }
    });
    if (blocks.length > settings.maxShifts) {
      issues.push({
        type: 'block_count_exceeds_max_shifts',
        description: `Everyone takes part in ${blocks.length} blocks, but the maximum is ${settings.maxShifts} shifts per person.`,
        suggestion: `Raise the maximum shifts per person to at least ${blocks.length}.`
      });
    }
  }

  for (const { block, limit } of activeBlockLimits(shifts, settings.blockRules)) {
    if (people * limit >= block.capacity) continue;
    issues.push({
      type: 'block_limit_too_tight',
      description: `"${block.name}" has ${block.capacity} slots, but at most ${limit} each across ${people} people only covers ${people * limit}.`,
      suggestion: `Raise the limit for "${block.name}", or reduce the capacity of its shifts.`
    });
  }

  // People who submitted no preferences are outside the guarantee, so they can
  // never be the reason it fails.
  if (settings.guaranteeLevel > 0) {
    const stuck = volunteers.filter(hasSubmittedPreferences).filter(v =>
      !shifts.some(s => canWork(v, s) && (v.preferences.get(s.id) ?? Infinity) <= settings.guaranteeLevel)
    );
    if (stuck.length > 0) {
      issues.push({
        type: 'guarantee_impossible',
        description: `${stuck.length} people have no shift in their top ${settings.guaranteeLevel} that they can work.`,
        suggestion: 'Widen the preference guarantee.'
      });
    }
  }

  const summary = issues.length === 0
    ? 'No schedule can staff every shift. The rules may be too tight in combination: try a wider hours range, more shifts per person, or fewer block rules.'
    : 'No schedule can staff every shift.';
  return { summary, issues };
}
