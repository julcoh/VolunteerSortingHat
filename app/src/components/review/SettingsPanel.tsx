import { WandSparkles } from 'lucide-react';
import { formatHours } from '../../lib/dates';
import { useAppStore } from '../../store/appStore';
import { Button, Field, NumberInput, Switch } from '../ui';

/** Written in simplified technical English: short sentences, one idea each, and a little fun. */
const TIPS = {
  least: 'Each person gets this many hours or more, if they are there long enough. Hours that they worked before also count. No free rides.',
  most: 'This is the limit for each person. If the hat cannot fill all the slots, it increases this limit and tells you.',
  shifts: 'This is the limit for each person. Long and short shifts count the same. Even heroes need a nap.',
  promise: 'Each person who sent a list gets one or more of these choices. A small number makes people happy, but it makes the hat sweat.',
  backToBack: 'Avoid: the hat uses them only when the other options are worse. Never: the hat does not use them, but a full schedule can become impossible.',
  rest: 'Two shifts with this much rest or less are back-to-back. People need time to eat, sit down and find their shoes.',
  even: 'Two long shifts can have the same hours as four short shifts. This setting keeps the number of shifts almost equal. A few people can lose their first choice.'
};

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
        <h2 id="rules" tabIndex={-1} className="scroll-mt-6 text-2xl font-bold sm:text-3xl outline-none">Rules</h2>
        {changed && <Button look="quiet" icon={WandSparkles} onClick={restore}>Use suggested</Button>}
      </div>
      <div className="mt-4 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Least hours each" tip={TIPS.least} hint={`Suggested: ${formatHours(suggested.min)}`}>
          {ids => (
            <NumberInput
              id={ids.id} aria-describedby={ids.describedBy} step={0.5} value={settings.minPoints} className="w-full"
              // Moving one end of the range leaves the other where it was.
              onChange={min => update({ minPoints: min, maxOver: Math.max(0, max - min) })}
            />
          )}
        </Field>
        <Field label="Most hours each" tip={TIPS.most} hint={`Suggested: ${formatHours(suggested.max)}`}>
          {ids => (
            <NumberInput
              id={ids.id} aria-describedby={ids.describedBy} step={0.5} min={settings.minPoints} value={max} className="w-full"
              onChange={value => update({ maxOver: value - settings.minPoints })}
            />
          )}
        </Field>
        <Field label="Most shifts each" tip={TIPS.shifts} hint={`Suggested: ${suggested.shifts}`}>
          {ids => (
            <NumberInput
              id={ids.id} aria-describedby={ids.describedBy} min={1} value={settings.maxShifts} className="w-full"
              onChange={maxShifts => update({ maxShifts })}
            />
          )}
        </Field>
        <Field label="Everyone gets at least one of" tip={TIPS.promise} hint={suggested.guarantee > 0 ? `Suggested: their top ${suggested.guarantee}` : 'Suggested: no promise'}>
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
        <Field label="Back-to-back shifts" tip={TIPS.backToBack}>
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
        <Field label="Rest between shifts, in hours" tip={TIPS.rest} hint="This or less counts as back-to-back">
          {ids => (
            <NumberInput
              id={ids.id} aria-describedby={ids.describedBy} step={0.5} max={24} value={settings.backToBackGap} className="w-full"
              onChange={backToBackGap => update({ backToBackGap })}
            />
          )}
        </Field>
        <Field label="Even out shift counts" tip={TIPS.even} hint="Everyone gets about the same number">
          {ids => <Switch id={ids.id} aria-describedby={ids.describedBy} on={settings.evenShifts} onChange={evenShifts => update({ evenShifts })} />}
        </Field>
      </div>
    </section>
  );
}
