import { Download, PinOff, SlidersHorizontal, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import { formatHours } from '../../lib/dates';
import { describeAdjustments } from '../../lib/exports/workbook';
import { useAppStore } from '../../store/appStore';
import type { Assignment } from '../../types';
import { MakeSchedule } from '../MakeSchedule';
import { Button, IconButton, Notice, ShortList, Tabs } from '../ui';
import { showSettings } from '../useAppEffects';
import { DownloadDialog } from './DownloadDialog';
import { AddDialog, PersonDialog } from './EditDialogs';
import { NumbersView } from './NumbersView';
import { PeopleView } from './PeopleView';
import { ScheduleView } from './ScheduleView';
import { useSchedule, type Selection } from './useSchedule';

interface Change {
  message: string;
  /** How things were, for putting back. */
  before: { manualAssignments: Assignment[] | null; locked: Assignment[] };
}

export function Results() {
  const schedule = useSchedule();
  const { metrics, issues, result, settings, pins } = schedule;
  const stale = useAppStore(s => s.resultStale);
  const edited = useAppStore(s => s.hasManualEdits());
  const { resetAssignments, clearLocks } = useAppStore.getState();
  const [tab, setTab] = useState<'schedule' | 'people' | 'numbers'>('schedule');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [change, setChange] = useState<Change | null>(null);

  const apply = (message: string, act: () => void) => {
    const { manualAssignments, locked } = useAppStore.getState();
    act();
    setChange({ message, before: { manualAssignments, locked } });
    setSelection(null);
  };

  const errors = issues.filter(i => i.severity === 'error').map(i => i.message);
  const warnings = issues.filter(i => i.severity === 'warning').map(i => i.message);
  const adjustments = describeAdjustments(result, settings);
  const open = metrics.slots - metrics.filledSlots;

  const facts: [string, string][] = [
    ['Got their first choice', `${metrics.gotFirstChoice} of ${metrics.ranked}`],
    ['Got a top 3 choice', `${metrics.gotTopThree} of ${metrics.ranked}`],
    ['Hours each', metrics.leastHours === metrics.mostHours ? formatHours(metrics.leastHours) : `${formatHours(metrics.leastHours)} to ${formatHours(metrics.mostHours)}`],
    ['Back-to-back shifts', String(metrics.backToBack)]
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 pt-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-extrabold">
          {open === 0 ? `All ${metrics.slots} slots filled` : `${open} of ${metrics.slots} slots still open`}
        </h1>
        <div className="flex flex-wrap gap-3">
          <Button icon={SlidersHorizontal} onClick={showSettings}>Change settings</Button>
          <Button look="primary" icon={Download} onClick={() => setDownloading(true)}>Download</Button>
        </div>
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-x-8 gap-y-3 sm:flex sm:flex-wrap sm:gap-x-12">
        {facts.map(([name, value]) => (
          <div key={name} className="flex flex-col-reverse">
            <dt className="text-sm text-soft">{name}</dt>
            <dd className="font-display text-2xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-6 space-y-3 empty:hidden">
        {stale && <Notice tone="warn" title="Your event or settings changed after this schedule was made" action={<MakeSchedule label="Update schedule" />} />}
        {adjustments.length > 0 && (
          <Notice tone="warn" title="Rules loosened to fill every shift"><ShortList items={adjustments} /></Notice>
        )}
        {errors.length > 0 && <Notice tone="bad" title={errors.length === 1 ? 'One problem' : `${errors.length} problems`}><ShortList items={errors} first={3} /></Notice>}
        {warnings.length > 0 && <Notice tone="warn" title="Worth a look"><ShortList items={warnings} first={3} /></Notice>}
        {result?.timeLimited && !edited && <Notice tone="info" title="The search ran out of time, so a slightly better schedule may exist" />}
        {(edited || pins > 0) && (
          <Notice
            tone="info"
            title={[edited && 'Changed by hand', pins > 0 && `${pins} pinned`].filter(Boolean).join(', ')}
            action={
              <div className="flex flex-wrap gap-2">
                {pins > 0 && <Button icon={PinOff} onClick={() => apply('Removed all pins', clearLocks)}>Unpin all</Button>}
                {edited && <Button icon={Undo2} onClick={() => apply('Undid every change', resetAssignments)}>Undo all changes</Button>}
              </div>
            }
          />
        )}
      </div>

      <div className="mt-8">
        <Tabs
          label="Views"
          value={tab}
          onChange={setTab}
          tabs={[{ id: 'schedule', label: 'By shift' }, { id: 'people', label: 'By person' }, { id: 'numbers', label: 'Numbers' }]}
        >
          {tab === 'schedule' && <ScheduleView schedule={schedule} onSelect={setSelection} />}
          {tab === 'people' && <PeopleView schedule={schedule} onSelect={setSelection} />}
          {tab === 'numbers' && <NumbersView schedule={schedule} />}
        </Tabs>
      </div>

      {selection?.name !== undefined && (
        <PersonDialog schedule={schedule} name={selection.name} shiftId={selection.shiftId} onClose={() => setSelection(null)} onDone={apply} />
      )}
      {selection && selection.name === undefined && (
        <AddDialog schedule={schedule} shiftId={selection.shiftId} onClose={() => setSelection(null)} onDone={apply} />
      )}
      {downloading && <DownloadDialog schedule={schedule} onClose={() => setDownloading(false)} />}

      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-4">
        {change && (
          <div className="pointer-events-auto flex max-w-full items-center gap-2 rounded-xl bg-action py-1 pr-1 pl-4 text-on-action shadow-lg">
            <span className="min-w-0 break-words">{change.message}</span>
            <button
              type="button"
              onClick={() => { useAppStore.setState(change.before); setChange(null); }}
              className="min-h-11 px-3 font-bold underline underline-offset-4"
            >
              Undo
            </button>
            <IconButton label="Dismiss" icon={X} onClick={() => setChange(null)} className="hover:bg-action-hover" />
          </div>
        )}
      </div>
    </div>
  );
}
