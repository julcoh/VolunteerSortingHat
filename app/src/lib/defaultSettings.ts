import type { Settings } from '../types';

/** Starting point before anything is known about the data. */
export function defaultSettings(): Settings {
  return {
    minPoints: 6,
    maxOver: 2,
    maxShifts: 10,
    forbidBackToBack: false,
    evenShifts: true,
    backToBackGap: 2,
    guaranteeLevel: 0,
    detectedGuarantee: 0,
    detectedMinPoints: { min: 0, max: 10, recommended: 6 },
    detectedMaxOver: { min: 0, max: 5, recommended: 2 },
    detectedMaxShifts: { min: 1, max: 20, recommended: 10 },
    blockRules: {},
    seed: Math.floor(Math.random() * 1000000)
  };
}
