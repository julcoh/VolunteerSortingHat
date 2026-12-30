import { ArrowRight, ListChecks } from 'lucide-react';
import type { ReactNode } from 'react';
import { signUpSheet, sortingHat, type ExampleResult } from '../lib/example';
import { ordinal } from '../lib/placement';
import { useAppStore } from '../store/appStore';
import { RankChip } from './results/Chip';
import { Button } from './ui';
import { showHelp } from './useAppEffects';

function Outcome({ title, people, children }: { title: string; people: ExampleResult[]; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-xl font-bold">{title}</h3>
      <ul className="mt-3 border-t border-line">
        {people.map(person => (
          <li key={person.name} className="flex items-center gap-3 border-b border-line py-3">
            <span className="w-10 shrink-0 font-semibold">{person.name}</span>
            <span className="flex min-w-0 flex-1 flex-wrap gap-2">
              {person.jobs.map(({ job, rank }) => (
                <span key={job} className="inline-flex items-center gap-2 rounded-lg border border-edge py-1 pr-1.5 pl-3">
                  {job} <RankChip rank={rank}>{rank === null ? 'Not on list' : ordinal(rank)}</RankChip>
                </span>
              ))}
            </span>
            <span className="shrink-0 text-right tabular-nums"><span className="sr-only">Score </span><strong className="text-lg">{person.score.toFixed(1)}</strong><span className="text-sm text-soft"> of 5</span></span>
          </li>
        ))}
      </ul>
      <p className="mt-3">{children}</p>
    </section>
  );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="border-t-3 border-marigold pt-4">
      <h3 className="text-xl font-bold">{title}</h3>
      <div className="mt-1 space-y-4 text-soft">{children}</div>
    </li>
  );
}

/** What this is and who it is for, below the fold of the front page. */
export function Story() {
  const setStep = useAppStore(s => s.setStep);
  return (
    <div className="mx-auto max-w-6xl space-y-16 px-4 pt-14 sm:px-6 md:space-y-20 md:pt-20">
      <section aria-labelledby="why">
        <h2 id="why" className="text-3xl font-extrabold sm:text-4xl">Somebody has to do the dishes</h2>
        <p className="mt-3 max-w-2xl text-lg">
          On a sign-up sheet, the first person takes the good shifts and the last one gets the leftovers. The hat reads
          every wish list at once and gives the least lucky person the best deal it can.
        </p>
        <p className="mt-3 max-w-2xl text-soft">Say six jobs need doing, two each. A score of 5 means only first choices, and 0 means nothing they asked for.</p>
        <div className="mt-8 grid gap-x-12 gap-y-10 lg:grid-cols-2">
          <Outcome title="The sign-up sheet" people={signUpSheet()}>Cy signed up last and got both jobs nobody wanted.</Outcome>
          <Outcome title="The hat" people={sortingHat()}>Same wishes. Everyone gets one of their top two, and the dirty jobs are split.</Outcome>
        </div>
      </section>

      <section aria-labelledby="steps">
        <h2 id="steps" className="text-3xl font-extrabold sm:text-4xl">From wish lists to sign-in sheets</h2>
        <ol className="mt-8 grid gap-8 md:grid-cols-3">
          <Step title="Collect the wishes">
            <p>Everyone ranks the shifts they would like. Fill in the template, or use the answers from a sign-up form.</p>
            <Button icon={ListChecks} onClick={() => setStep('convert')}>Use form answers</Button>
          </Step>
          <Step title="Let the hat sort">
            <p>Set your rules, like the most hours anyone should work. The hat finds the fairest schedule that follows them, usually in under a minute.</p>
          </Step>
          <Step title="Share the schedule">
            <p>Swap people around if you like. Then download sign-in sheets, a personal schedule for everyone, and calendar files.</p>
          </Step>
        </ol>
      </section>

      <section aria-labelledby="who" className="rounded-3xl bg-band px-6 py-10 text-band-ink sm:px-10">
        <h2 id="who" className="max-w-4xl text-2xl leading-snug font-bold sm:text-3xl">
          For festival camps, conferences, school fairs, fundraisers, community kitchens and anything else that runs on goodwill
        </h2>
        <p className="mt-3 text-lg">Free to use, with no account.</p>
        <Button look="primary" className="mt-6" onClick={() => showHelp()}>
          See how it works<ArrowRight aria-hidden className="size-5" />
        </Button>
      </section>
    </div>
  );
}
