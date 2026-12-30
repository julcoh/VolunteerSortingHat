import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, CircleCheck, CircleHelp, Info, OctagonAlert, TriangleAlert, X, type LucideIcon } from 'lucide-react';

type ButtonLook = 'primary' | 'secondary' | 'quiet' | 'danger';

const BUTTON_LOOKS: Record<ButtonLook, string> = {
  primary: 'bg-action text-on-action hover:bg-action-hover disabled:bg-line disabled:text-soft',
  secondary: 'border border-edge bg-paper text-ink hover:bg-surface disabled:text-soft',
  quiet: 'text-ink hover:bg-surface disabled:text-soft',
  danger: 'border border-bad text-bad hover:bg-bad-soft'
};

export function Button({ look = 'secondary', icon: Icon, className = '', children, ...rest }: {
  look?: ButtonLook;
  icon?: LucideIcon;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 py-2 font-semibold transition-colors ${BUTTON_LOOKS[look]} ${className}`}
      {...rest}
    >
      {Icon && <Icon aria-hidden className="size-5 shrink-0" />}
      {children}
    </button>
  );
}

/** A button that is only a picture, so its name is spoken instead of shown. */
export function IconButton({ label, icon: Icon, className = '', ...rest }: {
  label: string;
  icon: LucideIcon;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-surface ${className}`}
      {...rest}
    >
      <Icon aria-hidden className="size-5" />
    </button>
  );
}

/** The way back at the top of a page, with its words on the same lines as the page's own. */
export function BackLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return <Button look="quiet" icon={ArrowLeft} onClick={onClick} className="-mt-2.5 mb-2 -ml-4">{children}</Button>;
}

type Tone = 'good' | 'info' | 'warn' | 'bad';

const TONES: Record<Tone, { box: string; mark: string; icon: LucideIcon }> = {
  good: { box: 'bg-good-soft', mark: 'text-good', icon: CircleCheck },
  info: { box: 'bg-surface', mark: 'text-soft', icon: Info },
  warn: { box: 'bg-warn-soft', mark: 'text-warn', icon: TriangleAlert },
  bad: { box: 'bg-bad-soft', mark: 'text-bad', icon: OctagonAlert }
};

/** A message with its own icon, so the tone never rests on colour alone. */
export function Notice({ tone, title, children, action, live = false }: {
  tone: Tone;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  /** Announce it to screen readers when it appears. */
  live?: boolean;
}) {
  const { box, mark, icon: Icon } = TONES[tone];
  return (
    <div role={live ? (tone === 'bad' ? 'alert' : 'status') : undefined} className={`flex flex-wrap gap-x-4 gap-y-3 rounded-xl p-4 ${children ? 'items-start' : 'items-center'} ${box}`}>
      <div className="flex min-w-0 flex-1 basis-64 gap-3">
        <Icon aria-hidden className={`mt-0.5 size-5 shrink-0 ${mark}`} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{title}</p>
          {children && <div className="mt-1 text-sm">{children}</div>}
        </div>
      </div>
      {action}
    </div>
  );
}

/** A list that starts short, for details that may run to dozens of lines. */
export function ShortList({ items, first = 4 }: { items: string[]; first?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, first);
  return (
    <>
      <ul className="space-y-0.5">
        {shown.map((item, i) => <li key={i} className="break-words">{item}</li>)}
      </ul>
      {items.length > first && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          aria-expanded={all}
          className="mt-1 min-h-8 font-semibold underline underline-offset-2 pointer-coarse:min-h-11"
        >
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </>
  );
}

export function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group border-b border-line">
      <summary className="flex min-h-12 list-none items-center justify-between gap-4 py-3 font-semibold [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown aria-hidden className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3 pb-5 text-soft">{children}</div>
    </details>
  );
}

/** A real modal: focus stays inside, Escape closes it, focus returns after. */
export function Dialog({ title, onClose, children, wide = false }: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={e => { e.preventDefault(); onClose(); }}
      onClick={e => { if (e.target === ref.current) onClose(); }}
      className={`m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-hidden rounded-2xl border border-line bg-paper p-0 text-ink ${wide ? 'max-w-2xl' : 'max-w-md'}`}
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <div className="flex items-center justify-between gap-4 pt-3 pr-3 pl-5">
          <h2 id={titleId} className="min-w-0 text-xl font-bold break-words">{title}</h2>
          <IconButton label="Close" icon={X} onClick={onClose} />
        </div>
        <div className="overflow-y-auto px-5 pt-2 pb-5">{children}</div>
      </div>
    </dialog>
  );
}

export function Confirm({ title, children, action, onConfirm, onClose }: {
  title: string;
  children: ReactNode;
  action: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{children}</p>
      <div className="mt-5 flex flex-wrap justify-end gap-3">
        <Button onClick={onClose}>Cancel</Button>
        <Button look="danger" onClick={onConfirm}>{action}</Button>
      </div>
    </Dialog>
  );
}

