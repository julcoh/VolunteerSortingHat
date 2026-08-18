import { create } from 'zustand';
import type {
  Shift,
  Volunteer,
  Settings,
  SolverResult,
  AppStep,
  Assignment,
  ShiftAssignment,
  VolunteerRoster,
  AuditData
} from '../types';
import { sameAssignments } from '../lib/scheduleValidation';
import { detectOptimalSettings } from '../lib/solver/feasibilityChecker';

interface AppState {
  // Dark mode
  darkMode: boolean;
  setDarkMode: (dark: boolean) => void;
  toggleDarkMode: () => void;

  // Current step in the workflow
  step: AppStep;
  setStep: (step: AppStep) => void;

  // Parsed input data
  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  parseErrors: string[];
  parseWarnings: string[];

  // Set parsed data
  setData: (data: {
    shifts: Shift[];
    volunteers: Volunteer[];
    settings: Settings;
    errors: string[];
    warnings: string[];
  }) => void;

  // Update settings (for user adjustments on Review page)
  updateSettings: (updates: Partial<Settings>) => void;

  // Update individual volunteers (for editable table)
  updateVolunteer: (name: string, updates: Partial<Pick<Volunteer, 'preAssignedPoints'>>) => void;

  // Update individual shifts (for editable table)
  updateShift: (id: string, updates: Partial<Pick<Shift, 'capacity' | 'points'>>) => void;

  // Clear data
  clearData: () => void;

  // Solver state
  solverStatus: 'idle' | 'running' | 'complete' | 'error';
  solverProgress: (string | { message: string; phase?: number; phaseLabel?: string; progress?: number })[];
  solverResult: SolverResult | null;

  setSolverStatus: (status: 'idle' | 'running' | 'complete' | 'error') => void;
  addSolverProgress: (message: string | { message: string; phase?: number; phaseLabel?: string; progress?: number }) => void;
  clearSolverProgress: () => void;
  setSolverResult: (result: SolverResult | null) => void;

  /**
   * Hand edits made on the results page. Null means "untouched - use exactly
   * what the optimizer returned". Once set, this is the schedule everything
   * downstream reads: the tables, the metrics and every export.
   */
  manualAssignments: Assignment[] | null;
  /** The schedule as displayed - hand edits if any, otherwise the solver's. */
  getAssignments: () => Assignment[];
  moveAssignment: (volunteerName: string, fromShiftId: string, toShiftId: string) => void;
  removeAssignment: (volunteerName: string, shiftId: string) => void;
  addAssignment: (volunteerName: string, shiftId: string) => void;
  resetAssignments: () => void;
  hasManualEdits: () => boolean;

  // Stops the running solve. Null when nothing is running.
  cancelSolve: (() => void) | null;
  setCancelSolve: (cancel: (() => void) | null) => void;

  // Computed results
  getShiftAssignments: () => ShiftAssignment[];
  getVolunteerRosters: () => VolunteerRoster[];
  getAuditData: () => AuditData[];
}

const defaultSettings: Settings = {
  minPoints: 6,
  maxOver: 2,
  maxShifts: 10,
  forbidBackToBack: false,
  backToBackGap: 2,
  guaranteeLevel: 0,
  allowRelaxation: false,
  detectedGuarantee: 0,
  detectedMinPoints: { min: 0, max: 10, recommended: 6 },
  detectedMaxOver: { min: 0, max: 5, recommended: 2 },
  detectedMaxShifts: { min: 1, max: 20, recommended: 10 },
  groupLimits: {},
  seed: Math.floor(Math.random() * 1000000)
};

// Initialize dark mode from localStorage (default: light mode)
const getInitialDarkMode = (): boolean => {
  if (typeof window !== 'undefined') {
    const stored = localStorage.getItem('darkMode');
    if (stored !== null) {
      return stored === 'true';
    }
  }
  return false; // Default to light mode
};

