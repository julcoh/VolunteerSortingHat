import { Check, Copy, Download, FileCheck, FileSpreadsheet } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { downloadBlob } from '../lib/exports/download';
import { parseExcelFile } from '../lib/parser/excelParser';
import { convertSignups, formOptions, normalizeLabel, type ConversionResult } from '../lib/parser/signupConverter';
import { useAppStore } from '../store/appStore';
import { AnswerFormat } from './AnswerFormat';
import { BackLink, Button, Field, Notice, ShortList } from './ui';

interface Picked {
  name: string;
  buffer: ArrayBuffer;
  isCsv: boolean;
}

function PickFile({ title, hint, file, onPick }: {
  title: string;
  hint: string;
  file: Picked | null;
  onPick: (file: Picked) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const take = async (chosen: File | undefined) => {
    if (chosen) onPick({ name: chosen.name, buffer: await chosen.arrayBuffer(), isCsv: /\.(csv|txt)$/i.test(chosen.name) });
  };
  return (
    <div
      onDragOver={e => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files[0]); }}
      className={`min-w-0 rounded-2xl border-2 p-6 ${file ? 'border-good' : 'border-dashed border-edge'} ${over ? 'bg-surface' : ''}`}
    >
      <h2 className="text-lg font-bold">{title}</h2>
      <p className="mt-1 text-soft">{hint}</p>
      <input ref={input} type="file" accept=".csv,.xlsx,.xls" className="sr-only" tabIndex={-1} aria-hidden
        onChange={e => { void take(e.target.files?.[0]); e.target.value = ''; }} />
      <Button icon={file ? FileCheck : FileSpreadsheet} onClick={() => input.current?.click()} className="mt-4 max-w-full">
        <span className="truncate">{file ? file.name : 'Choose a file'}</span>
      </Button>
    </div>
  );
}

/** The wording for each shift, to paste into the form. */
function FormOptions({ options }: { options: string[] }) {
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(options.join('\n'));
      setCopied(true);
    } catch {
      box.current?.select(); // Copying was refused: leave it selected to copy by hand.
    }
  };
  return (
    <section aria-labelledby="options">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="options" className="text-2xl font-bold sm:text-3xl">Options for your form</h2>
          <p className="mt-1 text-soft">Still making the form? Paste these {options.length} into each choice question.</p>
        </div>
        <Button icon={copied ? Check : Copy} onClick={() => void copy()}><span aria-live="polite">{copied ? 'Copied' : 'Copy options'}</span></Button>
      </div>
      <textarea ref={box} readOnly aria-labelledby="options" rows={Math.min(8, options.length)} value={options.join('\n')}
        className="input mt-4 h-auto w-full py-2 text-sm" />
    </section>
  );
}

/** Which columns hold names and choices: worked out, but correctable. */
function ColumnChoice({ result, onName, onChoices }: {
  result: ConversionResult;
  onName: (name: string) => void;
  onChoices: (choices: string[]) => void;
}) {
  const { headers, name, choices } = result.columns;
  const others = headers.filter(h => h !== name);
  return (
    <section aria-labelledby="columns">
      <h2 id="columns" className="text-2xl font-bold sm:text-3xl">Columns in the answers</h2>
      <div className="mt-4 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Name">
          {ids => (
            <select id={ids.id} className="input w-full" value={name} onChange={e => onName(e.target.value)}>
              {!name && <option value="">Pick a column</option>}
              {headers.map(h => <option key={h}>{h}</option>)}
            </select>
          )}
        </Field>
        {[...choices, ''].slice(0, Math.max(1, others.length)).map((choice, i) => (
          <Field key={i} label={`Choice ${i + 1}`}>
            {ids => (
              <select
                id={ids.id} className="input w-full" value={choice}
                onChange={e => {
                  const picked = e.target.value;
                  const next = choices.map(c => (c === picked ? choice : c));
                  if (i < next.length) next[i] = picked;
                  else next.push(picked);
                  onChoices(next.filter(Boolean));
                }}
              >
                <option value="">None</option>
                {others.map(h => <option key={h}>{h}</option>)}
              </select>
            )}
          </Field>
        ))}
      </div>
    </section>
  );
}

