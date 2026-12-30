import { useEffect, useRef, type ReactNode } from 'react';
import { getSatisfactionWeight } from '../lib/dataModel';
import { ordinal } from '../lib/placement';
import { useAppStore, type HelpSection } from '../store/appStore';
import type { AppStep } from '../types';
import { AnswerFormat } from './AnswerFormat';
import { BackLink, Disclosure } from './ui';

const SHIFT_COLUMNS: [name: string, meaning: string, example: string][] = [
  ['ShiftID', 'A different one for each shift', '12'],
  ['Date', 'The day it starts', '2026-08-29'],
  ['Role', 'What the job is. Two at the same time need different names', 'Kitchen'],
  ['StartTime', 'When it starts', '9:00 PM'],
  ['EndTime', 'When it ends. Earlier than the start means the next day', '1:00 AM'],
  ['Capacity', 'People needed', '3'],
  ['Hours', 'What it counts for. An unpopular job can count for more than its length', '2']
];

const OPTIONAL_SHIFT_COLUMNS: [name: string, meaning: string, example: string][] = [
  ['Block', 'A shared name for shifts that belong together. Everyone takes at least one of them, unless you set a limit', 'Cleanup'],
  ['MaxPerPerson', 'Goes with Block. The most shifts one person can get from that group', '1'],
  ['Requires', 'Skills someone must have to work it, separated by commas. Matched with Skills on the Prefs sheet', 'First aid']
];

const PEOPLE_COLUMNS: [name: string, meaning: string, example: string][] = [
  ['Volunteer', 'A different name for each person', 'Ana'],
  ['One column per shift', 'Headed with its ShiftID. 1 is their favorite, X means they cannot work it, blank is no preference', '1']
];

const OPTIONAL_PEOPLE_COLUMNS: [name: string, meaning: string, example: string][] = [
  ['PreAssignedHours', 'Hours they already have from elsewhere', '2'],
  ['Arrives', 'First day, or day and time, they can work', '2026-08-29'],
  ['Leaves', 'Last day, or day and time, they can work', '2026-09-01'],
  ['Skills', 'Matched with Requires', 'First aid, Driver']
];

// Every table about the file uses these, so their columns line up down the page.
const FILE_TABLE = 'w-full table-fixed text-left text-sm max-[23rem]:wrap-anywhere';
const FIRST = 'w-34 max-[23rem]:w-26 sm:w-43';
const HEADINGS = 'bg-line/60 align-bottom text-ink';
const LAST = 'w-25 sm:w-36';
/** What someone would type, set apart from the explanations. */
const EXAMPLE = 'font-semibold text-good';

