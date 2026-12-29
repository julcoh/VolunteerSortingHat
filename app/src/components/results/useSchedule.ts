import { useMemo } from 'react';
import { computeMetrics } from '../../lib/metrics';
import { ordinal } from '../../lib/placement';
import { validateSchedule } from '../../lib/scheduleValidation';
import { useAppStore } from '../../store/appStore';

/** The schedule as it stands, hand edits included, with everything worked out from it. */
export function useSchedule() {
  const shifts = useAppStore(s => s.shifts);
  const volunteers = useAppStore(s => s.volunteers);
  const settings = useAppStore(s => s.settings);
  const locked = useAppStore(s => s.locked);
  const result = useAppStore(s => s.solverResult);
  const manual = useAppStore(s => s.manualAssignments);

  return useMemo(() => {
    const assignments = manual ?? result?.assignments ?? [];
    const onShift = new Map<string, string[]>();
    for (const a of assignments) onShift.set(a.shiftId, [...(onShift.get(a.shiftId) ?? []), a.volunteerName]);
    for (const names of onShift.values()) names.sort((a, b) => a.localeCompare(b));
    const metrics = computeMetrics(shifts, volunteers, settings, assignments);
    const issues = validateSchedule({ shifts, volunteers, settings, assignments });
    return {
      shifts,
      volunteers,
      settings,
      assignments,
      result,
      metrics,
      issues,
      onShift,
      byName: new Map(volunteers.map(v => [v.name, v])),
      personResult: new Map(metrics.people.map(p => [p.name, p])),
      isPinned: (name: string, id: string) => locked.some(l => l.volunteerName === name && l.shiftId === id),
      pins: locked.length
    };
  }, [shifts, volunteers, settings, locked, result, manual]);
}

export type Schedule = ReturnType<typeof useSchedule>;

/** Something picked on the schedule: a person on a shift, or a shift to add to. */
export type Selection = { shiftId: string; name?: string };

/** How somebody ranked a shift, as a value to colour by and as short text. */
export function rankParts(schedule: Schedule, name: string, shiftId: string) {
  const person = schedule.byName.get(name);
  const rank = person?.preferences.get(shiftId);
  if (rank !== undefined) return { rank, rankText: ordinal(rank) };
  return person && person.preferences.size > 0 ? { rank: null, rankText: 'Not ranked' } : { rank: undefined, rankText: 'No prefs' };
}
