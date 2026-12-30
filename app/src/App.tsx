import { Check, CircleQuestionMark, Moon, RotateCcw, Sun } from 'lucide-react';
import { useState } from 'react';
import { ConvertSignups } from './components/ConvertSignups';
import { FeedbackLink } from './components/Feedback';
import { HatMark } from './components/Hat';
import { Help } from './components/Help';
import { Results } from './components/results/Results';
import { Review } from './components/review/Review';
import { Solving } from './components/Solving';
import { Start } from './components/Start';
import { Button, Confirm, IconButton } from './components/ui';
import { canOpen, showHelp, useBrowserHistory, useTheme } from './components/useAppEffects';
import { useAppStore } from './store/appStore';
import type { AppStep } from './types';
import { VERSION } from './version';

const PAGES: { step: AppStep; label: string }[] = [
  { step: 'upload', label: 'Upload' },
  { step: 'review', label: 'Review' },
  { step: 'results', label: 'Schedule' }
];

function Steps() {
  const step = useAppStore(s => s.step);
  const setStep = useAppStore(s => s.setStep);
  // Read so the links update as soon as a page becomes available.
  useAppStore(s => s.solverResult);
  const help = useAppStore(s => s.help !== null);
  const current = help ? -1 : step === 'convert' ? 0 : step === 'solving' ? 2 : PAGES.findIndex(p => p.step === step);

  return (
    <nav aria-label="Steps" className="order-last w-full sm:order-none sm:w-auto">
      <ol className="flex items-center justify-between gap-1 sm:justify-start">
        {PAGES.map((page, i) => (
          <li key={page.step}>
            <button
              type="button"
              disabled={step === 'solving' || !canOpen(page.step)}
              aria-current={i === current ? 'step' : undefined}
              onClick={() => setStep(page.step)}
              className="group flex min-h-11 items-center gap-2 rounded-lg px-2 font-semibold text-band-ink max-[23rem]:gap-1.5 max-[23rem]:px-0 max-[23rem]:text-sm sm:px-3"
            >
              <span aria-hidden className={`flex size-6 items-center justify-center rounded-full border-2 border-current text-sm ${i === current ? 'bg-action text-on-action' : ''}`}>
                {i < current ? <Check className="size-4" strokeWidth={3} /> : i + 1}
              </span>
              <span className={i === current ? 'underline decoration-3 underline-offset-6' : 'group-enabled:group-hover:underline'}>{page.label}</span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function StartOver() {
  const clearData = useAppStore(s => s.clearData);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button look="quiet" icon={RotateCcw} onClick={() => setAsking(true)} className="text-band-ink hover:bg-transparent hover:underline">
        <span className="sr-only sm:not-sr-only">Start over</span>
      </Button>
      {asking && (
        <Confirm title="Start over?" action="Start over" onClose={() => setAsking(false)} onConfirm={() => { setAsking(false); clearData(); }}>
          This clears your data and schedule from this browser. Download anything you want to keep first.
        </Confirm>
      )}
    </>
  );
}

export default function App() {
  const step = useAppStore(s => s.step);
  const hasData = useAppStore(s => s.shifts.length > 0);
  const help = useAppStore(s => s.help);
  const setStep = useAppStore(s => s.setStep);
  const { dark, toggle } = useTheme();
  useBrowserHistory();

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" onClick={e => { e.preventDefault(); document.getElementById('main')?.focus(); }}
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-lg focus:bg-paper focus:p-3">
        Skip to content
      </a>
      <header className="bg-band text-band-ink">
        <div className="page flex flex-wrap items-center gap-x-1 py-2 sm:gap-x-6">
          <button
            type="button"
            aria-label="Shift Sorting Hat, home"
            // Like the steps, off while sorting: only Stop should end a run.
            disabled={step === 'solving'}
            onClick={() => { setStep('upload'); window.scrollTo(0, 0); }}
            className="flex min-h-11 items-center gap-2 font-display text-base font-extrabold sm:text-lg"
          >
            <span className="rounded-lg bg-marigold"><HatMark className="size-9" /></span>
            Shift Sorting Hat
          </button>
          <Steps />
          <div className="ml-auto flex items-center">
            {hasData && step !== 'solving' && <StartOver />}
            <Button look="quiet" icon={CircleQuestionMark} aria-current={help ? 'page' : undefined} onClick={() => showHelp()} className="px-3 text-band-ink hover:bg-transparent hover:underline sm:px-4">
              <span className="sr-only lg:not-sr-only">How it works</span>
            </Button>
            <IconButton label={dark ? 'Use light colors' : 'Use dark colors'} icon={dark ? Sun : Moon} onClick={toggle} className="hover:bg-transparent" />
          </div>
        </div>
      </header>

      {/* The review page ends in a bar of its own, which sits right on the footer. */}
      <main id="main" tabIndex={-1} className={`flex-1 outline-none ${step === 'review' && !help ? '' : 'pb-section'}`}>
        {help && <Help section={help} />}
        {/* Hidden rather than removed, so half-finished work is still there after. */}
        <div hidden={help !== null}>
          {step === 'upload' && <Start />}
          {step === 'convert' && <ConvertSignups />}
          {step === 'review' && <Review />}
          {step === 'solving' && <Solving />}
          {step === 'results' && <Results />}
        </div>
      </main>

      <footer className="border-t border-line">
        <div className="page flex flex-wrap justify-between gap-x-6 gap-y-1 py-6 text-sm text-soft">
          <div className="flex flex-wrap gap-x-6 gap-y-1">
            <FeedbackLink dark={dark} />
            <a className="underline underline-offset-2 hover:text-ink" href="https://github.com/julcoh/VolunteerSortingHat">Source code on GitHub</a>
          </div>
          <span>Version {VERSION}</span>
        </div>
      </footer>
    </div>
  );
}
