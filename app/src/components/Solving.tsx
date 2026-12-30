import { useAppStore } from '../store/appStore';
import { stopSolving } from '../lib/solver/startSolving';
import { Hat } from './Hat';
import { Button } from './ui';

export function Solving() {
  const progress = useAppStore(s => s.progress);
  const percent = progress?.progress ?? 0;
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-gutter pt-section text-center">
      <Hat mood="busy" className="w-60" />
      <h1 className="mt-6 text-2xl font-bold">Sorting shifts</h1>
      <p role="status" className="mt-1 min-h-6 text-soft">{progress?.message ?? 'Getting ready'}</p>
      <div
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="mt-6 h-3 w-full overflow-hidden rounded-full bg-line"
      >
        <div className="h-full rounded-full bg-bar transition-[width] duration-500" style={{ width: `${Math.max(3, percent)}%` }} />
      </div>
      <Button onClick={stopSolving} className="mt-6">Stop</Button>
    </div>
  );
}
