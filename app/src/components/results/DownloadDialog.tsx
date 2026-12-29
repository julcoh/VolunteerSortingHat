import { CalendarDays, ClipboardCheck, FileSpreadsheet, IdCard, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import * as XLSX from 'xlsx';
import { downloadBlob, safeFilename, zipFiles } from '../../lib/exports/download';
import { buildCalendar, hasCalendarDates } from '../../lib/exports/ics';
import { buildDailyRoster, buildPersonalSchedules } from '../../lib/exports/pdf';
import { buildWorkbook } from '../../lib/exports/workbook';
import { useAppStore } from '../../store/appStore';
import { Dialog, Notice } from '../ui';
import type { Schedule } from './useSchedule';

interface Choice {
  icon: LucideIcon;
  title: string;
  detail: string;
  save: () => void | Promise<void>;
}

export function DownloadDialog({ schedule, onClose }: { schedule: Schedule; onClose: () => void }) {
  const [failed, setFailed] = useState(false);
  const { shifts, volunteers, settings, assignments, result, metrics } = schedule;

  const choices: Choice[] = [
    {
      icon: FileSpreadsheet, title: 'Spreadsheet', detail: 'The whole schedule, by shift and by person',
      save: () => {
        const edited = useAppStore.getState().hasManualEdits();
        XLSX.writeFile(buildWorkbook({ shifts, volunteers, settings, assignments, result, edited }), 'schedule.xlsx');
      }
    },
    {
      icon: ClipboardCheck, title: 'Sign-in sheets', detail: 'PDF, a page for each day with boxes to tick',
      save: async () => { (await buildDailyRoster(shifts, assignments)).save('sign-in-sheets.pdf'); }
    },
    {
      icon: IdCard, title: 'Personal schedules', detail: 'PDF, each person’s own shifts to hand out',
      save: async () => { (await buildPersonalSchedules(shifts, volunteers, settings, assignments)).save('personal-schedules.pdf'); }
    }
  ];
  if (hasCalendarDates(shifts)) {
    choices.push({
      icon: CalendarDays, title: 'Calendars', detail: 'Zip, a calendar file for each person',
      save: () => {
        const files = metrics.people.filter(p => p.shifts.length > 0)
          .map(p => ({ name: `${safeFilename(p.name)}.ics`, content: buildCalendar(p.name, p.shifts) }));
        downloadBlob(zipFiles(files), 'calendars.zip', 'application/zip');
      }
    });
  }

  return (
    <Dialog title="Download" onClose={onClose}>
      {failed && <Notice tone="bad" live title="That download did not work">Try again, or pick another format.</Notice>}
      <ul className="border-t border-line">
        {choices.map(({ icon: Icon, title, detail, save }) => (
          <li key={title} className="border-b border-line">
            <button
              type="button"
              onClick={async () => {
                setFailed(false);
                try {
                  await save();
                } catch {
                  setFailed(true);
                }
              }}
              className="flex w-full items-center gap-4 px-2 py-3 text-left hover:bg-surface"
            >
              <Icon aria-hidden className="size-6 shrink-0" />
              <span><span className="block font-semibold">{title}</span><span className="block text-sm text-soft">{detail}</span></span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
