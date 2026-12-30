import { useMemo } from 'react';
import { formatHours } from '../../lib/dates';
import { checkInput } from '../../lib/inputChecks';
import { useAppStore } from '../../store/appStore';
import { MakeSchedule } from '../MakeSchedule';
import { Button, Notice, ShortList } from '../ui';
import { BlockRules } from './BlockRules';
import { DataTables } from './DataTables';
import { SettingsPanel } from './SettingsPanel';

/** Why the last run came back empty-handed, until something is changed. */
function LastRun() {
  const result = useAppStore(s => s.solverResult);
  const stale = useAppStore(s => s.resultStale);
  if (!result || stale || result.status === 'optimal' || result.status === 'feasible') return null;
  const issues = result.infeasibilityDiagnosis?.issues ?? [];
  return (
    <Notice tone="bad" live title={result.status === 'error' ? 'The schedule could not be made' : 'No schedule fits these rules'}>
      {issues.length > 0 ? (
        <ul className="space-y-2">
          {issues.map((issue, i) => <li key={i}>{issue.description} <strong>{issue.suggestion}</strong></li>)}
        </ul>
      ) : (
        <p>{result.message ?? result.infeasibilityDiagnosis?.summary ?? 'Try allowing more hours or shifts per person.'}</p>
      )}
    </Notice>
  );
}

export function Review() {
  const { shifts, volunteers, settings, parseWarnings, solverResult, resultStale, locked, setStep } = useAppStore();
  const issues = useMemo(() => checkInput(shifts, volunteers, settings), [shifts, volunteers, settings]);
  const errors = issues.filter(i => i.severity === 'error');
  const warnings = issues.filter(i => i.severity === 'warning');
  const slots = shifts.reduce((sum, s) => sum + s.capacity, 0);
  const hours = shifts.reduce((sum, s) => sum + s.capacity * s.points, 0);
  const hasSchedule = solverResult?.status === 'optimal' || solverResult?.status === 'feasible';
  const upToDate = hasSchedule && !resultStale;

  return (
    <>
      <div className="page space-y-section pt-8">
        <div>
          <h1 className="text-3xl font-extrabold sm:text-4xl">Check your event</h1>
          <p className="mt-2 text-lg text-soft">
            {volunteers.length} people for {slots} slots across {shifts.length} shifts, {formatHours(hours)} hours in all
          </p>
          <div className="mt-8 space-y-3 empty:hidden">
            <LastRun />
            {errors.map(issue => (
              <Notice key={issue.title} tone="bad" title={issue.title}><ShortList items={issue.details} /></Notice>
            ))}
            {parseWarnings.length > 0 && (
              <Notice tone="warn" title="Worth a look in your file"><ShortList items={parseWarnings} /></Notice>
            )}
            {warnings.length > 0 && (
              <div className={`grid gap-3 ${warnings.length > 1 ? 'md:grid-cols-2' : ''}`}>
                {warnings.map(issue => (
                  <Notice key={issue.title} tone="warn" title={issue.title}><ShortList items={issue.details} first={3} /></Notice>
                ))}
              </div>
            )}
            {issues.length === 0 && parseWarnings.length === 0 && <Notice tone="good" title="No problems found" />}
          </div>
        </div>
        <SettingsPanel />
        <BlockRules />
        <DataTables />
      </div>

      <div className="sticky bottom-0 z-10 mt-section border-t border-line bg-paper">
        <div className="page flex flex-wrap items-center justify-end gap-3 py-3">
          {errors.length > 0
            ? <p className="mr-auto font-semibold text-bad">Fix what is marked in red first</p>
            : locked.length > 0 && <p className="mr-auto text-soft">{locked.length} pinned {locked.length === 1 ? 'assignment' : 'assignments'} will stay</p>}
          {upToDate && <Button onClick={() => setStep('results')}>Back to schedule</Button>}
          {/* With nothing changed, the same schedule again would be no use to anyone. */}
          <MakeSchedule label={hasSchedule ? 'Redo the schedule' : 'Make the schedule'} reshuffle={upToDate} disabled={errors.length > 0} />
        </div>
      </div>
    </>
  );
}
