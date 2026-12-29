import { ArrowLeftRight, Pin, PinOff, UserMinus } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { formatHours, formatTimeRange, shiftDay } from '../../lib/dates';
import { choiceLabel, placementProblems } from '../../lib/placement';
import { suggestSwaps } from '../../lib/swaps';
import { useAppStore } from '../../store/appStore';
import type { Shift } from '../../types';
import { Button, Dialog } from '../ui';
import { RankChip } from './Chip';
import { rankParts, type Schedule } from './useSchedule';

const when = (shift: Shift) => `${shiftDay(shift)}, ${formatTimeRange(shift)}`;
const nameOf = (shift: Shift) => shift.role || `Shift ${shift.id}`;

/** One thing that can be picked, with everything it would cause. */
function Option({ title, detail, badge, problems, onPick }: {
  title: string;
  detail: string;
  badge: ReactNode;
  problems: string[];
  onPick: () => void;
}) {
  return (
    <li className="border-b border-line">
      <button type="button" onClick={onPick} className="flex w-full items-start justify-between gap-3 px-2 py-2.5 text-left hover:bg-surface">
        <span className="min-w-0">
          <span className="block font-semibold break-words">{title}</span>
          <span className="block text-sm text-soft">{detail}</span>
          {problems.length > 0 && <span className="block text-sm font-semibold text-bad">{problems.join(', ')}</span>}
        </span>
        {badge}
      </button>
    </li>
  );
}

function Options({ label, children }: { label: string; children: ReactNode[] }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <ul aria-label={label} className="mt-2 border-t border-line">{all ? children : children.slice(0, 6)}</ul>
      {!all && children.length > 6 && <Button look="quiet" onClick={() => setAll(true)} className="mt-1">Show all {children.length}</Button>}
    </>
  );
}

export function PersonDialog({ schedule, name, shiftId, onClose, onDone }: {
  schedule: Schedule;
  name: string;
  shiftId: string;
  onClose: () => void;
  /** Reports what was changed, once it has been. */
  onDone: (message: string, change: () => void) => void;
}) {
  const { moveAssignment, removeAssignment, swapAssignments, toggleLock } = useAppStore.getState();
  const { shifts, volunteers, settings, assignments, onShift, byName, personResult, isPinned } = schedule;
  const person = byName.get(name);
  const shift = shifts.find(s => s.id === shiftId);
  const swaps = useMemo(
    () => suggestSwaps(name, shifts, volunteers, settings, assignments),
    [name, shifts, volunteers, settings, assignments]
  );
  if (!shift || !person) return null;

  const pinned = isPinned(name, shiftId);
  const others = (personResult.get(name)?.shifts ?? []).filter(s => s.id !== shiftId);
  const targets = shifts
    .filter(s => s.id !== shiftId && !others.some(o => o.id === s.id))
    .map(s => ({
      shift: s,
      filled: onShift.get(s.id)?.length ?? 0,
      problems: placementProblems(person, s, others, shifts, settings),
      rank: person.preferences.get(s.id) ?? Infinity
    }))
    // Open places first, then whatever causes least trouble, then their own taste.
    .sort((a, b) => Number(a.filled >= a.shift.capacity) - Number(b.filled >= b.shift.capacity) ||
      a.problems.length - b.problems.length || (a.rank === b.rank ? 0 : a.rank - b.rank));

  return (
    <Dialog title={name} wide onClose={onClose}>
      <p>{nameOf(shift)}, {when(shift)}</p>
      <p className="text-soft">{choiceLabel(person, shiftId)}</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button icon={pinned ? PinOff : Pin} aria-pressed={pinned} onClick={() => toggleLock(name, shiftId)}>{pinned ? 'Unpin' : 'Pin here'}</Button>
        <Button icon={UserMinus} onClick={() => onDone(`Took ${name} off ${nameOf(shift)}`, () => removeAssignment(name, shiftId))}>Take off</Button>
      </div>

      {swaps.length > 0 && (
        <section className="mt-6">
          <h3 className="text-lg font-bold">Swaps that suit {name}</h3>
          <Options label="Swaps">
            {swaps.map(swap => {
              const give = shifts.find(s => s.id === swap.give.shiftId)!;
              const take = shifts.find(s => s.id === swap.take.shiftId)!;
              const other = swap.take.volunteerName;
              return (
                <Option
                  key={`${give.id}-${take.id}-${other}`}
                  title={`${nameOf(take)}, from ${other}`}
                  detail={`${when(take)}. ${other} takes ${nameOf(give)}: their ${choiceLabel(byName.get(other), give.id).toLowerCase()}, now ${choiceLabel(byName.get(other), take.id).toLowerCase()}`}
                  badge={<RankChip rank={rankParts(schedule, name, take.id).rank}><ArrowLeftRight aria-hidden className="mr-1 inline size-4" />{rankParts(schedule, name, take.id).rankText}</RankChip>}
                  problems={[]}
                  onPick={() => onDone(`Swapped ${name} and ${other}`, () => swapAssignments(swap.give, swap.take))}
                />
              );
            })}
          </Options>
        </section>
      )}

      <section className="mt-6">
        <h3 className="text-lg font-bold">Move to</h3>
        <Options label="Shifts to move to">
          {targets.map(({ shift: target, filled, problems }) => (
            <Option
              key={target.id}
              title={nameOf(target)}
              detail={`${when(target)}. ${filled} of ${target.capacity} filled`}
              badge={<RankChip rank={rankParts(schedule, name, target.id).rank}>{rankParts(schedule, name, target.id).rankText}</RankChip>}
              problems={filled >= target.capacity ? ['Already full', ...problems] : problems}
              onPick={() => onDone(`Moved ${name} to ${nameOf(target)}`, () => moveAssignment(name, shiftId, target.id))}
            />
          ))}
        </Options>
      </section>
    </Dialog>
  );
}

export function AddDialog({ schedule, shiftId, onClose, onDone }: {
  schedule: Schedule;
  shiftId: string;
  onClose: () => void;
  onDone: (message: string, change: () => void) => void;
}) {
  const { addAssignment } = useAppStore.getState();
  const { shifts, volunteers, settings, onShift, personResult } = schedule;
  const shift = shifts.find(s => s.id === shiftId);
  if (!shift) return null;

  const here = onShift.get(shiftId) ?? [];
  const people = volunteers
    .filter(v => !here.includes(v.name))
    .map(v => {
      const current = personResult.get(v.name);
      return {
        person: v,
        hours: current?.totalHours ?? 0,
        problems: placementProblems(v, shift, current?.shifts ?? [], shifts, settings),
        rank: v.preferences.get(shiftId) ?? Infinity
      };
    })
    .sort((a, b) => a.problems.length - b.problems.length || (a.rank === b.rank ? 0 : a.rank - b.rank) || a.hours - b.hours);

  return (
    <Dialog title={`Add to ${nameOf(shift)}`} wide onClose={onClose}>
      <p className="text-soft">{when(shift)}. {here.length} of {shift.capacity} filled</p>
      <Options label="People">
        {people.map(({ person, hours, problems }) => (
          <Option
            key={person.name}
            title={person.name}
            detail={`${formatHours(hours)} hours now`}
            badge={<RankChip rank={rankParts(schedule, person.name, shiftId).rank}>{rankParts(schedule, person.name, shiftId).rankText}</RankChip>}
            problems={problems}
            onPick={() => onDone(`Added ${person.name} to ${nameOf(shift)}`, () => addAssignment(person.name, shiftId))}
          />
        ))}
      </Options>
    </Dialog>
  );
}