function Columns({ title, rows }: { title: string; rows: [string, string, string][] }) {
  return (
    <div>
      <table className={FILE_TABLE}>
        <caption className="pb-1 text-left text-base font-semibold text-ink">{title}</caption>
        <colgroup><col className={FIRST} /><col /><col className={LAST} /></colgroup>
        <thead>
          <tr className={HEADINGS}>
            <th scope="col" className="py-2 pr-2 pl-2 font-semibold sm:pl-3">Column</th>
            <th scope="col" className="py-2 pr-4 font-semibold">Meaning</th>
            <th scope="col" className="border-l-2 border-edge py-2 pl-3 font-semibold sm:pl-4">Example</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, meaning, example]) => (
            <tr key={name} className="border-t border-line align-top">
              <th scope="row" className="py-2 pr-2 pl-2 font-semibold text-ink sm:pl-3">{name}</th>
              <td className="py-2 pr-4">{meaning}</td>
              <td className={`border-l-2 border-edge py-2 pl-3 sm:pl-4 ${EXAMPLE}`}>{example}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const GROUPS_EXAMPLE = [
  ['Morning cleanup', 'Cleanup', '', ''],
  ['Evening cleanup', 'Cleanup', '', ''],
  ['Friday dinner', 'Dinner', '1', ''],
  ['Saturday dinner', 'Dinner', '1', ''],
  ['First aid tent', '', '', 'First aid']
];

function GroupsExample() {
  return (
    <div>
      <table className={FILE_TABLE}>
        <caption className="pb-1 text-left text-base font-semibold text-ink">An example of those three</caption>
        <colgroup><col className={FIRST} /><col /><col /><col className={LAST} /></colgroup>
        <thead>
          <tr className={HEADINGS}>
            <th scope="col" className="py-2 pr-2 pl-2 font-semibold sm:pl-3">Role</th>
            <th scope="col" className="py-2 pr-2 font-semibold">Block</th>
            <th scope="col" className="py-2 pr-2 font-semibold">Max<wbr />Per<wbr />Person</th>
            <th scope="col" className="py-2 pl-3 font-semibold sm:pl-4">Requires</th>
          </tr>
        </thead>
        <tbody>
          {GROUPS_EXAMPLE.map(([role, ...rest]) => (
            <tr key={role} className="border-t border-line align-top">
              <th scope="row" className="py-2 pr-2 pl-2 font-normal sm:pl-3">{role}</th>
              {rest.map((value, i) => <td key={i} className={`py-2 pr-2 last:pr-0 last:pl-3 sm:last:pl-4 ${EXAMPLE}`}>{value}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2">Everyone takes a cleanup shift, nobody gets dinner twice, and only people with “First aid” under Skills can be in the tent.</p>
    </div>
  );
}

const BACK_TO: Record<AppStep, string> = {
  upload: 'Back to start',
  convert: 'Back to your answers',
  review: 'Back to review',
  solving: 'Back to sorting',
  results: 'Back to your schedule'
};

const PARTS = [
  ['journey', 'What happens to your file'],
  ['sorting', 'How the hat decides'],
  ['questions', 'Common questions'],
  ['file', 'What goes in the file']
] as const;
type Part = (typeof PARTS)[number][0];

function goTo(part: Part) {
  const heading = document.getElementById(`help-${part}`);
  heading?.scrollIntoView();
  heading?.focus({ preventScroll: true });
}

function Section({ part, children }: { part: Part; children: ReactNode }) {
  return (
    <section aria-labelledby={`help-${part}`}>
      <h2 id={`help-${part}`} tabIndex={-1} className="scroll-mt-6 text-2xl font-bold outline-none sm:text-3xl">
        {PARTS.find(([id]) => id === part)![1]}
      </h2>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

function Point({ title, children }: { title: string; children: ReactNode }) {
  return <li className="pl-2 marker:font-bold"><strong>{title}</strong> <span className="text-soft">{children}</span></li>;
}

function Facts({ caption, rows }: { caption: string; rows: [string, string][] }) {
  return (
    <table className="w-full max-w-md text-left">
      <caption className="pb-1 text-left font-semibold text-ink">{caption}</caption>
      <tbody>
        {rows.map(([name, value]) => (
          <tr key={name} className="border-t border-line">
            <th scope="row" className="py-1.5 pr-4 font-normal">{name}</th>
            <td className="py-1.5 text-right font-semibold whitespace-nowrap text-ink tabular-nums">{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const score = (rank: number) => {
  const value = getSatisfactionWeight(rank);
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
};

/** The numbers behind the promises. Kept closed until someone wants them. */
function Details() {
  return (
    <div className="pt-4">
      <h3 className="text-xl font-bold">The details</h3>
      <Disclosure title="How choices are scored">
        <Facts
          caption="Score for each shift"
          rows={[...[1, 2, 3, 4, 5, 6, 7].map((rank): [string, string] => [`${ordinal(rank)} choice`, score(rank)]), ['Not on their list', '0']]}
        />
        <p>Lower choices keep shrinking but always beat a shift someone never asked for.</p>
        <p>A person’s score is the average over their shifts. A first and a fourth choice average 3.5. Using the average means that working more shifts does not make someone look happier.</p>
      </Disclosure>
      <Disclosure title="How the least lucky person is helped">
        <p>The hat finds one schedule that works and notes the lowest score in it. Then it asks whether there is a schedule where everyone scores higher, and keeps narrowing down until it finds the highest floor that still fills every slot.</p>
        <p>That floor is locked in. Nothing done afterwards for anyone else can push a person below it.</p>
        <p>People who sent no preferences are left out of this, since any shift would score 0 for them. So is anyone you pinned to a shift.</p>
      </Disclosure>
      <Disclosure title="How favorites are weighed against rest and evenness">
        <p>With the floor locked in, the hat looks for the highest total score. Each back-to-back pair of shifts takes 10 off, as much as two first choices add. So one is only used when avoiding it would cost more than that, or when there is no other way.</p>
        <p>You choose how much rest counts as enough, and you can forbid back-to-backs altogether.</p>
        <p>The typical number of shifts is all the slots divided by all the people. If that comes to 3.5, then 3 or 4 is even. Each shift above or below that takes 5 off, as much as one first choice adds. People with hours already worked can have fewer without any cost.</p>
      </Disclosure>
      <Disclosure title="How the suggested rules are worked out">
        <p>All the hours that need covering, divided by the number of people, gives the fair share. The suggested range is about an hour and a half wide with the fair share in the middle, so nobody works much more than anyone else. Hours someone already worked count toward theirs.</p>
        <p>The promise that everyone gets one of their top choices starts at their top 5. It goes deeper only if the wish lists overlap too much for that to be possible.</p>
      </Disclosure>
      <Disclosure title="What gives way when the rules are too tight">
        <p>Filling every slot comes first. If your rules make that impossible, they are loosened in this order, stopping as soon as a full schedule is found:</p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Up to 3 more hours per person</li>
          <li>One of their top choices becomes one of a longer list, then any shift</li>
          <li>Half the least hours, with more hours and shifts allowed</li>
          <li>No least hours</li>
        </ol>
        <p>The schedule tells you what was loosened. Some things never give way: double-booking, shifts people cannot work, block rules, and back-to-backs if you chose “Never”. If no schedule can work within those, you are told what is in the way.</p>
      </Disclosure>
      <Disclosure title="How well it does">
        <p>We made up 51 events with 20 to 80 people and 55 to 338 slots, and sorted them all. In some, wishes were spread out. In others, everyone wanted the same few shifts.</p>
        <Facts
          caption="Results over 51 test events"
          rows={[
            ['Events with every slot filled', '51 of 51'],
            ['People who got one of their top three', '100%'],
            ['People who got their first choice, on average', '84%'],
            ['Lowest score in a typical event', '2.25 of 5'],
            ['Lowest score in the hardest event', '1.67 of 5'],
            ['Biggest gap in hours between two people', '1.5'],
            ['People with a typical number of shifts', '96%'],
            ['Typical time to sort', '7 seconds'],
            ['Longest time to sort', '100 seconds']
          ]}
        />
        <p>The more people want the same shifts, the lower the scores and the longer the wait. The number of people matters less.</p>
      </Disclosure>
      <Disclosure title="Is it really the best schedule?">
        <p>Very nearly. This is a well-studied kind of math problem called integer programming: every pairing of a person and a shift is a yes or a no, and the rules limit which can be yes together. It is solved by <a className="underline underline-offset-2" href="https://highs.dev">HiGHS</a>, a respected open-source solver that can prove how close an answer is to the best.</p>
        <p>The last step stops once the total score is proven to be within 1% of the best possible. Each step also has a time limit, and the whole run stops after about 4 minutes. If a limit is reached, you get the best schedule found so far, and the page says so. That happened in 4 of the 51 test events.</p>
      </Disclosure>
    </div>
  );
}

export function Help({ section }: { section: HelpSection }) {
  const step = useAppStore(s => s.step);
  const closeHelp = useAppStore(s => s.closeHelp);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (section === 'file') {
      goTo('file');
      return;
    }
    window.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }, [section]);

  return (
    <div className="page pt-8">
      <BackLink onClick={closeHelp}>{BACK_TO[step]}</BackLink>
      <h1 ref={title} tabIndex={-1} className="text-3xl font-extrabold sm:text-4xl outline-none">How it works</h1>
      <p className="mt-2 max-w-2xl text-lg">You bring the shifts and everyone’s wish lists. The hat tries to find the schedule that is fairest to everybody, not just to whoever signed up first.</p>

      <div className="mt-8 gap-12 lg:grid lg:grid-cols-[14rem_minmax(0,48rem)]">
        <nav aria-label="On this page">
          <ul className="lg:sticky lg:top-6">
            {PARTS.map(([part, name]) => (
              <li key={part}>
                <a
                  href="#help"
                  onClick={e => { e.preventDefault(); goTo(part); }}
                  className="flex min-h-11 items-center font-semibold underline decoration-line decoration-2 underline-offset-4 hover:decoration-current"
                >
                  {name}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="mt-section space-y-section lg:mt-0">
          <Section part="journey">
            <ol className="list-decimal space-y-3 pl-5">
              <Point title="It is read and checked.">You are told about anything that would spoil the schedule, like a name that appears twice, a time that makes no sense, or a shift too few people can work.</Point>
              <Point title="You set the rules.">How many hours and shifts each person should get, and how much rest between them. Good starting values are worked out from your event.</Point>
              <Point title="The hat sorts.">It looks at everyone’s wishes together and builds the whole schedule at once. Most events take seconds.</Point>
              <Point title="You have the last word.">Move, swap or pin anyone, then download the schedule, sign-in sheets, personal schedules and calendar files, all at once if you like.</Point>
            </ol>
            <p>All of this happens in your browser. Your file is never uploaded.</p>
          </Section>

          <Section part="sorting">
            <p>It cares about three things, in this order:</p>
            <ol className="list-decimal space-y-3 pl-5">
              <Point title="Every slot is filled.">Nobody is double-booked, or put on a shift they cannot work.</Point>
              <Point title="The least lucky person does as well as possible.">Somebody always gets the shortest straw. The hat makes that straw as long as it can.</Point>
              <Point title="Then, as many favorites as possible.">Top choices are handed out wherever they do not make things worse for the least lucky, back-to-back shifts are avoided, and everyone gets about the same number of shifts.</Point>
            </ol>
            <Details />
          </Section>

          <Section part="questions">
            <div>
              <Disclosure title="Why did someone get a shift they did not ask for?">
                <p>Every slot has to be filled, and some shifts are on nobody’s list. The hat spreads those out, and pairs them with better ones where it can. Longer wish lists help: the more shifts people rank, the more it has to work with.</p>
              </Disclosure>
              <Disclosure title="How many shifts should people rank?">
                <p>At least five, and more if they are willing. Ask them to mark shifts they cannot work with an X. A blank means “no preference”, so they may still be given it.</p>
              </Disclosure>
              <Disclosure title="Can I collect preferences with a form?">
                <p>Yes. Choose “Use form answers” on the first page, and give it your shifts and the answers you downloaded.</p>
                <AnswerFormat />
              </Disclosure>
              <Disclosure title="What if someone never sent their preferences?">
                <p>Keep them in the file with the row left blank. They get their share of the hours, wherever they fit.</p>
              </Disclosure>
              <Disclosure title="Can I change the schedule afterwards?">
                <p>Yes. Select anyone on the schedule to move them, swap them or take them off. You are told if a change breaks a rule, and you can undo it.</p>
                <p>If someone drops out or a shift changes, pin what you want to keep, choose “Change settings”, make your changes there and redo the schedule. Everything else is rebuilt around the pins.</p>
              </Disclosure>
              <Disclosure title="Can I keep two friends on the same shift?">
                <p>There is no rule for that yet. You can move them together by hand and pin them, then redo the schedule from “Change settings”.</p>
              </Disclosure>
              <Disclosure title="Can everyone be made to take a turn at something?">
                <p>Yes, with blocks. Give those shifts the same name in the Block column. Then, on the Review page, choose whether everyone takes one, or nobody takes more than a set number.</p>
                <p>If a block has fewer slots than there are people, “everyone takes one” cannot hold, so its shifts are filled like any others.</p>
              </Disclosure>
              <Disclosure title="Why do some people have more shifts than others?">
                <p>Everyone’s hours are kept in the same range, but shifts are different lengths. Two long ones can count for as much as four short ones.</p>
                <p>“Even out shift counts” on the Review page is on to begin with, and keeps most people within one shift of each other. Some may still have fewer or more, because of what they can work, hours they already worked, or a pin. Turn it off if only the hours matter to you.</p>
              </Disclosure>
              <Disclosure title="Can an unpopular job count for more?">
                <p>Yes. The Hours column is what a shift counts for, not how long it lasts. A 15-minute trash run can count for 2 hours.</p>
                <p>If you want people who take those jobs to do fewer shifts in return, turn off “Even out shift counts” on the Review page.</p>
              </Disclosure>
              <Disclosure title="Will I get the same schedule twice?">
                <p>Sorting the same data with the same rules normally gives the same schedule. If you redo a schedule without changing anything, the hat looks for a different one that is just as fair.</p>
              </Disclosure>
              <Disclosure title="How big can my event be?">
                <p>It is tested with up to 80 people and about 340 slots. Bigger events should work, but may take longer or reach the time limit.</p>
              </Disclosure>
              <Disclosure title="Can I come back later and change something?">
                <p>Yes. Download “Everything” or just the “Event file”, and keep it. To carry on, drop either one in the hat on the first page. Your shifts, people, settings, schedule, hand changes and pins all come back, on any computer.</p>
                <p>The event file is a normal Excel file, so you can also change it there first. It holds everyone’s choices, so share the other files with your crew and keep this one.</p>
                <p>Each time the hat sorts, the schedule gets a new ID. File names end in the date and that ID, so files with the same ID belong together.</p>
              </Disclosure>
              <Disclosure title="Where is my data kept?">
                <p>Only in this browser, so your work is still there if you close the page. There are no accounts or trackers. “Start over” erases it, so use that when you finish on a shared computer.</p>
                <p>The only thing you can send from here is feedback, with the link at the bottom of the page. That sends what you type in the form and the version of the app, never your event. Opening the form loads a bot check from Cloudflare.</p>
              </Disclosure>
              <Disclosure title="What does it cost?">
                <p>Nothing. It is free and open source, so anyone can check how it works or run their own copy. The link is at the bottom of the page.</p>
              </Disclosure>
            </div>
          </Section>

          <Section part="file">
            <p>An Excel file with two sheets, <strong>Shifts</strong> and <strong>Prefs</strong>. The template on the first page has both.</p>
            <div className="space-y-8 text-soft">
              <Columns title="Shifts, one row each" rows={SHIFT_COLUMNS} />
              <Columns title="Shifts, if you need them" rows={OPTIONAL_SHIFT_COLUMNS} />
              <GroupsExample />
              <Columns title="Prefs, one row per person" rows={PEOPLE_COLUMNS} />
              <Columns title="Prefs, if you need them" rows={OPTIONAL_PEOPLE_COLUMNS} />
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}
