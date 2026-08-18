import * as XLSX from 'xlsx';
import type { Shift, Volunteer, Settings, ParsedData } from '../../types';

/**
 * Column names the app understands.
 *
 * The workload column is called "Hours" as of v0.2.008. Files written for
 * earlier versions call it "Points", and volunteers' pre-worked column
 * "PreAssignedPoints" - both are still accepted so last year's spreadsheets
 * keep working without being edited.
 */
const HOURS_COLUMNS = ['Hours', 'Points'] as const;
const PRE_ASSIGNED_COLUMNS = ['PreAssignedHours', 'PreAssignedPoints', 'MinPoints'] as const;

/**
 * Column naming the full-camp block a shift belongs to. Optional - a file
 * without it behaves exactly as before.
 */
const BLOCK_COLUMNS = ['Block', 'FullCampBlock'] as const;

/**
 * Optional column capping how many shifts from this shift's group one person
 * may take - "everyone gets at most one dinner shift". The group is the Block
 * name if there is one, otherwise the Role, so the same value is repeated on
 * every row of the group.
 */
const LIMIT_COLUMNS = ['MaxPerPerson', 'Limit', 'MaxPerVolunteer'] as const;

/** First of `names` that the row actually has a value for. */
function firstPresent(row: Record<string, unknown>, names: readonly string[]): unknown {
  for (const name of names) {
    const value = row[name];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

// Normalize ShiftID: remove trailing .0, convert to string
function normalizeShiftId(val: unknown): string {
  if (val === null || val === undefined) return '';
  const s = String(val).trim();
  // If it looks like "123.0" or "123.00", strip the decimal part
  if (/^\d+(\.0+)?$/.test(s)) {
    return String(parseInt(s, 10));
  }
  return s;
}

// Parse Excel time value to Date
function parseExcelDateTime(dateVal: unknown): Date | null {
  if (dateVal === null || dateVal === undefined) return null;

  // Excel stores dates as serial numbers (days since 1900)
  // If it's already a Date string, parse it
  if (typeof dateVal === 'string') {
    const parsed = new Date(dateVal);
    if (!isNaN(parsed.getTime())) return parsed;
  }

  // If it's a number (Excel serial date)
  if (typeof dateVal === 'number') {
    // Convert Excel serial date to JS Date
    const excelEpoch = new Date(1899, 11, 30);
    const msPerDay = 24 * 60 * 60 * 1000;
    return new Date(excelEpoch.getTime() + dateVal * msPerDay);
  }

  return null;
}

// Parse time string like "10:00:00 PM" or "8:00 AM"
function parseTimeString(timeStr: string, dateStr: string): Date | null {
  if (!timeStr || !dateStr) return null;

  // Try to parse the combined date + time
  const combined = `${dateStr} ${timeStr}`;
  const parsed = new Date(combined);
  if (!isNaN(parsed.getTime())) return parsed;

  // If that fails, try parsing components manually
  const timeMatch = timeStr.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
  if (!timeMatch) return null;

  let hours = parseInt(timeMatch[1], 10);
  const minutes = parseInt(timeMatch[2], 10);
  const ampm = timeMatch[4]?.toUpperCase();

  if (ampm === 'PM' && hours !== 12) hours += 12;
  if (ampm === 'AM' && hours === 12) hours = 0;

  // Parse the date part
  const dateOnly = new Date(dateStr);
  if (isNaN(dateOnly.getTime())) return null;

  dateOnly.setHours(hours, minutes, 0, 0);
  return dateOnly;
}

export function parseExcelFile(buffer: ArrayBuffer): ParsedData {
  const errors: string[] = [];
  const warnings: string[] = [];
  const shifts: Shift[] = [];
  const volunteers: Volunteer[] = [];
  const rawBlockLimits = new Map<string, number>();
  const conflictingLimits = new Set<string>();

  // Default settings - will be auto-detected by store after parsing
  const settings: Settings = {
    minPoints: 6,
    maxOver: 2,
    maxShifts: 10,
    forbidBackToBack: false,
    backToBackGap: 2,
    guaranteeLevel: 0,
    allowRelaxation: false,  // Default OFF - fairness is more important than filling all shifts
    detectedGuarantee: 0,
    detectedMinPoints: { min: 0, max: 10, recommended: 6 },
    detectedMaxOver: { min: 0, max: 5, recommended: 2 },
    detectedMaxShifts: { min: 1, max: 20, recommended: 10 },
    blockRules: {},
    seed: Math.floor(Math.random() * 1000000)
  };

  try {
    const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });

    // Expected sheets: Shifts, Prefs
    const sheetNames = workbook.SheetNames;

    // Parse Shifts sheet
    if (sheetNames.includes('Shifts')) {
      const shiftsSheet = workbook.Sheets['Shifts'];
      const shiftsData = XLSX.utils.sheet_to_json<Record<string, unknown>>(shiftsSheet);

      for (const row of shiftsData) {
        const shiftId = normalizeShiftId(row['ShiftID']);
        if (!shiftId) continue;

        const dateVal = row['Date'];
        const startTimeVal = row['StartTime'];
        const endTimeVal = row['EndTime'];

        let startTime: Date | null = null;
        let endTime: Date | null = null;

        // Handle various date/time formats
        if (startTimeVal instanceof Date) {
          startTime = startTimeVal;
        } else if (typeof startTimeVal === 'string' && typeof dateVal === 'string') {
          startTime = parseTimeString(startTimeVal, dateVal);
        } else if (typeof startTimeVal === 'number') {
          startTime = parseExcelDateTime(startTimeVal);
        }

        if (endTimeVal instanceof Date) {
          endTime = endTimeVal;
        } else if (typeof endTimeVal === 'string' && typeof dateVal === 'string') {
          endTime = parseTimeString(endTimeVal, dateVal);
        } else if (typeof endTimeVal === 'number') {
          endTime = parseExcelDateTime(endTimeVal);
        }

        if (!startTime || !endTime) {
          warnings.push(`Shift ${shiftId}: Could not parse start/end times`);
          continue;
        }

        const blockValue = firstPresent(row, BLOCK_COLUMNS);
        const limitValue = firstPresent(row, LIMIT_COLUMNS);

        shifts.push({
          id: shiftId,
          date: String(dateVal ?? ''),
          role: String(row['Role'] ?? ''),
          startTime,
          endTime,
          capacity: Number(row['Capacity'] ?? 1),
          points: Number(firstPresent(row, HOURS_COLUMNS) ?? 1),
          jotformLabel: row['Jotform Label'] ? String(row['Jotform Label']) : undefined,
          block: blockValue !== undefined ? String(blockValue).trim() || undefined : undefined
        });

        // A per-person limit on a block's rows makes it a limit block rather
        // than a full-camp one. Only blocks carry it - there is nothing else
        // for a group rule to attach to.
        if (limitValue !== undefined) {
          const limit = Number(limitValue);
          const blockName = blockValue !== undefined ? String(blockValue).trim() : '';
          if (!Number.isFinite(limit) || limit < 0) {
            warnings.push(`Shift ${shiftId}: "${String(limitValue)}" is not a usable per-person limit; ignoring it.`);
          } else if (!blockName) {
            warnings.push(`Shift ${shiftId} has a per-person limit but no Block name, so there is no group to limit; ignoring it.`);
          } else {
            // Rows of a block should agree; if they do not, the strictest wins
            // rather than whichever row happened to be read last.
            const existing = rawBlockLimits.get(blockName);
            rawBlockLimits.set(blockName, existing === undefined ? limit : Math.min(existing, limit));
            if (existing !== undefined && existing !== limit) {
              conflictingLimits.add(blockName);
            }
          }
        }
      }

      if (shifts.length === 0) {
        errors.push('No valid shifts found in Shifts sheet');
      }

      // Two rows with the same id would silently corrupt the optimization
      // model - every reference to the id lands on one of them at random.
      // Ids are compared after normalization, so "1", "001" and "1.0" clash.
      const idCounts = new Map<string, number>();
      for (const shift of shifts) {
        idCounts.set(shift.id, (idCounts.get(shift.id) ?? 0) + 1);
      }
      const duplicateIds = [...idCounts.entries()].filter(([, n]) => n > 1);
      if (duplicateIds.length > 0) {
        errors.push(
          `Duplicate ShiftID(s) in the Shifts sheet: ` +
          duplicateIds.map(([dupId, n]) => `"${dupId}" appears ${n} times`).join(', ') +
          `. Every shift needs its own unique ID. Note that "1", "001" and "1.0" all count as the same ID.`
        );
      }

      // "Cleanup" and "cleanup" would quietly become two separate full-camp
      // blocks - obliging everyone to take a shift from each. Almost always a
      // typo, so say so; if two blocks are really wanted, different names fix it.
      const blockSpellings = new Map<string, Set<string>>();
      for (const shift of shifts) {
        if (!shift.block) continue;
        const key = shift.block.toLowerCase();
        blockSpellings.set(key, (blockSpellings.get(key) ?? new Set()).add(shift.block));
      }
      for (const spellings of blockSpellings.values()) {
        if (spellings.size > 1) {
          warnings.push(
            `Block names ${[...spellings].map(n => `"${n}"`).join(' and ')} differ only in ` +
            `capitalization, so they count as separate full-camp blocks - everyone would have ` +
            `to take a shift from each. If they are meant to be one block, spell them identically.`
          );
        }
      }
    } else {
      errors.push('Missing required "Shifts" sheet');
    }

    // Parse Prefs sheet
    if (sheetNames.includes('Prefs')) {
      const prefsSheet = workbook.Sheets['Prefs'];
      const prefsData = XLSX.utils.sheet_to_json<Record<string, unknown>>(prefsSheet);

      // Every column that is not a known field is treated as a shift id.
      const headers = XLSX.utils.sheet_to_json<string[]>(prefsSheet, { header: 1 })[0] || [];
      const reservedColumns = new Set<string>(['Volunteer', ...PRE_ASSIGNED_COLUMNS]);
      const shiftIdColumns = headers
        .map((h, i) => ({ header: String(h), index: i }))
        .filter(({ header }) => !reservedColumns.has(header) && header.trim() !== '');

      for (const row of prefsData) {
        const name = String(row['Volunteer'] ?? '').trim();
        if (!name) continue;

        // Hours already worked outside this tool, defaulting to none. Older
        // files spell this "PreAssignedPoints"; older still, "MinPoints".
        const preAssignedVal = firstPresent(row, PRE_ASSIGNED_COLUMNS);
        const preAssignedPoints = preAssignedVal !== undefined ? Number(preAssignedVal) : 0;

        const preferences = new Map<string, number>();

        for (const { header } of shiftIdColumns) {
          const normalizedId = normalizeShiftId(header);
          const rankVal = row[header];
          if (rankVal !== undefined && rankVal !== '' && rankVal !== null) {
            const rank = Number(rankVal);
            if (!isNaN(rank) && rank >= 1) {
              preferences.set(normalizedId, rank);
            }
          }
        }

        volunteers.push({
          name,
          preAssignedPoints,
          preferences
        });
      }

      if (volunteers.length === 0) {
        errors.push('No volunteers found in Prefs sheet');
      }

      // A blank row of rankings is a legitimate entry, not a mistake: someone
      // who never filled the form in still has to work. Say so once, with
      // names, rather than one alarming line per person.
      const noPrefs = volunteers.filter(v => v.preferences.size === 0);
      if (noPrefs.length > 0) {
        warnings.push(
          `${noPrefs.length} volunteer(s) submitted no preferences and will be placed wherever ` +
          `they fit best: ${noPrefs.map(v => v.name).join(', ')}`
        );
      }
    } else {
      errors.push('Missing required "Prefs" sheet');
    }

  } catch (e) {
    errors.push(`Failed to parse Excel file: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (conflictingLimits.size > 0) {
    warnings.push(
      `Different per-person limits were given for the same block; the strictest was used for ` +
      `${[...conflictingLimits].map(n => `"${n}"`).join(', ')}.`
    );
  }
  for (const [name, max] of rawBlockLimits) {
    settings.blockRules[name] = { mode: 'limit', max };
  }

  return { shifts, volunteers, settings, errors, warnings };
}
