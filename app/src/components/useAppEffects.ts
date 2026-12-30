import { useEffect, useRef } from 'react';
import { useAppStore, type HelpSection } from '../store/appStore';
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

/** Where the page underneath was when the help page covered it. */
let leftAt: { step: AppStep; y: number } | null = null;

export function showHelp(section?: HelpSection): void {
  const { step, help, openHelp } = useAppStore.getState();
  if (help === null) leftAt = { step, y: window.scrollY };
  openHelp(section);
}

/** Go to Review with the rules in view, past any notes about the file above them. */
export function showSettings(): void {
  useAppStore.getState().setStep('review');
  // After the page has changed and gone to its top.
  requestAnimationFrame(() => {
    const heading = document.getElementById('rules');
    heading?.scrollIntoView();
    heading?.focus({ preventScroll: true });
  });
}

/**
 * Make the browser's Back button do what people expect: go to the previous
 * page of the app, not out of it.
 */
export function useBrowserHistory(): void {
  const step = useAppStore(s => s.step);
  const help = useAppStore(s => s.help !== null);
  const setStep = useAppStore(s => s.setStep);
  const started = useRef(false);

  useEffect(() => {
    // A link straight to the help page opens it.
    if (!started.current) {
      started.current = true;
      if (location.hash === '#help') {
        useAppStore.getState().openHelp();
        return;
      }
    }
    const target = help ? '#help' : `#${step}`;
    if (location.hash === target) return;
    // The progress page is never somewhere to go back to, except from the help page.
    if (!location.hash || (location.hash === '#solving' && !help)) history.replaceState(null, '', target);
    else history.pushState(null, '', target);
    // The help page picks its own place to start.
    if (!help) window.scrollTo(0, 0);
  }, [step, help]);

  // Closing the help page returns to the same spot.
  useEffect(() => {
    if (help || leftAt === null) return;
    if (leftAt.step === useAppStore.getState().step) window.scrollTo(0, leftAt.y);
    leftAt = null;
  }, [help]);

  useEffect(() => {
    const onPop = () => {
      const { help: helpOpen, openHelp, closeHelp } = useAppStore.getState();
      if (location.hash === '#help') {
        openHelp();
        return;
      }
      // Leaving the help page must not stop a run going on underneath it.
      if (helpOpen && useAppStore.getState().step === 'solving') {
        closeHelp();
        history.replaceState(null, '', '#solving');
        return;
      }
      const wanted = STEPS.find(s => `#${s}` === location.hash) ?? 'upload';
      if (useAppStore.getState().step === 'solving') {
        stopSolving();
        return;
      }
      if (canOpen(wanted)) setStep(wanted);
      else {
        closeHelp();
        history.replaceState(null, '', `#${useAppStore.getState().step}`);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [setStep]);
}