/** Tabs that follow the usual keyboard pattern: arrows move between them. */
export function Tabs<T extends string>({ label, tabs, value, onChange, children }: {
  label: string;
  tabs: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  children: ReactNode;
}) {
  const base = useId();
  const move = (event: React.KeyboardEvent) => {
    const at = tabs.findIndex(t => t.id === value);
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : step ? (at + step + tabs.length) % tabs.length : null;
    if (target === null) return;
    event.preventDefault();
    onChange(tabs[target].id);
    document.getElementById(`${base}-${tabs[target].id}`)?.focus();
  };
  return (
    <div>
      <div role="tablist" aria-label={label} onKeyDown={move} className="flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map(tab => (
          <button
            key={tab.id}
            id={`${base}-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={tab.id === value}
            aria-controls={`${base}-panel`}
            tabIndex={tab.id === value ? 0 : -1}
            onClick={() => onChange(tab.id)}
            // The row scrolls sideways, so an outline outside the tab would be cut off.
            className={`-mb-px min-h-11 border-b-3 px-4 font-semibold whitespace-nowrap focus-visible:-outline-offset-3 ${
              tab.id === value ? 'border-action text-ink' : 'border-transparent text-soft hover:text-ink'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-${value}`} className="pt-6">{children}</div>
    </div>
  );
}

/** A longer explanation behind a small button. Opens on hover, focus or tap; Escape closes it. */
function Tip({ about, children }: { about: string; children: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [kept, setKept] = useState(false);
  const open = near || kept;
  useEffect(() => {
    if (!open) return;
    const close = () => { setNear(false); setKept(false); };
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close(); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <span
      ref={box}
      onPointerEnter={e => { if (e.pointerType === 'mouse') setNear(true); }}
      onPointerLeave={() => setNear(false)}
    >
      <button
        type="button"
        aria-label={`About: ${about}`}
        aria-describedby={open ? id : undefined}
        onClick={() => setKept(!kept)}
        onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setNear(true); }}
        onBlur={() => { setNear(false); setKept(false); }}
        className="-my-3 inline-flex size-11 items-center justify-center rounded-lg align-middle text-soft hover:text-ink"
      >
        <CircleHelp aria-hidden className="size-5" />
      </button>
      {open && (
        // Padding, not margin, so the pointer can cross onto the text.
        <span id={id} role="tooltip" className="absolute inset-x-0 bottom-full z-10 block pb-1">
          <span className="block rounded-xl border border-edge bg-paper p-3 text-sm font-normal text-ink shadow-lg">{children}</span>
        </span>
      )}
    </span>
  );
}

/** On or off. The word is always shown, so it never rests on colour or position. */
export function Switch({ on, onChange, ...rest }: {
  on: boolean;
  onChange: (on: boolean) => void;
  id?: string;
  'aria-describedby'?: string;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex min-h-11 items-center gap-3 rounded-lg pr-2 font-semibold" {...rest}>
      <span aria-hidden className={`flex h-7 w-12 items-center rounded-full border-2 px-0.5 transition-colors ${on ? 'justify-end border-action bg-action' : 'border-edge bg-paper'}`}>
        <span className={`size-5 rounded-full ${on ? 'bg-on-action' : 'bg-edge'}`} />
      </span>
      <span aria-hidden>{on ? 'On' : 'Off'}</span>
    </button>
  );
}

export function Field({ label, hint, tip, children }: {
  label: string;
  hint?: ReactNode;
  /** A longer explanation, behind a small button beside the label. */
  tip?: ReactNode;
  children: (ids: { id: string; describedBy: string | undefined }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="relative">
      <div className="mb-1">
        <label htmlFor={id} className="font-semibold">{label}</label>
        {tip && <Tip about={label}>{tip}</Tip>}
      </div>
      {children({ id, describedBy: hint ? `${id}-hint` : undefined })}
      {hint && <p id={`${id}-hint`} className="mt-1 text-sm text-soft">{hint}</p>}
    </div>
  );
}

/**
 * A number box that never passes on something unusable.
 *
 * Typing is free; only valid numbers reach the app, and leaving the box with
 * anything else puts the last good value back.
 */
export function NumberInput({ value, onChange, min = 0, max = 9999, step = 1, label, className = '', ...rest }: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Spoken name, for boxes inside a table with no visible label of their own. */
  label?: string;
  id?: string;
  className?: string;
  'aria-describedby'?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const read = (text: string) => {
    const number = Number(text);
    const usable = text.trim() !== '' && Number.isFinite(number) && number >= min && number <= max;
    return usable && (step !== 1 || Number.isInteger(number)) ? number : null;
  };
  const invalid = draft !== null && read(draft) === null;
  return (
    <input
      type="number"
      inputMode={step === 1 ? 'numeric' : 'decimal'}
      min={min}
      max={max}
      step={step}
      value={draft ?? value}
      aria-label={label}
      aria-invalid={invalid || undefined}
      onChange={e => {
        setDraft(e.target.value);
        const next = read(e.target.value);
        if (next !== null && next !== value) onChange(next);
      }}
      onBlur={() => setDraft(null)}
      className={`input tabular-nums ${invalid ? 'border-2 border-bad' : ''} ${className}`}
      {...rest}
    />
  );
}
