import * as XLSX from 'xlsx';
import Papa from 'papaparse';

/**
 * Builds the two-tab input file from a signup form export.
 *
 * Volunteers fill in a form that offers shifts as human-readable labels -
 * "Tuesday, September 1: Poptending, Early Shift" - and the export gives one
 * row per person with their ranked choices as those same labels. The optimizer
 * needs the opposite shape: one column per ShiftID, with a rank in each cell.
 *
 * The join is the Shifts sheet's `Jotform Label` column, which holds exactly
 * the text the form showed. Matching is deliberately forgiving about the
 * things that differ between a spreadsheet cell and a form option - case,
 * doubled spaces, curly quotes, en-dashes - and deliberately strict about
 * everything else, because a label that quietly fails to match silently
 * discards somebody's preference.
 */

/** Columns in the signup export that are not shift choices. */
const NAME_COLUMNS = ['Name', 'Volunteer', 'Full Name', 'Your Name'];
const IGNORED_COLUMNS = ['Submission Date', 'Submission ID', 'IP', 'Email', 'Submission Time'];

/** A "#3 Shift Preference" style header, from which we read the rank. */
const RANK_HEADER = /#\s*(\d+)/;

export interface ShiftRow {
  /** Every column of the shifts file, passed through to the output untouched. */
  raw: Record<string, unknown>;
  id: string;
  label: string | undefined;
}

/**
 * How a form answer was matched back to a shift.
 *
 * Most sheets have no explicit label column, because the form's options were
 * built from the shift list in the first place - "Sunday, Aug 30: Trash,
 * Compost, Recycling Management, Burnables" is just the Date and Role with a
 * colon between them. Composing that is tried alongside any explicit label, so
 * an ordinary shifts sheet works with no extra column at all.
 */
export type MatchStrategy = 'label-column' | 'date-and-role';

export interface UnmatchedPreference {
  volunteer: string;
  rank: number;
  label: string;
}

export interface ConversionResult {
  /** The .xlsx bytes, ready to download and feed straight to the optimizer. */
  workbook: ArrayBuffer;
  volunteers: string[];
  /** Volunteers whose form was blank - legitimate, the optimizer handles them. */
  volunteersWithoutPreferences: string[];
  /** How many ranked choices were successfully matched to a shift. */
  matchedCount: number;
  /** Choices whose label matched no shift. These would be silently lost. */
  unmatched: UnmatchedPreference[];
  /** Form options covering more than one shift - the rank applies to each. */
  sharedLabels: string[];
  /** Shifts with nothing to match on, so no form choice can ever reach them. */
  shiftsWithoutLabels: string[];
  /** Which of the two matching routes actually produced matches. */
  strategiesUsed: MatchStrategy[];
  errors: string[];
  warnings: string[];
}

/**
 * Reduce a label to the form used for matching.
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

/** Normalize a ShiftID the same way the main parser does, so they agree. */
function normalizeShiftId(val: unknown): string {
  if (val === null || val === undefined) return '';
  const s = String(val).trim();
  if (/^\d+(\.0+)?$/.test(s)) return String(parseInt(s, 10));
  return s;
}

const LABEL_COLUMNS = ['Jotform Label', 'JotformLabel', 'Form Label', 'Label'];
const DATE_COLUMNS = ['Date', 'Day'];
const ROLE_COLUMNS = ['Role', 'Job', 'Shift'];

/**
 * The label a form would most likely have shown for this shift, built from the
 * sheet: "<Date>: <Role>". Used when there is no explicit label column, and
 * alongside one when there is.
 */
function composeLabel(raw: Record<string, unknown>): string | undefined {
  const date = firstPresent(raw, DATE_COLUMNS);
  const role = firstPresent(raw, ROLE_COLUMNS);
  if (date === undefined || role === undefined) return undefined;
  return `${String(date).trim()}: ${String(role).trim()}`;
}

