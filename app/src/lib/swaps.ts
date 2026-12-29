import type { Assignment, Settings, Shift, Volunteer } from '../types';
import { getSatisfactionWeight, rankOf } from './dataModel';
import { validateSchedule } from './scheduleValidation';

export interface SwapSuggestion {
  /** What the person gives away, and who takes it. */
  give: Assignment;
  /** What they get in return, and from whom. */
  take: Assignment;
  /** How much better off each side is, in satisfaction points. */
  gain: number;
  otherGain: number;
}

/**
 * One-for-one swaps of this shift that leave someone better off without
 * breaking anything.
 *
 * Swaps the other person also gains from come first, then those that cost them
 * least. Anything that would add a problem to the schedule is left out.
 */
export function suggestSwaps(
  name: string,
  shiftId: string,
  shifts: Shift[],
  volunteers: Volunteer[],
  settings: Settings,
  assignments: Assignment[],
  limit = 3
): SwapSuggestion[] {
  const person = volunteers.find(v => v.name === name);
  if (!person) return [];
  const byName = new Map(volunteers.map(v => [v.name, v]));
  const worth = (v: Volunteer, id: string) => getSatisfactionWeight(rankOf(v, id));
  const mine = assignments.filter(a => a.volunteerName === name && a.shiftId === shiftId);
  const has = new Set(assignments.map(a => `${a.volunteerName}\n${a.shiftId}`));

  const options = mine.flatMap(give => assignments.flatMap((take): SwapSuggestion[] => {
    const other = byName.get(take.volunteerName);
    if (!other || other === person || take.shiftId === give.shiftId) return [];
    if (has.has(`${name}\n${take.shiftId}`) || has.has(`${other.name}\n${give.shiftId}`)) return [];
    const gain = worth(person, take.shiftId) - worth(person, give.shiftId);
    const otherGain = worth(other, give.shiftId) - worth(other, take.shiftId);
    // Making one person happy at the same cost to another is not worth asking for.
    if (gain <= 0 || gain + otherGain <= 0) return [];
    return [{ give, take, gain, otherGain }];
  }));
  options.sort((a, b) => Math.min(0, b.otherGain) - Math.min(0, a.otherGain) || b.gain + b.otherGain - a.gain - a.otherGain);

  const problemsNow = validateSchedule({ shifts, volunteers, settings, assignments }).length;
  const good: SwapSuggestion[] = [];
  // Checking a swap means checking the whole schedule, so only the best are tried.
  for (const option of options.slice(0, 60)) {
    const swapped = assignments.map(a =>
      a === option.give ? { ...a, volunteerName: option.take.volunteerName }
        : a === option.take ? { ...a, volunteerName: name } : a
    );
    if (validateSchedule({ shifts, volunteers, settings, assignments: swapped }).length > problemsNow) continue;
    good.push(option);
    if (good.length === limit) break;
  }
  return good;
}
