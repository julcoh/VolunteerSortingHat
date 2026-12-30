import { CalendarPlus } from 'lucide-react';
import { useState } from 'react';
import { formatHours } from '../../lib/dates';
import { downloadBlob, safeFilename } from '../../lib/exports/download';
import { buildCalendar, hasCalendarDates } from '../../lib/exports/ics';
import type { PersonResult } from '../../lib/metrics';
import { IconButton } from '../ui';
import { AssignmentButton } from './Chip';
import { rankParts, type Schedule, type Selection } from './useSchedule';

const ORDERS = {
  name: { label: 'Name', compare: (a: PersonResult, b: PersonResult) => a.name.localeCompare(b.name) },
  score: { label: 'Least happy first', compare: (a: PersonResult, b: PersonResult) => (a.satisfaction ?? 9) - (b.satisfaction ?? 9) },
  hours: { label: 'Fewest hours first', compare: (a: PersonResult, b: PersonResult) => a.totalHours - b.totalHours }
};

export function PeopleView({ schedule, onSelect }: { schedule: Schedule; onSelect: (s: Selection) => void }) {
  const [search, setSearch] = useState('');
  const [order, setOrder] = useState<keyof typeof ORDERS>('name');
  const { metrics, shifts, isPinned } = schedule;
  const calendars = hasCalendarDates(shifts);
  const people = metrics.people
    .filter(p => p.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort(ORDERS[order].compare);

  return (
    <>
      <div className="flex flex-wrap gap-3">
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Find a person" aria-label="Find a person" className="input w-full sm:w-72" />
        <select aria-label="Order" value={order} onChange={e => setOrder(e.target.value as keyof typeof ORDERS)} className="input w-full sm:w-auto">
          {Object.entries(ORDERS).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {people.length === 0 && <p className="mt-6 text-soft">Nobody matches “{search}”.</p>}
      <ul className="mt-5 border-t border-line">
        {people.map(person => (
          <li key={person.name} className="grid grid-cols-[1fr_auto] items-start gap-x-6 gap-y-2 border-b border-line py-3 md:grid-cols-[17rem_1fr_auto]">
            <div>
              <h2 className="font-sans font-semibold break-words">{person.name}</h2>
              <p className="text-sm text-soft">
                {formatHours(person.totalHours)} hours{person.preAssignedHours > 0 && `, ${formatHours(person.preAssignedHours)} already worked`}
                {person.satisfaction !== null && `, scores ${person.satisfaction.toFixed(1)} of 5`}
              </p>
            </div>
            <div className="col-span-2 row-start-2 flex flex-wrap gap-2 md:col-span-1 md:row-start-1 md:col-start-2">
              {person.shifts.length === 0 && <p className="text-bad">No shifts</p>}
              {person.shifts.map(shift => (
                <AssignmentButton
                  key={shift.id}
                  text={shift.role || shift.id}
                  {...rankParts(schedule, person.name, shift.id)}
                  pinned={isPinned(person.name, shift.id)}
                  flagged={false}
                  onClick={() => onSelect({ shiftId: shift.id, name: person.name })}
                />
              ))}
            </div>
            {calendars && person.shifts.length > 0 && (
              <IconButton
                label={`Calendar for ${person.name}`}
                icon={CalendarPlus}
                className="-my-1.5 col-start-2 row-start-1 md:col-start-3"
                onClick={() => downloadBlob(buildCalendar(person.name, person.shifts), `${safeFilename(person.name)}.ics`, 'text/calendar')}
              />
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
