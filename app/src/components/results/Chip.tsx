import { Pin } from 'lucide-react';
import type { ReactNode } from 'react';

/** How good a pick was: deeper for better, with the words always there too. */
function tone(rank: number | null | undefined): string {
  if (rank === undefined) return 'bg-surface text-soft';
  if (rank === null) return 'bg-bad-soft text-bad';
  if (rank <= 3) return 'bg-good-soft text-good';
  return rank <= 5 ? 'bg-warn-soft text-warn' : 'bg-surface text-soft';
}

export function RankChip({ rank, children }: { rank: number | null | undefined; children: ReactNode }) {
  return <span className={`inline-block rounded-md px-1.5 py-0.5 text-sm font-semibold whitespace-nowrap ${tone(rank)}`}>{children}</span>;
}

/** One assignment, as a button that opens what can be done with it. */
export function AssignmentButton({ text, rank, rankText, pinned, flagged, onClick }: {
  text: string;
  rank: number | null | undefined;
  rankText: string;
  pinned: boolean;
  /** Part of a problem listed above. */
  flagged: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex min-h-9 max-w-full items-center gap-2 rounded-lg border py-1 pr-1.5 pl-3 text-left transition-colors hover:bg-surface pointer-coarse:min-h-11 ${flagged ? 'border-2 border-bad' : 'border-edge'}`}
    >
      {pinned && <Pin aria-label="Pinned" className="size-4 shrink-0 fill-current" />}
      <span className="min-w-0 break-words">{text}</span>
      {flagged && <span className="sr-only">, has a problem</span>}
      <RankChip rank={rank}>{rankText}</RankChip>
    </button>
  );
}
