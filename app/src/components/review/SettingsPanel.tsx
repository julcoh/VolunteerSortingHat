import { WandSparkles } from 'lucide-react';
import { formatHours } from '../../lib/dates';
import { useAppStore } from '../../store/appStore';
import { Button, Field, NumberInput, Switch } from '../ui';

export function SettingsPanel() {
  const settings = useAppStore(s => s.settings);
  const update = useAppStore(s => s.updateSettings);
  const restore = useAppStore(s => s.restoreRecommended);

  const suggested = {
    min: settings.detectedMinPoints.recommended,
    max: settings.detectedMinPoints.recommended + settings.detectedMaxOver.recommended,
    shifts: settings.detectedMaxShifts.recommended,
    guarantee: settings.detectedGuarantee
  };
  const max = settings.minPoints + settings.maxOver;
  const changed = settings.minPoints !== suggested.min || max !== suggested.max ||
    settings.maxShifts !== suggested.shifts || settings.guaranteeLevel !== suggested.guarantee;
  const promises = Array.from({ length: Math.max(10, suggested.guarantee, settings.guaranteeLevel) }, (_, i) => i + 1);

  return (
    <section aria-labelledby="rules">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4">
        <h2 id="rules" tabIndex={-1} className="scroll-mt-6 text-2xl font-bold outline-none">Rules</h2>
        {changed && <Button look="quiet" icon={WandSparkles} onClick={restore}>Use suggested</Button>}
      </div>
      <div className="mt-3 grid gap-x-6 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Least hours each" hint={`Suggested: ${formatHours(suggested.min)}`}>
          {ids => (
            <NumberInput
              id={ids.id} aria-describedby={ids.describedBy} step={0.5} value={settings.minPoints} className="w-full"
              // Moving one end of the range leaves the other where it was.
              onChange={min => update({ minPoints: min, maxOver: Math.max(0, max - min) })}
            />
          )}
        </Field>
        <Field label="Most hours each" hint={`Suggested: ${formatHours(suggested.max)}`}>
          {ids => (
            <NumberInput
              id={ids.id} aria-describedby={ids.describedBy} step={0.5} min={settings.minPoints} value={max} className="w-full"
              onChange={value => update({ maxOver: value - settings.minPoints })}
            />
          )}
        </Field>
        <Field label="Most shifts each" hint={`Suggested: ${suggested.shifts}`}>
          {ids => (
            <NumberInput
              id={ids.id} aria-describedby={ids.describedBy} min={1} value={settings.maxShifts} className="w-full"
              onChange={maxShifts => update({ maxShifts })}
            />
          )}
        </Field>
        <Field label="Everyone gets at least one of" hint={suggested.guarantee > 0 ? `Suggested: their top ${suggested.guarantee}` : 'Suggested: no promise'}>
          {ids => (
            <select
              id={ids.id} aria-describedby={ids.describedBy} value={settings.guaranteeLevel} className="input w-full"
              onChange={e => update({ guaranteeLevel: Number(e.target.value) })}
            >
              {promises.map(n => <option key={n} value={n}>{n === 1 ? 'Their first choice' : `Their top ${n}`}</option>)}
              <option value={0}>No promise</option>
            </select>
          )}
        </Field>
        <Field label="Back-to-back shifts">
          {ids => (
            <select
              id={ids.id} value={settings.forbidBackToBack ? 'never' : 'avoid'} className="input w-full"
              onChange={e => update({ forbidBackToBack: e.target.value === 'never' })}
            >
              <option value="avoid">Avoid</option>
              <option value="never">Never</option>
            </select>
          )}
        </Field>
        <Field label="Rest between shifts, in hours" hint="Any less counts as back-to-back">
          {ids => (
            <NumberInput
              id={ids.id} aria-describedby={ids.describedBy} step={0.5} max={24} value={settings.backToBackGap} className="w-full"
              onChange={backToBackGap => update({ backToBackGap })}
            />
          )}
        </Field>
        <Field
          label="Even out shift counts" hint="Everyone gets about the same number"
          tip="Without this, one person can get two long shifts while another gets four short ones for the same hours. Evening that out can cost a few people their first choice. Every slot is still filled, and the least lucky person does just as well."
        >
          {ids => <Switch id={ids.id} aria-describedby={ids.describedBy} on={settings.evenShifts} onChange={evenShifts => update({ evenShifts })} />}
        </Field>
      </div>
    </section>
  );
}
