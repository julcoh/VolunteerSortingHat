import { unzipSync } from 'fflate';
import * as XLSX from 'xlsx';
import type { ParsedData } from '../../types';
import { defaultSettings } from '../defaultSettings';
import { readSavedWork } from '../eventFile';
import { parseExcelFile } from './excelParser';

/** How the saved event's name starts, on its own and inside the zip of everything. */
export const EVENT_FILE = 'event-file';

const failed = (message: string): ParsedData =>
  ({ shifts: [], volunteers: [], settings: defaultSettings(), errors: [message], warnings: [] });

/** Open an event: a filled-in template, a saved event file, or the zip holding one. */
export function openFile(name: string, bytes: ArrayBuffer): ParsedData {
  let workbook = bytes;
  if (/\.zip$/i.test(name)) {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(bytes), { filter: file => /(^|\/)event-file[^/]*\.xlsx$/i.test(file.name) });
    } catch {
      return failed(`${name} could not be opened. Unzip it, then choose the file inside whose name starts with ${EVENT_FILE}.`);
    }
    const [found] = Object.values(entries);
    if (!found) return failed(`${name} has no ${EVENT_FILE} inside. Choose your event's Excel file instead.`);
    workbook = found.slice().buffer;
  }

  const data = parseExcelFile(workbook);
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(workbook, { type: 'array', cellDates: false });
  } catch {
    return data; // parseExcelFile has already said so.
  }
  if (data.errors.length > 0) {
    const finished = book.SheetNames.includes('By person') && !book.SheetNames.includes('Shifts');
    return finished ? failed(`${name} is a finished schedule, which cannot be changed here. Choose the file saved with it whose name starts with ${EVENT_FILE}.`) : data;
  }
  const { saved, warnings } = readSavedWork(book, data.shifts, data.volunteers);
  return saved ? { ...data, saved, warnings: [...data.warnings, ...warnings] } : data;
}
