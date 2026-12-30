import { useState } from 'react';
import { formatDate, formatTimeRange, groupByDay, shiftDay } from '../../lib/dates';
import { useAppStore } from '../../store/appStore';
import type { Volunteer } from '../../types';
import { NumberInput, Tabs } from '../ui';

function limits(person: Volunteer): string {
  return [
    person.arrives && `From ${formatDate(person.arrives)}`,
    person.leaves && `Until ${formatDate(person.leaves)}`,
    person.unavailable?.size && `Cannot work ${person.unavailable.size}`,
    person.skills?.length && person.skills.join(', ')
  ].filter(Boolean).join('; ');
}

const cell = 'px-2 py-2 first:pl-0 last:pr-0 sm:px-3';
const head = `${cell} text-left font-semibold text-soft`;
/** Only as wide as its box, so the last one ends on the page's right edge. */
const narrow = 'sm:w-px sm:whitespace-nowrap';

function ShiftTable({ filter }: { filter: string }) {
  const shifts = useAppStore(s => s.shifts);
  const volunteers = useAppStore(s => s.volunteers);
  const update = useAppStore(s => s.updateShift);
  const wanted = (id: string) => volunteers.filter(v => v.preferences.has(id)).length;
  const rows = groupByDay(shifts).flatMap(d => d.shifts)
    .filter(s => `${s.id} ${s.role} ${s.block ?? ''} ${shiftDay(s)}`.toLowerCase().includes(filter));

  return (
    <table className="w-full">
      <thead>
        <tr className="border-b border-line text-sm">
          <th scope="col" className={head}>Shift</th>
          <th scope="col" className={`${head} hidden md:table-cell`}>When</th>
          <th scope="col" className={`${head} hidden text-right sm:table-cell`}>Ranked by</th>
          <th scope="col" className={`${head} ${narrow}`}>People</th>
          <th scope="col" className={`${head} ${narrow}`}>Hours</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(shift => (
          <tr key={shift.id} className="border-b border-line">
            <th scope="row" className={`${cell} text-left font-semibold`}>
              <span className="break-words">{shift.role || shift.id}</span>
              <span className="block text-sm font-normal text-soft">
                {[`ID ${shift.id}`, shift.block, shift.requires?.join(', ')].filter(Boolean).join(', ')}
                <span className="block md:hidden">{shiftDay(shift)}, {formatTimeRange(shift)}</span>
              </span>
            </th>
            <td className={`${cell} hidden whitespace-nowrap md:table-cell`}>{shiftDay(shift)}<span className="block text-sm text-soft">{formatTimeRange(shift)}</span></td>
            <td className={`${cell} hidden text-right tabular-nums sm:table-cell`}>{wanted(shift.id)}</td>
            <td className={cell}><NumberInput label={`People needed for ${shift.role || shift.id}`} min={1} max={999} value={shift.capacity} onChange={capacity => update(shift.id, { capacity })} className="w-18 sm:w-20" /></td>
            <td className={cell}><NumberInput label={`Hours for ${shift.role || shift.id}`} step={0.25} max={99} value={shift.points} onChange={points => update(shift.id, { points })} className="w-18 sm:w-20" /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PeopleTable({ filter }: { filter: string }) {
  const volunteers = useAppStore(s => s.volunteers);
  const update = useAppStore(s => s.updateVolunteer);
  const rows = volunteers.filter(v => `${v.name} ${v.skills?.join(' ') ?? ''}`.toLowerCase().includes(filter));
  return (
    <table className="w-full">
      <thead>
        <tr className="border-b border-line text-sm">
          <th scope="col" className={head}>Name</th>
          <th scope="col" className={`${head} text-right`}>Ranked</th>
          <th scope="col" className={`${head} hidden sm:table-cell`}>Limits and skills</th>
          <th scope="col" className={`${head} ${narrow}`}>Hours already worked</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((person, i) => (
          <tr key={`${person.name}-${i}`} className="border-b border-line">
            <th scope="row" className={`${cell} text-left font-semibold break-words`}>
              {person.name}
              <span className="block text-sm font-normal text-soft sm:hidden">{limits(person)}</span>
            </th>
            <td className={`${cell} text-right tabular-nums`}>{person.preferences.size}</td>
            <td className={`${cell} hidden text-soft sm:table-cell`}>{limits(person)}</td>
            <td className={cell}><NumberInput label={`Hours ${person.name} already worked`} step={0.25} max={999} value={person.preAssignedPoints} onChange={preAssignedPoints => update(person.name, { preAssignedPoints })} className="w-20 sm:w-24" /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DataTables() {
  const shiftCount = useAppStore(s => s.shifts.length);
  const peopleCount = useAppStore(s => s.volunteers.length);
  const [tab, setTab] = useState<'shifts' | 'people'>('shifts');
  const [search, setSearch] = useState('');
  const filter = search.trim().toLowerCase();
  return (
    <section aria-labelledby="data">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="data" className="text-2xl font-bold sm:text-3xl">From your file</h2>
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Find" aria-label="Find in this list" className="input w-full sm:w-56" />
      </div>
      <Tabs
        label="From your file"
        value={tab}
        onChange={setTab}
        tabs={[{ id: 'shifts', label: `Shifts (${shiftCount})` }, { id: 'people', label: `People (${peopleCount})` }]}
      >
        {tab === 'shifts' ? <ShiftTable filter={filter} /> : <PeopleTable filter={filter} />}
      </Tabs>
    </section>
  );
}
