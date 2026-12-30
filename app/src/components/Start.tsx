import { ArrowRight, Download, FileSpreadsheet, Play } from 'lucide-react';
import { useRef, useState } from 'react';
import { defaultSettings } from '../lib/defaultSettings';
import { openFile } from '../lib/parser/openFile';
import { useAppStore } from '../store/appStore';
import { Hat } from './Hat';
import { Story } from './Story';
import { canOpen, showHelp } from './useAppEffects';
import { Button, Notice, ShortList } from './ui';

const TEMPLATE = '/ShiftSortingHat_InputTemplate.xlsx';

/** The way back into an event that is already open, saying which one it is. */
function Resume() {
  const people = useAppStore(s => s.volunteers.length);
  const shifts = useAppStore(s => s.shifts.length);
  const setStep = useAppStore(s => s.setStep);
  const outdated = useAppStore(s => s.resultStale);
  if (shifts === 0) return null;
  const scheduled = canOpen('results') && !outdated;
  return (
    <section aria-labelledby="resume" className="mt-6 flex max-w-lg flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-2xl bg-paper p-4 text-ink">
      <div>
        <h2 id="resume" className="text-lg font-bold">{scheduled ? 'Your schedule is ready' : 'Pick up where you left off'}</h2>
        <p className="text-sm text-soft">{people} {people === 1 ? 'person' : 'people'}, {shifts} {shifts === 1 ? 'shift' : 'shifts'}</p>
      </div>
      <Button look="primary" className="max-sm:w-full" onClick={() => setStep(scheduled ? 'results' : 'review')}>
        {scheduled ? 'Open schedule' : 'Continue'}<ArrowRight aria-hidden className="size-5" />
      </Button>
    </section>
  );
}

export function Start() {
  const setData = useAppStore(s => s.setData);
  const errors = useAppStore(s => s.parseErrors);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const fail = (message: string) => setData({ shifts: [], volunteers: [], settings: defaultSettings(), errors: [message], warnings: [] });

  const read = async (name: string, load: () => Promise<ArrayBuffer>, problem: string) => {
    setBusy(true);
    try {
      setData(openFile(name, await load()));
    } catch {
      fail(problem);
    } finally {
      setBusy(false);
    }
  };

  const open = (file: File | undefined) => {
    if (!file) return;
    if (!/\.(xlsx|xlsm|xls|ods|zip)$/i.test(file.name)) {
      fail(`${file.name} is not an Excel file. Save it as .xlsx and try again.`);
      return;
    }
    void read(file.name, () => file.arrayBuffer(), `${file.name} could not be opened. Save it again as .xlsx and try once more.`);
  };

  const trySample = () => read(TEMPLATE, async () => {
    const response = await fetch(TEMPLATE);
    if (!response.ok) throw new Error('No sample');
    return response.arrayBuffer();
  }, 'The sample could not be loaded. Check your connection and try again.');

  return (
    <>
      <div className="bg-band text-band-ink">
        <div className="page grid items-center gap-x-12 gap-y-8 pt-8 pb-12 md:grid-cols-2">
          <div>
            <h1 className="text-4xl leading-tight font-extrabold sm:text-5xl lg:text-6xl">Fair shifts for your whole crew</h1>
            <p className="mt-4 max-w-lg text-lg">
              Running a camp, festival, or fundraiser? The Shift Sorting Hat optimizes volunteer happiness and ensures all
              shifts are filled optimally. Free, no sign-up, your data stays here.
            </p>
            <Resume />
            <div className="mt-6 flex flex-wrap gap-x-6 gap-y-3">
              <Button icon={Play} onClick={trySample} disabled={busy}>Try a sample</Button>
              <a href={TEMPLATE} download className="inline-flex min-h-11 items-center gap-2 rounded-lg font-semibold underline underline-offset-4">
                <Download aria-hidden className="size-5" />Get the template
              </a>
            </div>
          </div>

          <div
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
            onDrop={e => { e.preventDefault(); setDragging(false); open(e.dataTransfer.files[0]); }}
            className={`flex flex-col items-center rounded-3xl border-3 border-dashed p-6 text-center transition-colors ${
              dragging ? 'border-action bg-paper text-ink' : 'border-band-ink/50'
            }`}
          >
            <Hat mood={busy ? 'busy' : dragging ? 'eager' : 'still'} className="w-52 sm:w-60" />
            <p className="mt-3 text-lg font-semibold">Drop your Excel file in the hat</p>
            <input
              ref={picker}
              type="file"
              accept=".xlsx,.xlsm,.xls,.ods,.zip"
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={e => { open(e.target.files?.[0]); e.target.value = ''; }}
            />
            <Button look="primary" icon={FileSpreadsheet} className="mt-4" disabled={busy} onClick={() => picker.current?.click()}>
              {busy ? 'Opening' : 'Choose a file'}
            </Button>
            <p className="mt-3 text-sm">Or an event you saved before. It never leaves this computer.</p>
            <button type="button" onClick={() => showHelp('file')} className="min-h-11 px-2 font-semibold underline underline-offset-4">What goes in the file?</button>
          </div>
        </div>
      </div>

      {errors.length > 0 && (
        <div className="page pt-8">
          <Notice tone="bad" live title="That file needs a fix"><ShortList items={errors} first={6} /></Notice>
        </div>
      )}
      <Story />
    </>
  );
}
