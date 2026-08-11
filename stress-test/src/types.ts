// The data model comes straight from the app, so the harness cannot drift
// away from what actually ships.
export type {
  Shift,
  Volunteer,
  Settings,
  Assignment,
  SolverResult
} from '../../app/src/types';

// Test-specific types

export interface ScenarioConfig {
  name: string;
  days: number;
  volunteers: number;
  eventShiftsPerDay: number;  // Beyond breakfast/dinner
  capacityRatio: number;  // Relative to volunteer needs
  prefsPerVolunteer: number;
  preAssignedPercent: number;  // % of volunteers with pre-assigned points
  preferenceCorrelation: 'random' | 'popular_shifts' | 'avoid_morning';
  forbidBackToBack: boolean;
  /**
   * Whether the hard-fill phase may relax points/shift limits to fill every
   * slot. Defaults to false, matching the app's own default. Set RELAX=1 to
   * force it on for every scenario (useful for comparing runs).
   */
  allowRelaxation?: boolean;
  description: string;
}

export interface TestResult {
  scenario: string;
  runNumber: number;
  seed: number;
  success: boolean;
  errorType?: string;
  errorMessage?: string;
  solveTimeMs: number;
  usedRelaxedConstraints?: string;

  // Quality metrics (only if successful)
  minSatisfactionPerShift?: number;
  maxSatisfactionPerShift?: number;
  avgSatisfactionPerShift?: number;
  stdDevSatisfaction?: number;
  pctGotTop1?: number;
  pctGotTop3?: number;
  shiftsFilledPct?: number;
  minPointsAssigned?: number;
  maxPointsAssigned?: number;
  avgPointsAssigned?: number;

  // Input characteristics
  numShifts: number;
  numVolunteers: number;
  totalCapacity: number;
  totalPointsNeeded: number;
}

export interface ScenarioSummary {
  scenario: string;
  totalRuns: number;
  successCount: number;
  successRate: number;
  avgSolveTimeMs: number;
  maxSolveTimeMs: number;

  // Success metrics (averaged over successful runs)
  avgMinSatisfaction?: number;
  avgPctGotTop1?: number;
  avgPctGotTop3?: number;

  // Failure analysis
  failuresByType: Record<string, number>;
  commonFailurePatterns: string[];
}

export interface FailedRun {
  scenario: string;
  runNumber: number;
  seed: number;
  errorType: string;
  errorMessage: string;
  inputSummary: {
    numShifts: number;
    numVolunteers: number;
    totalCapacity: number;
    totalPointsNeeded: number;
    avgPrefsPerVolunteer: number;
  };
}
