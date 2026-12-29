import { Shuffle, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { startSolving } from '../lib/solver/startSolving';
import { useAppStore } from '../store/appStore';
import { Button, Confirm } from './ui';

/** Starts a run, asking first when that would throw away changes made by hand. */
export function MakeSchedule({ label, look = 'primary', icon = Shuffle, disabled = false, reshuffle = false }: {
  label: string;
  look?: 'primary' | 'secondary';
  icon?: LucideIcon;
  disabled?: boolean;
  /** Change the tie-breaks, so an unchanged event still gives a new schedule. */
  reshuffle?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const run = () => {
    setAsking(false);
    const { settings, updateSettings } = useAppStore.getState();
    if (reshuffle) updateSettings({ seed: settings.seed + 1 });
    void startSolving();
  };
  return (
    <>
      <Button
        look={look}
        icon={icon}
        disabled={disabled}
        onClick={() => (useAppStore.getState().hasManualEdits() ? setAsking(true) : run())}
      >
        {label}
      </Button>
      {asking && (
        <Confirm title="Replace your changes?" action="Replace" onClose={() => setAsking(false)} onConfirm={run}>
          You changed this schedule by hand. Pinned assignments stay; everything else is worked out again.
        </Confirm>
      )}
    </>
  );
}
