import * as XLSX from 'xlsx';
import Papa from 'papaparse';
import { normalizeShiftId } from './excelParser';

/**
 * Builds the two-tab input file from the answers to a sign-up form.
 *
 * Forms offer shifts as wording people can read - "Tuesday, September 1:
 * Kitchen, Early Shift" - and give back one row per person with their ranked
 * choices as that same wording. The optimizer needs the opposite shape: one
 * column per ShiftID, with a rank in each cell.
 *
 * The two are joined on the wording: either a `Form Label` column holding
 * exactly what the form showed, or "<Date>: <Role>" put together from the
 * shift list. Matching is deliberately forgiving about what differs between a
 * spreadsheet cell and a form option - case, doubled spaces, curly quotes,
 * en-dashes - and deliberately strict about everything else, because a choice
 * that quietly fails to match silently discards somebody's preference.
 */

const NAME_COLUMNS = ['Name', 'Volunteer', 'Full Name', 'Your Name', 'Volunteer Name'];
const IGNORED_COLUMNS = [
  'Submission Date', 'Submission ID', 'Submission Time', 'Timestamp', 'IP',
  'Email', 'Email Address', 'Phone', 'Phone Number', 'Comments', 'Notes'
];
const ID_COLUMNS = ['ShiftID', 'ID'];
const LABEL_COLUMNS = ['Form Label', 'Jotform Label', 'Label'];
const DATE_COLUMNS = ['Date', 'Day'];
const ROLE_COLUMNS = ['Role', 'Job', 'Shift'];

/** Headings that carry a rank: "#3 Shift Preference", "Choice 3", "3rd choice". */
const RANK_HEADERS = [/#\s*(\d+)/, /(?:choice|preference|pick|rank)\s*(\d+)/i, /\b(\d+)(?:st|nd|rd|th)\s+(?:\w+\s+)?(?:choice|preference|pick)/i];

type Row = Record<string, unknown>;

export interface ShiftRow {
  /** Every column of the shifts file, passed through to the output untouched. */
  raw: Row;
  id: string;
  label: string | undefined;
  /** "<Date>: <Role>" as the sheet displays them. */
  composed: string | undefined;
}

/** Which route matched an answer back to its shift. */
export type MatchStrategy = 'label-column' | 'date-and-role' | 'by-hand';

export interface UnmatchedPreference {
  volunteer: string;
  rank: number;
  label: string;
}

export interface SignupColumns {
  headers: string[];
  /** Empty when no column looks like a name. */
  name: string;
  /** Choice columns, best first. */
  choices: string[];
}

export interface ConversionOptions {
  /** The sign-up file is a CSV rather than a spreadsheet. */
  signupIsCsv?: boolean;
  /** Overrides for the columns worked out from the headings. */
  nameColumn?: string;
  choiceColumns?: string[];
  /** Answers matched to a shift by hand: normalized wording to shift id. */
  matches?: Record<string, string>;
}

export interface ConversionResult {
  /** The .xlsx bytes, ready to download or feed straight to the optimizer. */
  workbook: ArrayBuffer;
  /** The columns that were read, for showing and correcting. */
  columns: SignupColumns;
  /** Every shift, for matching an answer by hand. */
  shifts: { id: string; label: string }[];
  volunteers: string[];
  /** People who chose nothing - legitimate, the optimizer handles them. */
  volunteersWithoutPreferences: string[];
  /** How many ranked choices were matched to a shift. */
  matchedCount: number;
  /** Choices that matched no shift. These would be lost. */
  unmatched: UnmatchedPreference[];
  /** Form options covering more than one shift - the rank applies to each. */
  sharedLabels: string[];
  /** Shifts with nothing to match on, so no choice can ever reach them. */
  shiftsWithoutLabels: string[];
  strategiesUsed: MatchStrategy[];
  errors: string[];
  warnings: string[];
}

/**
 * Reduce wording to the form used for matching.
 *
 * Case, surrounding and repeated whitespace, and the punctuation that word
 * processors and form builders silently rewrite (curly quotes, en/em dashes,
 * non-breaking spaces) are all discarded. Everything else is significant.
 */
export function normalizeLabel(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')   // non-breaking spaces
    .replace(/[\u2018\u2019\u201b]/g, "'")  // curly single quotes
    .replace(/[\u201c\u201d]/g, '"')         // curly double quotes
    .replace(/[\u2010-\u2015]/g, '-')        // hyphens, en and em dashes
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const headerKey = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The first of these columns the row has a value for, whatever its spelling. */
function firstPresent(row: Row, names: readonly string[]): unknown {
  for (const name of names) {
    for (const [header, value] of Object.entries(row)) {
      if (headerKey(header) === headerKey(name) && String(value ?? '').trim() !== '') return value;
    }
  }
  return undefined;
}

interface Table {
  headers: string[];
  /** Values as stored, for passing through. */
  rows: Row[];
  /** The same rows as the sheet displays them, so dates read as people saw them. */
  shown: Row[];
}

/** Read a CSV, or one sheet of a spreadsheet, into rows. */
function readTable(file: ArrayBuffer, isCsv: boolean, sheet?: string): Table {
  if (isCsv) {
    const parsed = Papa.parse<Row>(new TextDecoder().decode(file), {
      header: true,
      skipEmptyLines: true,
      transformHeader: h => h.trim()
    });
    return { headers: (parsed.meta.fields ?? []).filter(Boolean), rows: parsed.data, shown: parsed.data };
  }
  const book = XLSX.read(file, { type: 'array', cellDates: false });
  const name = book.SheetNames.find(n => sheet && headerKey(n) === headerKey(sheet)) ?? book.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json<Row>(book.Sheets[name], { raw: true });
  const shown = XLSX.utils.sheet_to_json<Row>(book.Sheets[name], { raw: false });
  const headerRow = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, raw: false })[0] ?? [];
  return { headers: headerRow.map(h => String(h ?? '')).filter(h => h.trim() !== ''), rows, shown };
}

