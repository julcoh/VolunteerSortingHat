// Core data types for the Shift Sorting Hat

export interface Shift {
  id: string;
  date: string;
  role: string;
  startTime: Date;
  endTime: Date;
  capacity: number;
  points: number;
  /** The wording a sign-up form used for this shift, when the file carries it. */
  formLabel?: string;
  /** True when `startTime` is a real calendar date rather than "Friday" or "Day 2". */
  hasRealDate?: boolean;
  /** Skills somebody must have to take this shift. Empty or missing = anyone. */
  requires?: string[];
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
  preferences: Map<string, number>;  // shiftId -> rank (1 is best)
  /** Shifts this person has said they cannot do. */
  unavailable?: Set<string>;
  /** Cannot work anything starting before this moment. */
  arrives?: Date;
  /** Cannot work anything ending after this moment. */
  leaves?: Date;
  /** What they are qualified for, matched against a shift's `requires`. */
  skills?: string[];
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

  /** Keep the number of shifts each person gets close to the typical number. */
  evenShifts: boolean;

  // Advanced settings (shown in collapsible section)
  backToBackGap: number;  // Hours between shifts to consider them "back-to-back" (default: 2)
  guaranteeLevel: number; // Everyone gets at least one shift from their top N preferences (0 = no guarantee)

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

/**
 * Rules that had to give way because no schedule could staff every shift with
 * them in force. Always shown to the user - these must never be silent.
 */
export interface AutoAdjustments {
  /** Extra hours allowed above each person's maximum. */
  maxOverIncrease?: number;
  /** The guarantee actually delivered; 0 means none. */
  guaranteeLoweredTo?: number;
  /** Share of the minimum hours that was enforced: 0.5 is half, 0 is none. */
  minHoursFactor?: number;
  /** The shift cap that was enforced. */
  maxShiftsRaisedTo?: number;
}

export interface SolverResult {
  status: 'optimal' | 'feasible' | 'infeasible' | 'error';
  assignments: Assignment[];
  /** Names this run of the sorter, so files made from it can be told from any other. */
  runId?: string;
  message?: string;

  /** Fairness: the worst-off person averages at least this score per shift. */
  minAverageSatisfaction?: number;

  /**
   * The search ran out of time before it finished refining. The schedule is
   * valid, just not necessarily the best one available.
   */
  timeLimited?: boolean;

  autoAdjustments?: AutoAdjustments;

  // Only present when status is 'infeasible'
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
}

/** What a saved event file holds beyond the shifts and people. */
export interface SavedWork {
  settings: Partial<Settings>;
  schedule: {
    result: SolverResult;
    manual: Assignment[] | null;
    locked: Assignment[];
    stale: boolean;
    /** Compared with the data as opened, to notice changes made in Excel. */
    check: string;
  } | null;
}

// Input data parsed from files
export interface ParsedData {
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  errors: string[];
  warnings: string[];
  /** Present when the file was saved from here. */
  saved?: SavedWork;
}

// App state
export type AppStep = 'upload' | 'convert' | 'review' | 'solving' | 'results';
