import { Plus } from 'lucide-react';
import { useState } from 'react';
import { formatTimeRange, groupByDay } from '../../lib/dates';
import { AssignmentButton } from './Chip';
import { rankParts, type Schedule, type Selection } from './useSchedule';

export function ScheduleView({ schedule, onSelect }: { schedule: Schedule; onSelect: (s: Selection) => void }) {
  const [search, setSearch] = useState('');
  const filter = search.trim().toLowerCase();
  const { shifts, onShift, issues, isPinned } = schedule;
  const flagged = (name: string, id: string) => issues.some(i =>
    i.severity === 'error' && i.volunteer === name && (i.shiftId === undefined || i.shiftId === id));

  const days = groupByDay(shifts.filter(s =>
    `${s.id} ${s.role} ${s.block ?? ''} ${(onShift.get(s.id) ?? []).join(' ')}`.toLowerCase().includes(filter)));

  return (
    <>
      <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Find a person or shift" aria-label="Find a person or shift" className="input w-full sm:w-72" />
      {days.length === 0 && <p className="mt-6 text-soft">Nothing matches “{search}”.</p>}
      {days.map(day => (
        <section key={day.key} aria-label={day.label} className="mt-7">
          <h2 className="text-xl font-bold">{day.label}</h2>
          <ul className="mt-2 border-t border-line">
            {day.shifts.map(shift => {
              const names = onShift.get(shift.id) ?? [];
              const open = shift.capacity - names.length;
              return (
                <li key={shift.id} className="grid gap-x-6 gap-y-2 border-b border-line py-3 md:grid-cols-[17rem_1fr]">
                  <div>
                    <h3 className="font-sans font-semibold break-words">{shift.role || `Shift ${shift.id}`}</h3>
                    <p className="text-sm text-soft">{formatTimeRange(shift)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {names.map(name => (
                      <AssignmentButton
                        key={name}
                        text={name}
                        {...rankParts(schedule, name, shift.id)}
                        pinned={isPinned(name, shift.id)}
                        flagged={flagged(name, shift.id)}
                        onClick={() => onSelect({ shiftId: shift.id, name })}
                      />
                    ))}
                    <button
                      type="button"
                      onClick={() => onSelect({ shiftId: shift.id })}
                      aria-label={open > 0 ? `Fill ${open} open on ${shift.role || shift.id}` : `Add someone to ${shift.role || shift.id}`}
                      className={`inline-flex min-h-9 items-center gap-1 rounded-lg px-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center ${
                        open > 0 ? 'border-2 border-dashed border-bad font-semibold text-bad' : 'text-soft hover:bg-surface hover:text-ink'
                      }`}
                    >
                      <Plus aria-hidden className="size-4" />
                      {open > 0 && `${open} open`}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
