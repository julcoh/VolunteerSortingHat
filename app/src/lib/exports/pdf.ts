import type { jsPDF } from 'jspdf';
import type { Assignment, Settings, Shift, Volunteer } from '../../types';
import { formatHours, formatTimeRange, groupByDay, shiftDay } from '../dates';
import { computeMetrics } from '../metrics';

/** jsPDF is large and only needed when someone asks for a PDF. */
async function newDocument() {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  return { doc: new jsPDF(), autoTable };
}

const INK: [number, number, number] = [35, 38, 77];
const MARIGOLD: [number, number, number] = [255, 200, 61];
const TABLE = {
  theme: 'grid' as const,
  headStyles: { fillColor: MARIGOLD, textColor: INK, fontStyle: 'bold' as const },
  styles: { fontSize: 9, cellPadding: 2.5, textColor: INK, lineColor: [205, 207, 222] as [number, number, number] },
  margin: { left: 14, right: 14, bottom: 18 }
};

/** The built-in PDF fonts only cover Western European letters. */
function printable(text: string): string {
  return text.replace(/[\u2013\u2014]/g, '-').replace(/[\u202f\u00a0]/g, ' ').normalize('NFC')
    .replace(/[^\u0020-\u00ff\n]/g, char => {
      const plain = char.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return /^[\u0020-\u00ff]+$/.test(plain) ? plain : '?';
    });
}

function heading(doc: jsPDF, title: string, y: number) {
  doc.setFont('helvetica', 'bold').setFontSize(18).setTextColor(...INK);
  doc.text(printable(title), 14, y);
}

function pageNumbers(doc: jsPDF) {
  const pages = doc.getNumberOfPages();
  doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(110);
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.text(`${page} / ${pages}`, doc.internal.pageSize.width - 14, doc.internal.pageSize.height - 10, { align: 'right' });
  }
}

const finalY = (doc: jsPDF) => (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 30;

/** One page per day, with a box to tick as people turn up. */
export async function buildDailyRoster(shifts: Shift[], assignments: Assignment[]): Promise<jsPDF> {
  const { doc, autoTable } = await newDocument();
  const names = new Map<string, string[]>();
  for (const a of assignments) names.set(a.shiftId, [...(names.get(a.shiftId) ?? []), a.volunteerName]);

  groupByDay(shifts).forEach((day, index) => {
    if (index > 0) doc.addPage();
    heading(doc, day.label, 20);
    autoTable(doc, {
      ...TABLE,
      startY: 27,
      rowPageBreak: 'avoid',
      head: [['Time', 'Shift', 'Who', 'Here']],
      body: day.shifts.map(shift => {
        const people = names.get(shift.id) ?? [];
        const open = Math.max(0, shift.capacity - people.length);
        const lines = [...people, ...Array<string>(open).fill('________________')];
        return [formatTimeRange(shift), shift.role || shift.id, lines.join('\n'), ''].map(printable);
      }),
      columnStyles: { 0: { cellWidth: 42 }, 1: { cellWidth: 52 }, 3: { cellWidth: 16 } },
      didDrawCell: ({ section, column, row, cell }) => {
        if (section !== 'body' || column.index !== 3) return;
        const count = Math.max(1, row.cells[2].text.length);
        const step = (cell.height - 5) / count;
        doc.setDrawColor(...INK);
        for (let i = 0; i < count; i++) doc.rect(cell.x + cell.width / 2 - 1.3, cell.y + 2.5 + step * i + step / 2 - 1.3, 2.6, 2.6);
      }
    });
  });
  pageNumbers(doc);
  return doc;
}

/** Everyone's own shifts, ready to cut up or hand out. */
export async function buildPersonalSchedules(
  shifts: Shift[], volunteers: Volunteer[], settings: Settings, assignments: Assignment[]
): Promise<jsPDF> {
  const { doc, autoTable } = await newDocument();
  const { people } = computeMetrics(shifts, volunteers, settings, assignments);
  let y = 20;
  for (const person of [...people].sort((a, b) => a.name.localeCompare(b.name))) {
    const needed = 26 + person.shifts.length * 9;
    if (y > 20 && y + needed > doc.internal.pageSize.height - 18) {
      doc.addPage();
      y = 20;
    }
    heading(doc, person.name, y);
    autoTable(doc, {
      ...TABLE,
      startY: y + 4,
      head: [['Day', 'Time', 'Shift', 'Hours']],
      body: person.shifts.length > 0
        ? person.shifts.map(s => [shiftDay(s), formatTimeRange(s), s.role || s.id, formatHours(s.points)].map(printable))
        : [['No shifts', '', '', '']],
      columnStyles: { 0: { cellWidth: 38 }, 1: { cellWidth: 50 }, 3: { cellWidth: 18 } }
    });
    y = finalY(doc) + 16;
  }
  pageNumbers(doc);
  return doc;
}