function rankFromHeader(header: string): number | null {
  for (const pattern of RANK_HEADERS) {
    const match = header.match(pattern);
    if (match) return parseInt(match[1], 10);
  }
  return null;
}

/**
 * Work out which columns hold names and choices.
 *
 * Headings that carry a rank settle it. Failing that, a choice column is one
 * whose answers include a known shift; and failing even that, whatever is left.
 */
function guessColumns(table: Table, isShiftLabel: (value: unknown) => boolean): SignupColumns {
  const { headers, shown } = table;
  const isOneOf = (header: string, names: string[]) => names.some(n => headerKey(n) === headerKey(header));
  const name = NAME_COLUMNS.map(n => headers.find(h => headerKey(h) === headerKey(n))).find(Boolean) ?? '';
  const rest = headers.filter(h => h !== name && !isOneOf(h, IGNORED_COLUMNS));

  const ranked = rest
    .flatMap(header => {
      const rank = rankFromHeader(header);
      return rank === null ? [] : [{ header, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(c => c.header);
  if (ranked.length > 0) return { headers, name, choices: ranked };

  const matching = rest.filter(h => shown.some(row => isShiftLabel(row[h])));
  return { headers, name, choices: matching.length > 0 ? matching : rest };
}

/**
 * Turn sign-up answers plus a shift list into the two-tab input workbook.
 *
 * Nothing is dropped quietly: every choice that fails to match a shift comes
 * back in `unmatched` for the caller to show, because the alternative is a
 * schedule built from preferences somebody never got credit for.
 */
export function convertSignups(
  shiftsFile: ArrayBuffer,
  shiftsIsCsv: boolean,
  signupFile: ArrayBuffer,
  options: ConversionOptions = {}
): ConversionResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const unmatched: UnmatchedPreference[] = [];
  const shifts: ShiftRow[] = [];
  let columns: SignupColumns = { headers: [], name: '', choices: [] };

  const shiftList = () => shifts.map(s => ({ id: s.id, label: s.composed ?? s.label ?? s.id }));
  const empty = (): ConversionResult => ({
    workbook: new ArrayBuffer(0),
    columns,
    shifts: shiftList(),
    volunteers: [],
    volunteersWithoutPreferences: [],
    matchedCount: 0,
    unmatched,
    sharedLabels: [],
    shiftsWithoutLabels: [],
    strategiesUsed: [],
    errors,
    warnings
  });

  // ---- shifts ----
  let shiftTable: Table;
  try {
    shiftTable = readTable(shiftsFile, shiftsIsCsv, 'Shifts');
  } catch {
    errors.push('The shift list could not be opened. Save it again as .xlsx or .csv.');
    return empty();
  }

  shiftTable.rows.forEach((raw, i) => {
    const id = normalizeShiftId(firstPresent(raw, ID_COLUMNS));
    if (!id) return;
    const shown = shiftTable.shown[i] ?? raw;
    const label = firstPresent(shown, LABEL_COLUMNS);
    const date = firstPresent(shown, DATE_COLUMNS);
    const role = firstPresent(shown, ROLE_COLUMNS);
    shifts.push({
      raw,
      id,
      label: label === undefined ? undefined : String(label).trim(),
      composed: date === undefined || role === undefined ? undefined : `${String(date).trim()}: ${String(role).trim()}`
    });
  });

  if (shifts.length === 0) {
    errors.push('No shifts found. The shift list needs a "ShiftID" column with a value on each row.');
    return empty();
  }

  // One form option may legitimately cover several shifts - the same job listed
  // twice at different times. The person meant any of them, so the rank applies
  // to every one.
  const shiftsWithoutLabels: string[] = [];
  const labelToShifts = new Map<string, ShiftRow[]>();
  const keyStrategy = new Map<string, MatchStrategy>();
  const reach = (key: string, shift: ShiftRow, strategy: MatchStrategy) => {
    const list = labelToShifts.get(key) ?? [];
    if (!list.includes(shift)) labelToShifts.set(key, [...list, shift]);
    if (!keyStrategy.has(key)) keyStrategy.set(key, strategy);
  };

  for (const shift of shifts) {
    if (shift.label) reach(normalizeLabel(shift.label), shift, 'label-column');
    if (shift.composed) reach(normalizeLabel(shift.composed), shift, 'date-and-role');
    if (!shift.label && !shift.composed) shiftsWithoutLabels.push(shift.id);
  }

  if (labelToShifts.size === 0) {
    errors.push(
      'Nothing in the shift list can be matched to a form answer. It needs Date and Role columns, ' +
      'or a "Form Label" column holding the exact wording the form showed.'
    );
    return empty();
  }

  for (const [key, shiftId] of Object.entries(options.matches ?? {})) {
    const shift = shifts.find(s => s.id === shiftId);
    if (shift && !labelToShifts.has(key)) reach(key, shift, 'by-hand');
  }

  // ---- sign-ups ----
  let signups: Table;
  try {
    signups = readTable(signupFile, options.signupIsCsv ?? true);
  } catch {
    errors.push('The sign-up answers could not be opened. Save them again as .xlsx or .csv.');
    return empty();
  }

  const guess = guessColumns(signups, value => labelToShifts.has(normalizeLabel(value)));
  columns = {
    headers: guess.headers,
    name: options.nameColumn ?? guess.name,
    choices: (options.choiceColumns ?? guess.choices).filter(c => c !== options.nameColumn)
  };

  if (!columns.name) {
    errors.push(`The sign-up answers need a "Name" column. Columns found: ${columns.headers.join(', ') || '(none)'}.`);
    return empty();
  }
  if (columns.choices.length === 0) {
    errors.push('The sign-up answers have no columns with choices in them.');
    return empty();
  }

  const nameColumn = columns.name;
  // Columns picked by hand are already in order; otherwise trust the headings.
  const preferenceColumns = columns.choices.map((header, index) => ({
    header,
    rank: (options.choiceColumns ? null : rankFromHeader(header)) ?? index + 1
  }));

  const volunteers: string[] = [];
  const volunteersWithoutPreferences: string[] = [];
  const prefsByVolunteer = new Map<string, Map<string, number>>();
  const seenNames = new Map<string, number>();
  const strategiesUsed: MatchStrategy[] = [];
  let matchedCount = 0;

  for (const row of signups.shown) {
    const name = String(row[nameColumn] ?? '').trim();
    if (!name) continue;

    seenNames.set(name, (seenNames.get(name) ?? 0) + 1);
    // A resubmitted form should update the person, not add a second row - the
    // later submission is the one they meant.
    const ranks = new Map<string, number>();

    for (const { header, rank } of preferenceColumns) {
      const value = String(row[header] ?? '').trim();
      if (!value) continue;

      const key = normalizeLabel(value);
      const matches = labelToShifts.get(key);
      if (!matches || matches.length === 0) {
        unmatched.push({ volunteer: name, rank, label: value });
        continue;
      }
      const strategy = keyStrategy.get(key);
      if (strategy && !strategiesUsed.includes(strategy)) strategiesUsed.push(strategy);

      for (const shift of matches) {
        // If someone reaches the same shift twice, keep their better rank.
        const existing = ranks.get(shift.id);
        if (existing === undefined || rank < existing) ranks.set(shift.id, rank);
      }
    }

    if (!prefsByVolunteer.has(name)) volunteers.push(name);
    prefsByVolunteer.set(name, ranks);
  }

  if (volunteers.length === 0) {
    errors.push('No people found: every row of the sign-up answers has a blank name.');
    return empty();
  }

  for (const name of volunteers) {
    const ranks = prefsByVolunteer.get(name)!;
    matchedCount += ranks.size;
    if (ranks.size === 0) volunteersWithoutPreferences.push(name);
  }

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const resubmitted = [...seenNames.entries()].filter(([, n]) => n > 1).map(([n]) => n);
  if (resubmitted.length > 0) {
    warnings.push(
      `${plural(resubmitted.length, 'name appears', 'names appear')} more than once. ` +
      `The last answer was used: ${resubmitted.join(', ')}`
    );
  }
  if (volunteersWithoutPreferences.length > 0) {
    warnings.push(
      `${plural(volunteersWithoutPreferences.length, 'person has', 'people have')} no usable choices, ` +
      `so will be placed wherever they fit: ${volunteersWithoutPreferences.join(', ')}`
    );
  }
  if (shiftsWithoutLabels.length > 0) {
    warnings.push(
      `${plural(shiftsWithoutLabels.length, 'shift has', 'shifts have')} neither a form label nor a Date and Role, ` +
      `so nobody can have chosen them: ${shiftsWithoutLabels.join(', ')}`
    );
  }
  const sharedLabels = [...labelToShifts.values()]
    .filter(list => list.length > 1)
    .map(list => list[0].label ?? list[0].composed ?? '');
  if (sharedLabels.length > 0) {
    warnings.push(
      `${plural(sharedLabels.length, 'form option covers', 'form options cover')} more than one shift. ` +
      `Anyone who picked one is counted as wanting any of them: ${sharedLabels.join('; ')}`
    );
  }

  // ---- build the workbook ----
  // The Shifts sheet is passed through exactly as supplied, so Block, Capacity,
  // Hours and anything else the user set survives the round trip.
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(shiftTable.rows), 'Shifts');

  // Prefs: one column per shift, headed by the ShiftID exactly as it appears
  // in the shifts file, so "001" stays "001".
  const shiftIdHeaders = shifts.map(s => String(firstPresent(s.raw, ID_COLUMNS)).trim());
  const header = ['Volunteer', 'PreAssignedHours', ...shiftIdHeaders];
  const prefsAoa: unknown[][] = [header];

  for (const name of volunteers) {
    const ranks = prefsByVolunteer.get(name)!;
    prefsAoa.push([
      name,
      null,
      ...shifts.map(s => ranks.get(s.id) ?? null)
    ]);
  }

  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(prefsAoa), 'Prefs');

  const workbook = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;

  return {
    workbook,
    columns,
    shifts: shiftList(),
    volunteers,
    volunteersWithoutPreferences,
    matchedCount,
    unmatched,
    sharedLabels,
    shiftsWithoutLabels,
    strategiesUsed,
    errors,
    warnings
  };
}
