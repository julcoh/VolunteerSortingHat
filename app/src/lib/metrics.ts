import type { Assignment, Settings, Shift, Volunteer } from '../types';
import { getSatisfactionWeight, hasSubmittedPreferences, hoursBand, rankOf, shiftsSequential } from './dataModel';

/** Everything the results page and the exports say about one person. */
export interface PersonResult {
  name: string;
  /** Their shifts, in time order. */
  shifts: Shift[];
  /** What each of those shifts was on their list; null when they never ranked it. */
  ranks: (number | null)[];
  assignedHours: number;
  preAssignedHours: number;
  /** Assigned plus already worked - the figure to compare people by. */
  totalHours: number;
  /** Average satisfaction per shift, 0-5. Null for people who ranked nothing. */
  satisfaction: number | null;
  bestRank: number | null;
}

export interface ScheduleMetrics {
  people: PersonResult[];
  slots: number;
  filledSlots: number;
  shiftsStaffed: number;
  /** Assignments by rank, only counting people who ranked something. */
  byRank: { rank: number; count: number }[];
  /** Assignments nobody asked for, among people who ranked something. */
  unranked: number;
  /** People who submitted preferences: the denominator for everything below. */
  ranked: number;
  gotFirstChoice: number;
  gotTopThree: number;
  /** People with at least one shift from anywhere on their list. */
  gotSomethingRanked: number;
  averageSatisfaction: number | null;
  lowestSatisfaction: number | null;
  leastHours: number;
  mostHours: number;
  averageHours: number;
  backToBack: number;
  outsideHours: { name: string; hours: number; min: number; max: number }[];
}

export function computeMetrics(
  shifts: Shift[],
  volunteers: Volunteer[],
  settings: Settings,
  assignments: Assignment[]
): ScheduleMetrics {
  const shiftById = new Map(shifts.map(s => [s.id, s]));
  const byPerson = new Map<string, Shift[]>();
  const headcount = new Map<string, number>();
  for (const { volunteerName, shiftId } of assignments) {
    const shift = shiftById.get(shiftId);
    if (!shift) continue;
    byPerson.set(volunteerName, [...(byPerson.get(volunteerName) ?? []), shift]);
    headcount.set(shiftId, (headcount.get(shiftId) ?? 0) + 1);
  }

  const rankCounts = new Map<number, number>();
  let unranked = 0;
  let backToBack = 0;
  const outsideHours: ScheduleMetrics['outsideHours'] = [];

  const people = volunteers.map((volunteer): PersonResult => {
    const mine = (byPerson.get(volunteer.name) ?? []).sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
    const ranks = mine.map(s => volunteer.preferences.get(s.id) ?? null);
    const scored = hasSubmittedPreferences(volunteer);
    if (scored) {
      for (const rank of ranks) {
        if (rank === null) unranked++;
        else rankCounts.set(rank, (rankCounts.get(rank) ?? 0) + 1);
      }
    }
    for (const a of mine) {
      for (const b of mine) if (a !== b && shiftsSequential(a, b, settings.backToBackGap)) backToBack++;
    }
    const assignedHours = mine.reduce((sum, s) => sum + s.points, 0);
    const band = hoursBand(volunteer, shifts, settings);
    if (assignedHours < band.min - 0.001 || assignedHours > band.max + 0.001) {
      outsideHours.push({ name: volunteer.name, hours: assignedHours, ...band });
    }
    const given = ranks.filter((r): r is number => r !== null);
    return {
      name: volunteer.name,
      shifts: mine,
      ranks,
      assignedHours,
      preAssignedHours: volunteer.preAssignedPoints,
      totalHours: assignedHours + volunteer.preAssignedPoints,
      satisfaction: scored && mine.length > 0
        ? mine.reduce((sum, s) => sum + getSatisfactionWeight(rankOf(volunteer, s.id)), 0) / mine.length
        : scored ? 0 : null,
      bestRank: given.length > 0 ? Math.min(...given) : null
    };
  });

  const scores = people.map(p => p.satisfaction).filter((s): s is number => s !== null);
  const hours = people.map(p => p.totalHours);
  const best = people.filter(p => p.satisfaction !== null).map(p => p.bestRank ?? Infinity);
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

  return {
    people,
    slots: shifts.reduce((sum, s) => sum + s.capacity, 0),
    filledSlots: shifts.reduce((sum, s) => sum + Math.min(s.capacity, headcount.get(s.id) ?? 0), 0),
    shiftsStaffed: shifts.filter(s => (headcount.get(s.id) ?? 0) >= s.capacity).length,
    byRank: [...rankCounts].map(([rank, count]) => ({ rank, count })).sort((a, b) => a.rank - b.rank),
    unranked,
    ranked: scores.length,
    gotFirstChoice: best.filter(r => r === 1).length,
    gotTopThree: best.filter(r => r <= 3).length,
    gotSomethingRanked: best.filter(r => r < Infinity).length,
    averageSatisfaction: scores.length > 0 ? mean(scores) : null,
    lowestSatisfaction: scores.length > 0 ? Math.min(...scores) : null,
    leastHours: hours.length > 0 ? Math.min(...hours) : 0,
    mostHours: hours.length > 0 ? Math.max(...hours) : 0,
    averageHours: hours.length > 0 ? mean(hours) : 0,
    backToBack,
    outsideHours
  };
}
