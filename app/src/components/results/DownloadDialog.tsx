import { CalendarDays, ClipboardCheck, FileSpreadsheet, FolderArchive, IdCard, Save, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import * as XLSX from 'xlsx';
import { buildEventFile } from '../../lib/eventFile';
import { downloadBlob, safeFilename, zipFiles, type OutputFile } from '../../lib/exports/download';
import { buildCalendar, hasCalendarDates } from '../../lib/exports/ics';
import { buildDailyRoster, buildPersonalSchedules } from '../../lib/exports/pdf';
import { buildWorkbook } from '../../lib/exports/workbook';
import { EVENT_FILE } from '../../lib/parser/openFile';
import { fileStamp } from '../../lib/runId';
import { useAppStore } from '../../store/appStore';
import { Dialog, Notice } from '../ui';
import type { Schedule } from './useSchedule';

interface Choice {
  icon: LucideIcon;
  title: string;
  detail: string;
  /** What it saves. More than one file is saved as a zip of this name. */
  zip?: string;
  files: () => OutputFile[] | Promise<OutputFile[]>;
}

const TYPES: Record<string, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf'
};

const excel = (name: string, book: XLSX.WorkBook): OutputFile =>
  ({ name, content: new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer) });
const pdf = (name: string, doc: { output(type: 'arraybuffer'): ArrayBuffer }): OutputFile =>
  ({ name, content: new Uint8Array(doc.output('arraybuffer')) });

export function DownloadDialog({ schedule, onClose }: { schedule: Schedule; onClose: () => void }) {
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const { shifts, volunteers, settings, assignments, result, metrics } = schedule;
  const stamp = fileStamp(result?.runId);

  const parts: Choice[] = [
    {
      icon: FileSpreadsheet, title: 'Spreadsheet', detail: 'The whole schedule, by shift and by person',
      files: () => [excel(`schedule_${stamp}.xlsx`, buildWorkbook({
        shifts, volunteers, settings, assignments, result, edited: useAppStore.getState().hasManualEdits()
      }))]
    },
    {
      icon: ClipboardCheck, title: 'Sign-in sheets', detail: 'PDF, a page for each day with boxes to tick',
      files: async () => [pdf(`sign-in-sheets_${stamp}.pdf`, await buildDailyRoster(shifts, assignments))]
    },
    {
      icon: IdCard, title: 'Personal schedules', detail: 'PDF, each person’s own shifts to hand out',
      files: async () => [pdf(`personal-schedules_${stamp}.pdf`, await buildPersonalSchedules(shifts, volunteers, settings, assignments))]
    }
  ];
  if (hasCalendarDates(shifts)) {
    parts.push({
      icon: CalendarDays, title: 'Calendars', detail: 'Zip, a calendar file for each person', zip: `calendars_${stamp}.zip`,
      files: () => metrics.people.filter(p => p.shifts.length > 0)
        .map(p => ({ name: `${safeFilename(p.name)}_${stamp}.ics`, content: buildCalendar(p.name, p.shifts) }))
    });
  }
  const eventFile: Choice = {
    icon: Save, title: 'Event file', detail: 'Open it here later to change anything and redo the schedule',
    files: () => {
      const { manualAssignments, locked, resultStale } = useAppStore.getState();
      return [excel(`${EVENT_FILE}_${stamp}.xlsx`, buildEventFile({ shifts, volunteers, settings, result, manual: manualAssignments, locked, stale: resultStale }))];
    }
  };
  const everything: Choice = {
    icon: FolderArchive, title: 'Everything', detail: 'Zip, all of the files below', zip: `everything_${stamp}.zip`,
    files: async () => (await Promise.all([...parts, eventFile].map(async part => {
      const made = await part.files();
      return part.zip ? made.map(file => ({ ...file, name: `calendars/${file.name}` })) : made;
    }))).flat()
  };

  const save = async ({ title, zip, files }: Choice) => {
    setFailed(false);
    setBusy(title);
    try {
      const made = await files();
      if (zip) downloadBlob(zipFiles(made), zip, 'application/zip');
      else for (const { name, content } of made) downloadBlob(content as BlobPart, name, TYPES[name.split('.').pop()!]);
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog title="Download" onClose={onClose}>
      {failed && <Notice tone="bad" live title="That download did not work">Try again, or pick another format.</Notice>}
      <p className="mb-3 text-sm text-soft">File names end in <strong className="whitespace-nowrap text-ink">{stamp}</strong>, {result?.runId ? 'the date and this schedule’s ID' : 'the date'}.</p>
      <ul className="border-t border-line">
        {[everything, eventFile, ...parts].map(choice => (
          <li key={choice.title} className="border-b border-line">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void save(choice)}
              className="flex w-full items-center gap-4 px-2 py-3 text-left hover:bg-surface"
            >
              <choice.icon aria-hidden className="size-6 shrink-0" />
              <span>
                <span className="block font-semibold">{choice.title}</span>
                <span className="block text-sm text-soft">{busy === choice.title ? 'Preparing' : choice.detail}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
