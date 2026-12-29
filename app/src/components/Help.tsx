import { Disclosure } from './ui';

const SHIFT_COLUMNS: [name: string, meaning: string, example: string][] = [
  ['ShiftID', 'A different one for each shift', '12'],
  ['Date', 'The day it starts', '2026-08-29'],
  ['Role', 'What the job is', 'Kitchen'],
  ['StartTime', '', '9:00 PM'],
  ['EndTime', 'Earlier than the start means the next day', '1:00 AM'],
  ['Capacity', 'People needed', '3'],
  ['Hours', 'What it counts for. An unpopular job can count for more than its length', '2']
];

const OPTIONAL_SHIFT_COLUMNS: [name: string, meaning: string, example: string][] = [
  ['Block', 'Groups shifts, for rules like “everyone takes one”', 'Cleanup'],
  ['MaxPerPerson', 'Most shifts one person takes from that block', '1'],
  ['Requires', 'Skills needed, separated by commas', 'First aid']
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

function Columns({ title, rows }: { title: string; rows: [string, string, string][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="pb-1 text-left text-base font-semibold text-ink">{title}</caption>
        <thead className="sr-only">
          <tr><th scope="col">Column</th><th scope="col">Meaning</th><th scope="col">Example</th></tr>
        </thead>
        <tbody>
          {rows.map(([name, meaning, example]) => (
            <tr key={name} className="border-t border-line align-top">
              <th scope="row" className="py-2 pr-4 font-semibold text-ink">{name}</th>
              <td className="py-2 pr-4">{meaning}</td>
              <td className="py-2 whitespace-nowrap">{example}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Help() {
  return (
    <section aria-labelledby="help" className="mx-auto max-w-3xl px-4 pt-12 sm:px-6">
      <h2 id="help" className="text-2xl font-bold">How it works</h2>
      <div className="mt-3">
        <Disclosure title="How shifts are shared out">
          <ol className="list-decimal space-y-2 pl-5">
            <li>Every slot is filled, within your limits on hours and shifts.</li>
            <li>The least lucky person gets the best deal possible. Each person is scored on their average choice, so working more shifts does not make someone look happier.</li>
            <li>Everyone else gets their top choices where they can, and back-to-back shifts are avoided.</li>
          </ol>
          <p>Nobody is double-booked, or put on a shift they cannot work.</p>
          <p>If your limits make it impossible to fill everything, they are loosened as little as possible and the schedule says exactly how.</p>
        </Disclosure>
        <Disclosure title="What goes in the file">
          <p>An Excel file with two sheets, <strong className="text-ink">Shifts</strong> and <strong className="text-ink">Prefs</strong>. The template has both.</p>
          <Columns title="Shifts, one row each" rows={SHIFT_COLUMNS} />
          <Columns title="Shifts, if you need them" rows={OPTIONAL_SHIFT_COLUMNS} />
          <Columns title="Prefs, one row per person" rows={PEOPLE_COLUMNS} />
          <Columns title="Prefs, if you need them" rows={OPTIONAL_PEOPLE_COLUMNS} />
          <p>Include people who sent no preferences, with their row left blank. They are placed wherever they fit and left out of the scores.</p>
        </Disclosure>
        <Disclosure title="Blocks">
          <p>Give several shifts the same Block name to treat them as a group. On the Review page, choose whether everyone takes one, or nobody takes more than a set number.</p>
          <p>If a block has fewer slots than people, “everyone takes one” cannot hold, so it fills like any other shifts.</p>
        </Disclosure>
        <Disclosure title="Changing the schedule">
          <p>Select anyone on the schedule to move them, swap them or take them off. You are told what each change breaks.</p>
          <p>Pin the assignments you want to keep, then sort again to rebuild everything else around them.</p>
        </Disclosure>
        <Disclosure title="Your data">
          <p>Everything happens in your browser. Nothing is uploaded, and there are no accounts or trackers. Your work is saved in this browser until you start over, so do that on a shared computer.</p>
        </Disclosure>
      </div>
    </section>
  );
}
