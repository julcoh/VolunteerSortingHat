import { formatHours } from '../../lib/dates';
import { ordinal } from '../../lib/placement';
import type { Schedule } from './useSchedule';

/** Counts as bars. Every bar carries its own number, so nothing hangs on length or colour. */
function Bars({ title, note, rows }: { title: string; note?: string; rows: { label: string; count: number }[] }) {
  const most = Math.max(1, ...rows.map(r => r.count));
  return (
    <section>
      <h2 className="text-xl font-bold">{title}</h2>
      {note && <p className="text-soft">{note}</p>}
      <dl className="mt-4 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5">
        {rows.map(row => (
          <div key={row.label} className="col-span-2 grid grid-cols-subgrid items-center">
            <dt className="text-right whitespace-nowrap">{row.label}</dt>
            <dd className="flex items-center gap-2 border-l border-edge tabular-nums">
              <span aria-hidden className="h-5 max-w-[85%] rounded-r bg-bar" style={{ width: `${(row.count / most) * 85}%` }} />
              {row.count}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function NumbersView({ schedule }: { schedule: Schedule }) {
  const { metrics, settings } = schedule;
  const top = [1, 2, 3, 4, 5].map(rank => ({
    label: `${ordinal(rank)} choice`,
    count: metrics.byRank.find(r => r.rank === rank)?.count ?? 0
  }));
  const lower = metrics.byRank.filter(r => r.rank > 5).reduce((sum, r) => sum + r.count, 0);

  const hours = new Map<number, number>();
  for (const p of metrics.people) hours.set(p.totalHours, (hours.get(p.totalHours) ?? 0) + 1);
  const hourRows = [...hours].sort((a, b) => a[0] - b[0]).map(([h, count]) => ({ label: `${formatHours(h)} hours`, count }));

  const counts = new Map<number, number>();
  for (const p of metrics.people) counts.set(p.shifts.length, (counts.get(p.shifts.length) ?? 0) + 1);
  const countRows = [...counts].sort((a, b) => a[0] - b[0]).map(([n, count]) => ({ label: n === 1 ? '1 shift' : `${n} shifts`, count }));

  const facts: [string, string][] = [
    ['Average score', metrics.averageSatisfaction === null ? 'No preferences' : `${metrics.averageSatisfaction.toFixed(2)} of 5`],
    ['Lowest score', metrics.lowestSatisfaction === null ? 'No preferences' : `${metrics.lowestSatisfaction.toFixed(2)} of 5`],
    ['Hours allowed', `${formatHours(settings.minPoints)} to ${formatHours(settings.minPoints + settings.maxOver)}`],
    ['Most shifts allowed', String(settings.maxShifts)],
    ['Everyone gets', settings.guaranteeLevel > 0 ? `One of their top ${settings.guaranteeLevel}` : 'No promise'],
    ['Back-to-back shifts', settings.forbidBackToBack ? 'Never' : 'Avoided'],
    ['Even out shift counts', settings.evenShifts ? 'On' : 'Off']
  ];

  return (
    <div className="grid gap-12 lg:grid-cols-2">
      <Bars title="Assignments by choice" rows={[...top, { label: 'Lower choice', count: lower }, { label: 'Not ranked', count: metrics.unranked }]} />
      <Bars title="People by hours" note="Counting hours already worked" rows={hourRows} />
      <Bars title="People by number of shifts" rows={countRows} />
      <section>
        <h2 className="text-xl font-bold">Scores and rules</h2>
        <p className="text-soft">A first choice scores 5, a fifth scores 1</p>
        <dl className="mt-4 border-t border-line">
          {facts.map(([name, value]) => (
            <div key={name} className="flex justify-between gap-4 border-b border-line py-2">
              <dt>{name}</dt>
              <dd className="text-right font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