export const useAppStore = create<AppState>((set, get) => ({
  darkMode: getInitialDarkMode(),
  setDarkMode: (dark) => {
    localStorage.setItem('darkMode', String(dark));
    set({ darkMode: dark });
  },
  toggleDarkMode: () => {
    const newValue = !get().darkMode;
    localStorage.setItem('darkMode', String(newValue));
    set({ darkMode: newValue });
  },

  step: 'upload',
  setStep: (step) => set({ step }),

  shifts: [],
  volunteers: [],
  settings: defaultSettings,
  parseErrors: [],
  parseWarnings: [],

  setData: (data) => {
    // Auto-detect optimal settings based on the data
    let settings = { ...data.settings };

    if (data.shifts.length > 0 && data.volunteers.length > 0) {
      const detected = detectOptimalSettings(data.volunteers, data.shifts);

      settings = {
        ...settings,
        // Apply detected values as defaults
        minPoints: detected.minPoints,
        maxOver: detected.maxOver,
        maxShifts: detected.maxShifts,
        guaranteeLevel: detected.guaranteeLevel,
        // Store detected ranges for UI
        detectedGuarantee: detected.guaranteeLevel,
        detectedMinPoints: detected.minPointsRange,
        detectedMaxOver: detected.maxOverRange,
        detectedMaxShifts: detected.maxShiftsRange
      };
    }

    set({
      shifts: data.shifts,
      volunteers: data.volunteers,
      settings,
      parseErrors: data.errors,
      parseWarnings: data.warnings,
      step: data.errors.length === 0 ? 'review' : 'upload'
    });
  },

  updateSettings: (updates) => set((state) => ({
    settings: { ...state.settings, ...updates }
  })),

  updateVolunteer: (name, updates) => set((state) => ({
    volunteers: state.volunteers.map(v =>
      v.name === name ? { ...v, ...updates } : v
    )
  })),

  updateShift: (id, updates) => set((state) => ({
    shifts: state.shifts.map(s =>
      s.id === id ? { ...s, ...updates } : s
    )
  })),

  clearData: () => set({
    shifts: [],
    volunteers: [],
    settings: defaultSettings,
    parseErrors: [],
    parseWarnings: [],
    solverResult: null,
    manualAssignments: null,
    solverStatus: 'idle',
    solverProgress: [],
    step: 'upload'
  }),

  solverStatus: 'idle',
  solverProgress: [],
  solverResult: null,

  cancelSolve: null,
  setCancelSolve: (cancel) => set({ cancelSolve: cancel }),

  setSolverStatus: (status) => set({ solverStatus: status }),
  addSolverProgress: (message) => set((state) => ({
    solverProgress: [...state.solverProgress, message]
  })),
  clearSolverProgress: () => set({ solverProgress: [] }),
  setSolverResult: (result) => set({
    solverResult: result,
    // A fresh solve replaces any hand edits - they belonged to the old schedule.
    manualAssignments: null,
    solverStatus: result ? 'complete' : 'idle',
    step: result && result.status !== 'error' && result.status !== 'infeasible' ? 'results' : get().step
  }),

  manualAssignments: null,

  getAssignments: () => {
    const { manualAssignments, solverResult } = get();
    return manualAssignments ?? solverResult?.assignments ?? [];
  },

  moveAssignment: (volunteerName, fromShiftId, toShiftId) => {
    if (fromShiftId === toShiftId) return;
    const current = get().getAssignments();
    // Moving onto a shift they are already on is a removal, not a duplicate.
    const alreadyThere = current.some(
      a => a.volunteerName === volunteerName && a.shiftId === toShiftId
    );
    const next = current
      .filter(a => !(a.volunteerName === volunteerName && a.shiftId === fromShiftId))
      .concat(alreadyThere ? [] : [{ volunteerName, shiftId: toShiftId }]);
    set({ manualAssignments: next });
  },

  removeAssignment: (volunteerName, shiftId) => set({
    manualAssignments: get().getAssignments()
      .filter(a => !(a.volunteerName === volunteerName && a.shiftId === shiftId))
  }),

  addAssignment: (volunteerName, shiftId) => {
    const current = get().getAssignments();
    if (current.some(a => a.volunteerName === volunteerName && a.shiftId === shiftId)) return;
    set({ manualAssignments: [...current, { volunteerName, shiftId }] });
  },

  resetAssignments: () => set({ manualAssignments: null }),

  hasManualEdits: () => {
    const { manualAssignments, solverResult } = get();
    if (!manualAssignments) return false;
    return !sameAssignments(manualAssignments, solverResult?.assignments ?? []);
  },

  getShiftAssignments: () => {
    const { shifts, solverResult } = get();
    const assignments = get().getAssignments();
    if (!solverResult) return [];

    const assignmentMap = new Map<string, string[]>();
    for (const a of assignments) {
      const vols = assignmentMap.get(a.shiftId) || [];
      vols.push(a.volunteerName);
      assignmentMap.set(a.shiftId, vols);
    }

    return shifts.map(s => ({
      shiftId: s.id,
      role: s.role,
      block: s.block,
      capacity: s.capacity,
      points: s.points,
      volunteers: assignmentMap.get(s.id) || []
    }));
  },

  getVolunteerRosters: () => {
    const { shifts, volunteers, solverResult } = get();
    const assignments = get().getAssignments();
    if (!solverResult) return [];

    const shiftById = new Map(shifts.map(s => [s.id, s]));
    const rosterMap = new Map<string, string[]>();

    for (const a of assignments) {
      const shifts = rosterMap.get(a.volunteerName) || [];
      shifts.push(a.shiftId);
      rosterMap.set(a.volunteerName, shifts);
    }

    return volunteers.map(v => {
      const assignedShifts = rosterMap.get(v.name) || [];
      const totalPoints = assignedShifts.reduce((sum, sId) => {
        const shift = shiftById.get(sId);
        return sum + (shift?.points ?? 0);
      }, 0);

      const rankHits = [0, 0, 0, 0, 0];  // ranks 1-5
      for (const sId of assignedShifts) {
        const rank = v.preferences.get(sId);
        if (rank && rank >= 1 && rank <= 5) {
          rankHits[rank - 1]++;
        }
      }

      return {
        name: v.name,
        shifts: assignedShifts,
        totalPoints,
        preAssignedPoints: v.preAssignedPoints,
        totalCommitment: totalPoints + v.preAssignedPoints,
        rankHits
      };
    });
  },

  getAuditData: () => {
    const { shifts, volunteers, solverResult } = get();
    const assignments = get().getAssignments();
    if (!solverResult) return [];

    const shiftById = new Map(shifts.map(s => [s.id, s]));
    const rosterMap = new Map<string, string[]>();

    for (const a of assignments) {
      const shifts = rosterMap.get(a.volunteerName) || [];
      shifts.push(a.shiftId);
      rosterMap.set(a.volunteerName, shifts);
    }

    return volunteers.map(v => {
      const assignedShifts = rosterMap.get(v.name) || [];
      const totalPoints = assignedShifts.reduce((sum, sId) => {
        const shift = shiftById.get(sId);
        return sum + (shift?.points ?? 0);
      }, 0);

      const rankHits: { [rank: number]: number } = {};
      for (const sId of assignedShifts) {
        const rank = v.preferences.get(sId);
        if (rank) {
          rankHits[rank] = (rankHits[rank] || 0) + 1;
        }
      }

      return {
        volunteer: v.name,
        totalPoints,
        preAssignedPoints: v.preAssignedPoints,
        totalCommitment: totalPoints + v.preAssignedPoints,
        numShifts: assignedShifts.length,
        rankHits,
        assignedShifts
      };
    });
  }
}));
