import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { AppStep, Assignment, ParsedData, Settings, Shift, SolverResult, Volunteer } from '../types';
import { defaultSettings } from '../lib/defaultSettings';
import { checkValue } from '../lib/eventFile';
import { newRunId } from '../lib/runId';
import { sameAssignments } from '../lib/scheduleValidation';
import { detectOptimalSettings } from '../lib/solver/feasibilityChecker';
import type { ProgressInfo } from '../lib/solver/shiftSolver';
import { browserStorage, replacer, reviver } from './persistence';

/** Where on the help page to start. */
export type HelpSection = 'top' | 'file';

interface AppState {
  /** Null follows the device's own light or dark setting. */
  darkMode: boolean | null;
  setDarkMode: (dark: boolean) => void;

  step: AppStep;
  setStep: (step: AppStep) => void;

  /** The help page sits on top of whatever is open, so nothing underneath is lost. */
  help: HelpSection | null;
  openHelp: (section?: HelpSection) => void;
  closeHelp: () => void;

  shifts: Shift[];
  volunteers: Volunteer[];
  settings: Settings;
  parseErrors: string[];
  parseWarnings: string[];

  setData: (data: ParsedData) => void;
  updateSettings: (updates: Partial<Settings>) => void;
  /** Put every detected setting back to its recommended value. */
  restoreRecommended: () => void;
  updateVolunteer: (name: string, updates: Partial<Pick<Volunteer, 'preAssignedPoints'>>) => void;
  updateShift: (id: string, updates: Partial<Pick<Shift, 'capacity' | 'points'>>) => void;
  clearData: () => void;

  solverStatus: 'idle' | 'running' | 'complete';
  progress: ProgressInfo | null;
  solverResult: SolverResult | null;
  /** The data or settings changed after this schedule was made. */
  resultStale: boolean;
  startSolve: () => void;
  setProgress: (progress: ProgressInfo) => void;
  setSolverResult: (result: SolverResult | null) => void;
  /** Return to Review with whatever schedule existed before, after a stop. */
  abandonSolve: () => void;

  /**
   * Hand edits made on the results page. Null means "untouched". Once set, this
   * is the schedule everything reads: tables, figures and every export.
   */
  manualAssignments: Assignment[] | null;
  /** Assignments pinned in place for the next run. */
  locked: Assignment[];
  getAssignments: () => Assignment[];
  moveAssignment: (volunteerName: string, fromShiftId: string, toShiftId: string) => void;
  removeAssignment: (volunteerName: string, shiftId: string) => void;
  addAssignment: (volunteerName: string, shiftId: string) => void;
  swapAssignments: (a: Assignment, b: Assignment) => void;
  resetAssignments: () => void;
  hasManualEdits: () => boolean;
  toggleLock: (volunteerName: string, shiftId: string) => void;
  clearLocks: () => void;
}

const same = (a: Assignment, b: Assignment) => a.volunteerName === b.volunteerName && a.shiftId === b.shiftId;

/** Settings worked out from the data, in the shape the store keeps them. */
function detectedFields(volunteers: Volunteer[], shifts: Shift[]) {
  const detected = detectOptimalSettings(volunteers, shifts);
  return {
    recommended: {
      minPoints: detected.minPoints,
      maxOver: detected.maxOver,
      maxShifts: detected.maxShifts,
      guaranteeLevel: detected.guaranteeLevel
    },
    ranges: {
      detectedGuarantee: detected.guaranteeLevel,
      detectedMinPoints: detected.minPointsRange,
      detectedMaxOver: detected.maxOverRange,
      detectedMaxShifts: detected.maxShiftsRange
    }
  };
}

/**
 * Re-work the recommendations after a shift changes. Settings the user has
 * adjusted are left alone; the rest follow the data.
 */
function redetect(settings: Settings, volunteers: Volunteer[], shifts: Shift[]): Settings {
  const { recommended, ranges } = detectedFields(volunteers, shifts);
  const follow = (key: keyof typeof recommended, before: number) =>
    settings[key] === before ? recommended[key] : settings[key];
  return {
    ...settings,
    ...ranges,
    minPoints: follow('minPoints', settings.detectedMinPoints.recommended),
    maxOver: follow('maxOver', settings.detectedMaxOver.recommended),
    maxShifts: follow('maxShifts', settings.detectedMaxShifts.recommended),
    guaranteeLevel: follow('guaranteeLevel', settings.detectedGuarantee)
  };
}