function firstPresent(row: Record<string, unknown>, names: readonly string[]): unknown {
  for (const name of names) {
    const value = row[name];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return undefined;
}

/** Read the shifts file - either a CSV or a spreadsheet - into rows. */
export function readShiftRows(file: ArrayBuffer, isCsv: boolean): { rows: Record<string, unknown>[]; error?: string } {
  try {
    if (isCsv) {
      const text = new TextDecoder().decode(file);
      const parsed = Papa.parse<Record<string, unknown>>(text, {
        header: true,
        skipEmptyLines: true,
        transformHeader: h => h.trim()
      });
      return { rows: parsed.data };
    }
    const wb = XLSX.read(file, { type: 'array', cellDates: false });
    const sheetName = wb.SheetNames.includes('Shifts') ? 'Shifts' : wb.SheetNames[0];
    if (!sheetName) return { rows: [], error: 'That shifts file has no sheets in it.' };
    return { rows: XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { raw: true }) };
  } catch (e) {
    return { rows: [], error: `Could not read the shifts file: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * Turn a signup export plus a shifts list into the two-tab input workbook.
 *
 * Nothing is dropped quietly: every choice that fails to match a shift comes
 * back in `unmatched` for the caller to show, because the alternative is a
 * schedule built from preferences the volunteer never got credit for.
 */
export function convertSignups(
  shiftsFile: ArrayBuffer,
  shiftsIsCsv: boolean,
  signupCsv: ArrayBuffer
): ConversionResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const unmatched: UnmatchedPreference[] = [];

  const empty = (): ConversionResult => ({
    workbook: new ArrayBuffer(0),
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
  const { rows: shiftRowsRaw, error: shiftsError } = readShiftRows(shiftsFile, shiftsIsCsv);
  if (shiftsError) {
    errors.push(shiftsError);
    return empty();
  }

  const shifts: ShiftRow[] = [];
  for (const raw of shiftRowsRaw) {
    const id = normalizeShiftId(raw['ShiftID']);
    if (!id) continue;
    const labelValue = firstPresent(raw, LABEL_COLUMNS);
    shifts.push({ raw, id, label: labelValue === undefined ? undefined : String(labelValue) });
  }

  if (shifts.length === 0) {
    errors.push('No shifts found. The shifts file needs a "ShiftID" column with a value on each row.');
    return empty();
  }

  // Each shift can be reached by its explicit label and/or by its composed
  // "Date: Role". One form option may legitimately cover several shift rows -
  // the same job listed twice at different times - and in that case the
  // volunteer meant any of them, so the rank applies to every one.
  const shiftsWithoutLabels: string[] = [];
  const labelToShifts = new Map<string, ShiftRow[]>();
  const keyStrategy = new Map<string, MatchStrategy>();

  for (const shift of shifts) {
    const keys: { key: string; strategy: MatchStrategy }[] = [];
    if (shift.label?.trim()) {
      keys.push({ key: normalizeLabel(shift.label), strategy: 'label-column' });
    }
    const composed = composeLabel(shift.raw);
    if (composed && composed !== ': ') {
      const key = normalizeLabel(composed);
      if (!keys.some(k => k.key === key)) keys.push({ key, strategy: 'date-and-role' });
    }

    if (keys.length === 0) {
      shiftsWithoutLabels.push(shift.id);
      continue;
    }
    for (const { key, strategy } of keys) {
      labelToShifts.set(key, [...(labelToShifts.get(key) ?? []), shift]);
      if (!keyStrategy.has(key)) keyStrategy.set(key, strategy);
    }
  }

  if (labelToShifts.size === 0) {
    errors.push(
      'Nothing in the shifts file can be matched to a form answer. Add a "Jotform Label" column ' +
      'holding the exact wording the form showed, or make sure the file has Date and Role columns.'
    );
    return empty();
  }

  // ---- signups ----
  let signupRows: Record<string, unknown>[];
  let headers: string[];
  try {
    const text = new TextDecoder().decode(signupCsv);
    const parsed = Papa.parse<Record<string, unknown>>(text, {
      header: true,
      skipEmptyLines: true,
      transformHeader: h => h.trim()
    });
    signupRows = parsed.data;
    headers = parsed.meta.fields ?? [];
  } catch (e) {
    errors.push(`Could not read the signup file: ${e instanceof Error ? e.message : String(e)}`);
    return empty();
  }

  const nameColumn = NAME_COLUMNS.find(c => headers.includes(c));
  if (!nameColumn) {
    errors.push(
      `The signup file needs a "Name" column. Columns found: ${headers.join(', ') || '(none)'}.`
    );
    return empty();
  }

  // Preference columns, in rank order. "#1 Shift Preference" style headers
  // carry their own rank; anything else falls back to left-to-right order.
  const preferenceColumns = headers
    .filter(h => h !== nameColumn && !IGNORED_COLUMNS.includes(h))
    .map((header, index) => {
      const match = header.match(RANK_HEADER);
      return { header, rank: match ? parseInt(match[1], 10) : index + 1 };
    })
    .sort((a, b) => a.rank - b.rank);

  if (preferenceColumns.length === 0) {
    errors.push('The signup file has no preference columns - just a name column.');
    return empty();
  }

  const volunteers: string[] = [];
  const volunteersWithoutPreferences: string[] = [];
  const prefsByVolunteer = new Map<string, Map<string, number>>();
  const seenNames = new Map<string, number>();
  const strategiesUsed: MatchStrategy[] = [];
  let matchedCount = 0;

  for (const row of signupRows) {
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
    errors.push('No volunteers found - every row in the signup file has a blank name.');
    return empty();
  }

  for (const name of volunteers) {
    const ranks = prefsByVolunteer.get(name)!;
    matchedCount += ranks.size;
    if (ranks.size === 0) volunteersWithoutPreferences.push(name);
  }

  const resubmitted = [...seenNames.entries()].filter(([, n]) => n > 1).map(([n]) => n);
  if (resubmitted.length > 0) {
    warnings.push(
      `${resubmitted.length} name(s) appear more than once in the signup file - the last ` +
      `submission was used for each: ${resubmitted.join(', ')}`
    );
  }
  if (volunteersWithoutPreferences.length > 0) {
    warnings.push(
      `${volunteersWithoutPreferences.length} volunteer(s) submitted no usable choices. They are ` +
      `included with a blank row, so they still work their share and get placed wherever they ` +
      `fit best: ${volunteersWithoutPreferences.join(', ')}`
    );
  }
  if (shiftsWithoutLabels.length > 0) {
    warnings.push(
      `${shiftsWithoutLabels.length} shift(s) have neither a form label nor a Date and Role, so ` +
      `nobody could have chosen them on the form: ${shiftsWithoutLabels.join(', ')}`
    );
  }
  const sharedLabels = [...labelToShifts.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([, list]) => list[0].label?.trim() || composeLabel(list[0].raw) || '');
  if (sharedLabels.length > 0) {
    warnings.push(
      `${sharedLabels.length} form option(s) cover more than one shift. Anyone who picked one is ` +
      `counted as wanting any of them: ${sharedLabels.join('; ')}`
    );
  }

  // ---- build the workbook ----
  // The Shifts sheet is passed through exactly as supplied, so Block, Capacity,
  // Hours and anything else the user set survives the round trip.
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(shiftRowsRaw), 'Shifts');

  // Prefs: one column per shift, headed by the ShiftID exactly as it appears
  // in the shifts file, so "001" stays "001".
  const shiftIdHeaders = shifts.map(s => String(s.raw['ShiftID']).trim());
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
