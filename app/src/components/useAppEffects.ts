import { useEffect } from 'react';
import { useAppStore } from '../store/appStore';
import { stopSolving } from '../lib/solver/startSolving';
import type { AppStep } from '../types';

const STEPS: AppStep[] = ['upload', 'convert', 'review', 'solving', 'results'];

/** Can this page be shown with the data there is right now? */
export function canOpen(step: AppStep): boolean {
  const { shifts, solverResult, solverStatus } = useAppStore.getState();
  if (step === 'review') return shifts.length > 0;
  if (step === 'results') return solverResult?.status === 'optimal' || solverResult?.status === 'feasible';
  if (step === 'solving') return solverStatus === 'running';
  return true;
}

/** Follow the device's light or dark setting until the user picks one. */
export function useTheme(): { dark: boolean; toggle: () => void } {
  const choice = useAppStore(s => s.darkMode);
  const setDarkMode = useAppStore(s => s.setDarkMode);
  const dark = choice ?? window.matchMedia('(prefers-color-scheme: dark)').matches;
  useEffect(() => {
    if (choice === null) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = choice ? 'dark' : 'light';
  }, [choice]);
  return { dark, toggle: () => setDarkMode(!dark) };
}

/**
 * Make the browser's Back button do what people expect: go to the previous
 * page of the app, not out of it.
 */
export function useBrowserHistory(): void {
  const step = useAppStore(s => s.step);
  const setStep = useAppStore(s => s.setStep);

  useEffect(() => {
    const target = `#${step}`;
    if (location.hash === target) return;
    // The progress page is never somewhere to go back to.
    if (!location.hash || location.hash === '#solving') history.replaceState(null, '', target);
    else history.pushState(null, '', target);
    window.scrollTo(0, 0);
  }, [step]);

  useEffect(() => {
    const onPop = () => {
      const wanted = STEPS.find(s => `#${s}` === location.hash) ?? 'upload';
      if (useAppStore.getState().step === 'solving') {
        stopSolving();
        return;
      }
      if (canOpen(wanted)) setStep(wanted);
      else history.replaceState(null, '', `#${useAppStore.getState().step}`);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [setStep]);
}