export function ConvertSignups() {
  const setStep = useAppStore(s => s.setStep);
  const setData = useAppStore(s => s.setData);
  const [shifts, setShifts] = useState<Picked | null>(null);
  const [answers, setAnswers] = useState<Picked | null>(null);
  const [nameColumn, setNameColumn] = useState<string>();
  const [choiceColumns, setChoiceColumns] = useState<string[]>();
  const [matches, setMatches] = useState<Record<string, string>>({});

  const result = useMemo(
    () => (shifts && answers
      ? convertSignups(shifts.buffer, shifts.isCsv, answers.buffer, { signupIsCsv: answers.isCsv, nameColumn, choiceColumns, matches })
      : null),
    [shifts, answers, nameColumn, choiceColumns, matches]
  );
  const offered = useMemo(() => (shifts ? formOptions(shifts.buffer, shifts.isCsv) : null), [shifts]);
  const errors = result?.errors ?? offered?.errors ?? [];
  const ready = result !== null && result.errors.length === 0;

  // One entry per wording, since many people pick the same option.
  const missing = useMemo(() => {
    const byWording = new Map<string, { label: string; people: Set<string> }>();
    for (const { label, volunteer } of result?.unmatched ?? []) {
      const key = normalizeLabel(label);
      const entry = byWording.get(key) ?? { label, people: new Set<string>() };
      entry.people.add(volunteer);
      byWording.set(key, entry);
    }
    return [...byWording].sort((a, b) => b[1].people.size - a[1].people.size);
  }, [result]);

  return (
    <div className="page space-y-section pt-8">
      <div>
        <BackLink onClick={() => setStep('upload')}>Back</BackLink>
        <h1 className="text-3xl font-extrabold sm:text-4xl">Turn form answers into a file</h1>
        <p className="mt-2 max-w-2xl text-lg">Give it your shifts and the answers you downloaded from the form. It works out who wants which shift.</p>
        <div className="mt-8 grid gap-6 md:grid-cols-2">
          <PickFile title="Your shifts" hint="The Shifts sheet from the template, as Excel or CSV" file={shifts}
            onPick={f => { setShifts(f); setMatches({}); }} />
          <PickFile title="The form’s answers" hint="One row per person, as Excel or CSV" file={answers}
            onPick={f => { setAnswers(f); setNameColumn(undefined); setChoiceColumns(undefined); setMatches({}); }} />
        </div>
      </div>

      {errors.length > 0 && (
        <Notice tone="bad" live title="These files need a fix"><ShortList items={errors} /></Notice>
      )}
      {result && result.columns.headers.length > 0 && (
        <ColumnChoice
          result={result}
          onName={name => { setNameColumn(name); setChoiceColumns(result.columns.choices.filter(c => c !== name)); }}
          onChoices={setChoiceColumns}
        />
      )}

      {/* Below the files, so nothing moves when it goes. */}
      {!answers && offered && offered.options.length > 0 && <FormOptions key={shifts?.name} options={offered.options} />}
      {!ready && (
        <section aria-labelledby="format">
          <h2 id="format" className="mb-4 text-2xl font-bold sm:text-3xl">What the answers should look like</h2>
          <div className="text-soft"><AnswerFormat /></div>
        </section>
      )}

      {ready && (
        <>
          {missing.length > 0 && (
            <section aria-labelledby="missing">
              <h2 id="missing" className="text-2xl font-bold sm:text-3xl">Match these to a shift</h2>
              <p className="mt-1 text-soft">These do not name exactly one shift, and are ignored unless you match them.</p>
              <ul className="mt-4 border-t border-line">
                {missing.map(([key, { label, people }], i) => (
                  <li key={key} className="grid items-center gap-x-6 gap-y-2 border-b border-line py-3 sm:grid-cols-2">
                    <label htmlFor={`match-${i}`}>
                      <span className="font-semibold break-words">{label}</span>
                      <span className="block text-sm text-soft">{people.size > 2 ? `${people.size} people` : [...people].join(', ')}</span>
                    </label>
                    <select id={`match-${i}`} className="input w-full" value="" onChange={e => setMatches({ ...matches, [key]: e.target.value })}>
                      <option value="">Ignore</option>
                      {result.shifts.map(s => <option key={s.id} value={s.id}>{s.label} ({s.id})</option>)}
                    </select>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {result.warnings.length > 0 && (
            <Notice tone="warn" title="Worth a look"><ShortList items={result.warnings} /></Notice>
          )}
          <Notice
            tone="good"
            live
            title={`${result.volunteers.length} people and ${result.matchedCount} choices ready`}
            action={
              <div className="flex flex-wrap gap-3">
                <Button icon={Download} onClick={() => downloadBlob(result.workbook, 'ShiftSortingHat_Input.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}>Download</Button>
                <Button look="primary" onClick={() => setData(parseExcelFile(result.workbook))}>Continue</Button>
              </div>
            }
          />
        </>
      )}
    </div>
  );
}
