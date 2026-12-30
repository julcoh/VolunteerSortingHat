import { Shuffle } from 'lucide-react';
import { useState } from 'react';
import { startSolving } from '../lib/solver/startSolving';
import { useAppStore } from '../store/appStore';
import { Button, Confirm } from './ui';

/** Starts a run, asking first when that would throw away changes made by hand. */
export function MakeSchedule({ label, disabled = false, reshuffle = false }: {
  label: string;
  disabled?: boolean;
  /** Change the tie-breaks, so an unchanged event still gives a new schedule. */
  reshuffle?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const run = () => {
    setAsking(false);
    // Set directly: new tie-breaks do not make the schedule there is out of date.
    if (reshuffle) useAppStore.setState(s => ({ settings: { ...s.settings, seed: s.settings.seed + 1 } }));
    void startSolving();
  };
  return (
    <>
      <Button
        look="primary"
        icon={Shuffle}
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
