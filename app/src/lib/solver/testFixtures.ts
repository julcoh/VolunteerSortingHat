import type { Shift, Volunteer, Settings } from '../../types';

/**
 * Helpers for building small, readable solver inputs in tests.
 */

export function makeShift(
  id: string,
  date: string,
  startHour: number,
  endHour: number,
  options: { capacity?: number; points?: number; role?: string; block?: string } = {}
): Shift {
  return {
    id,
    date,
    hasRealDate: true,
    role: options.role ?? `Role ${id}`,
    startTime: new Date(`${date}T${String(startHour).padStart(2, '0')}:00:00`),
    endTime: new Date(`${date}T${String(endHour).padStart(2, '0')}:00:00`),
    capacity: options.capacity ?? 1,
    points: options.points ?? 1,
    block: options.block
  };
}

export function makeVolunteer(
  name: string,
  preferences: Record<string, number>,
  preAssignedPoints = 0
): Volunteer {
  return {
    name,
    preAssignedPoints,
    preferences: new Map(Object.entries(preferences))
  };
}

export function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    minPoints: 2,
    maxOver: 2,
    maxShifts: 4,
    forbidBackToBack: false,
    evenShifts: true,
    backToBackGap: 2,
    guaranteeLevel: 3,
    detectedGuarantee: 3,
    detectedMinPoints: { min: 0, max: 10, recommended: 2 },
    detectedMaxOver: { min: 0, max: 5, recommended: 2 },
    detectedMaxShifts: { min: 1, max: 20, recommended: 4 },
    blockRules: {},
    seed: 12345,
    ...overrides
  };
}