const emptyWork = () => ({
  shifts: [] as Shift[],
  volunteers: [] as Volunteer[],
  settings: defaultSettings(),
  parseErrors: [] as string[],
  parseWarnings: [] as string[],
  solverStatus: 'idle' as const,
  progress: null,
  solverResult: null,
  resultStale: false,
  manualAssignments: null,
  locked: [] as Assignment[],
  step: 'upload' as AppStep,
  help: null as HelpSection | null
});

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => {
      /** Mark an existing schedule as out of date. */
      const stale = (state: AppState) => ({ resultStale: state.solverResult !== null });
      const edit = (next: Assignment[]) => set(state => ({
        manualAssignments: next,
        // A pin only means something while its assignment exists.
        locked: state.locked.filter(l => next.some(a => same(a, l)))
      }));

      return {
        darkMode: null,
        setDarkMode: darkMode => set({ darkMode }),

        ...emptyWork(),
        setStep: step => set({ step, help: null }),
        openHelp: (section = 'top') => set({ help: section }),
        closeHelp: () => set({ help: null }),

        setData: data => {
          if (data.errors.length > 0) {
            // Leave any work already open alone: a bad file should not cost a good one.
            set({ parseErrors: data.errors, step: 'upload' });
            return;
          }
          const { recommended, ranges } = detectedFields(data.volunteers, data.shifts);
          const settings = { ...data.settings, ...recommended, ...ranges, ...data.saved?.settings };
          const schedule = data.saved?.schedule;
          set({
            ...emptyWork(),
            shifts: data.shifts,
            volunteers: data.volunteers,
            settings,
            parseWarnings: data.warnings,
            step: 'review',
            // A saved event picks up where it was left, on its schedule.
            ...(schedule ? {
              step: 'results' as const,
              solverStatus: 'complete' as const,
              solverResult: schedule.result,
              manualAssignments: schedule.manual,
              locked: schedule.locked,
              resultStale: schedule.stale || schedule.check !== checkValue(data.shifts, data.volunteers, settings)
            } : {})
          });
        },

        updateSettings: updates => set(state => ({ settings: { ...state.settings, ...updates }, ...stale(state) })),

        restoreRecommended: () => set(state => {
          const { recommended, ranges } = detectedFields(state.volunteers, state.shifts);
          return { settings: { ...state.settings, ...recommended, ...ranges }, ...stale(state) };
        }),

        updateVolunteer: (name, updates) => set(state => ({
          volunteers: state.volunteers.map(v => (v.name === name ? { ...v, ...updates } : v)),
          ...stale(state)
        })),

        updateShift: (id, updates) => set(state => {
          const shifts = state.shifts.map(s => (s.id === id ? { ...s, ...updates } : s));
          return { shifts, settings: redetect(state.settings, state.volunteers, shifts), ...stale(state) };
        }),

        clearData: () => set(emptyWork()),

        startSolve: () => set({ step: 'solving', solverStatus: 'running', progress: null }),
        setProgress: progress => set({ progress }),

        setSolverResult: result => set(state => {
          const usable = result !== null && (result.status === 'optimal' || result.status === 'feasible');
          return {
            solverResult: usable ? { ...result, runId: newRunId() } : result,
            solverStatus: result ? 'complete' : 'idle',
            resultStale: false,
            // Hand edits belonged to the old schedule. Pins carry over: they
            // are what the new one was built around.
            manualAssignments: null,
            // A run that found nothing returns to Review, which says why.
            step: usable ? 'results' : state.step === 'solving' ? 'review' : state.step
          };
        }),

        abandonSolve: () => set({ step: 'review', solverStatus: 'idle', progress: null }),

        getAssignments: () => get().manualAssignments ?? get().solverResult?.assignments ?? [],

        moveAssignment: (volunteerName, fromShiftId, toShiftId) => {
          if (fromShiftId === toShiftId) return;
          const from = { volunteerName, shiftId: fromShiftId };
          const to = { volunteerName, shiftId: toShiftId };
          const current = get().getAssignments();
          // Moving onto a shift they are already on is a removal, not a duplicate.
          const alreadyThere = current.some(a => same(a, to));
          edit([...current.filter(a => !same(a, from)), ...(alreadyThere ? [] : [to])]);
        },

        removeAssignment: (volunteerName, shiftId) =>
          edit(get().getAssignments().filter(a => !same(a, { volunteerName, shiftId }))),

        addAssignment: (volunteerName, shiftId) => {
          const current = get().getAssignments();
          if (current.some(a => same(a, { volunteerName, shiftId }))) return;
          edit([...current, { volunteerName, shiftId }]);
        },

        swapAssignments: (a, b) => edit(get().getAssignments().map(x =>
          same(x, a) ? { ...x, volunteerName: b.volunteerName }
            : same(x, b) ? { ...x, volunteerName: a.volunteerName }
              : x
        )),

        resetAssignments: () => edit(get().solverResult?.assignments ?? []),

        hasManualEdits: () => {
          const { manualAssignments, solverResult } = get();
          return manualAssignments !== null && !sameAssignments(manualAssignments, solverResult?.assignments ?? []);
        },

        toggleLock: (volunteerName, shiftId) => set(state => {
          const target = { volunteerName, shiftId };
          const pinned = state.locked.some(l => same(l, target));
          return { locked: pinned ? state.locked.filter(l => !same(l, target)) : [...state.locked, target] };
        }),
        clearLocks: () => set({ locked: [] })
      };
    },
    {
      name: 'shift-sorting-hat',
      version: 1,
      storage: createJSONStorage(() => browserStorage, { replacer, reviver }),
      partialize: state => ({
        darkMode: state.darkMode,
        step: state.step,
        shifts: state.shifts,
        volunteers: state.volunteers,
        settings: state.settings,
        parseWarnings: state.parseWarnings,
        solverResult: state.solverResult,
        resultStale: state.resultStale,
        manualAssignments: state.manualAssignments,
        locked: state.locked
      }),
      // A run cannot survive a reload, so land on the page it started from.
      merge: (saved, current) => {
        const merged = { ...current, ...(saved as Partial<AppState> | undefined) };
        // Work saved by an earlier version lacks any setting added since.
        merged.settings = { ...defaultSettings(), ...merged.settings };
        if (merged.step === 'solving') merged.step = merged.shifts.length > 0 ? 'review' : 'upload';
        return merged;
      }
    }
  )
);
