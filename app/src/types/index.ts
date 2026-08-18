// Core data types for the Shift Sorting Hat

export interface Shift {
  id: string;
  date: string;
  role: string;
  startTime: Date;
  endTime: Date;
  capacity: number;
  points: number;
  jotformLabel?: string;
  /**
   * Full-camp block this shift belongs to, if any.
   *
   * Shifts sharing a block name form a group everyone must take at least one
   * shift from - the "whole camp does a cleanup rotation" rule. Blank means
   * the shift is ordinary and nobody is obliged to take it.
   */
  block?: string;
}

export interface Volunteer {
  name: string;
  preAssignedPoints: number;  // Points already assigned outside this optimizer (default: 0)
  preferences: Map<string, number>;  // shiftId -> rank (1-5, lower is better)
}

/**
 * The two things a block can mean.
 *
 * 'full-camp' - everyone takes at least one shift from the block.
 * 'limit'     - nobody takes more than `max` shifts from it.
 *
 * They are mirror images: a floor under how many of a block's shifts one
 * person gets, or a ceiling on it.
 */
export type BlockRule =
  | { mode: 'full-camp' }
  | { mode: 'limit'; max: number };

export type BlockRules = Record<string, BlockRule>;

export interface SettingsRange {
  min: number;
  max: number;
  recommended: number;
}

export interface Settings {
  // Core settings (now in Advanced panel, auto-detected)
  minPoints: number;      // Minimum points each volunteer must work
  maxOver: number;        // Maximum points above minimum allowed
  maxShifts: number;      // Maximum number of shifts per volunteer
  forbidBackToBack: boolean;  // If true, back-to-back shifts are forbidden; if false, just penalized

  // Advanced settings (shown in collapsible section)
  backToBackGap: number;  // Hours between shifts to consider them "back-to-back" (default: 2)
  guaranteeLevel: number; // Everyone gets at least one shift from their top N preferences (0 = no guarantee)
  allowRelaxation: boolean; // If true, solver can relax constraints to fill all shifts; if false, fail instead

  // Auto-detected values (set by system, shown to user)
  detectedGuarantee: number;  // Best achievable guarantee level based on data
  detectedMinPoints: SettingsRange;
  detectedMaxOver: SettingsRange;
  detectedMaxShifts: SettingsRange;

  /**
   * What each named block means, keyed by block name. A block with no entry
   * uses the full-camp rule, which is what a Block column meant before the
   * rule was selectable.
   */
  blockRules: BlockRules;

  // Internal (not shown to user)
  seed: number;           // Random seed for tie-breaking
}

export interface Assignment {
  volunteerName: string;
  shiftId: string;
}

export interface InfeasibilityIssue {
  type: string;
  description: string;
  suggestion: string;
}

export interface InfeasibilityDiagnosis {
  summary: string;
  issues: InfeasibilityIssue[];
}

export interface SolverResult {
  status: 'optimal' | 'feasible' | 'infeasible' | 'error';
  phase: 1 | 2;
  assignments: Assignment[];
  message?: string;

  // Minimum average satisfaction per shift achieved by the egalitarian phase
  minAverageSatisfaction?: number;

  // How much of phase 1's fairness survived into the final schedule.
  // usedFloor < achievedFloor means filling every shift required giving up
  // some of the fairness the first phase had found.
  fairness?: {
    achievedFloor: number;
    usedFloor: number;
  };

  // The search ran out of time before it finished refining. The schedule is
  // valid, just not necessarily the best one available.
  timeLimited?: boolean;

  // Loosenings applied automatically to avoid failing outright. Always
  // surfaced in the UI - these must never be silent.
  autoAdjustments?: {
    maxOverIncrease?: number;      // extra points allowed above the minimum
    guaranteeLoweredTo?: number;   // guarantee level actually delivered
  };

  // Relaxation info (only present if constraints were relaxed in Phase 2)
  relaxation?: {
    level: 'relaxed-points' | 'minimal';
    minPointsMultiplier: number;  // 0.5 for relaxed-points, 0 for minimal
    maxShiftsMultiplier: number;  // 1.5 for relaxed-points, 2.0 for minimal
    originalMinPoints: number;    // The original target
    originalMaxShifts: number;    // The original limit
  };

  // Infeasibility diagnosis (only present when status is 'infeasible')
  infeasibilityDiagnosis?: InfeasibilityDiagnosis;
}

// For displaying results
export interface ShiftAssignment {
  shiftId: string;
  role: string;
  block?: string;
  capacity: number;
  points: number;
  volunteers: string[];
}

export interface VolunteerRoster {
  name: string;
  shifts: string[];
  /** Hours from shifts this run assigned - what appears on their roster. */
  totalPoints: number;
  /** Hours already worked outside this tool, carried through for reporting. */
  preAssignedPoints: number;
  /**
   * Assigned plus pre-assigned: what this person is on the hook for in total.
   * This is the figure the workload fairness guarantee actually bounds, so it
   * is the one to compare people by.
   */
  totalCommitment: number;
  rankHits: number[];  // count of shifts at each rank 1-5
}

export interface AuditData {
  volunteer: string;
  totalPoints: number;
  preAssignedPoints: number;
  totalCommitment: number;
  numShifts: number;
  rankHits: { [rank: number]: number };
  assignedShifts: string[];
}

// Input data parsed from files
export interface ParsedData {
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  errors: string[];
  warnings: string[];
}

// App state
export type AppStep = 'upload' | 'convert' | 'review' | 'solving' | 'results';
