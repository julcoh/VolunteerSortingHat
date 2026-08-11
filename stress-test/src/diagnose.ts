import * as fs from 'fs';
import * as path from 'path';
import { parseExcelFile } from '../../app/src/lib/parser/excelParser';
import { detectOptimalSettings } from '../../app/src/lib/solver/feasibilityChecker';
import { solveShiftAssignment } from '../../app/src/lib/solver/shiftSolver';
import { loadHighs } from '../../app/src/lib/solver/loadHighs.node';
import type { Settings } from './types';

/**
 * For a failing camp, work out which constraint is actually binding by
 * loosening one knob at a time. Used to decide what an automatic fallback
 * should relax first.
 *
 *   npx tsx src/diagnose.ts camp_40p_9h_spread_s1161.xlsx
 */

const INPUT_DIR = path.join(__dirname, '..', 'generated-inputs');

async function trial(file: string, label: string, tweak: (s: Settings) => Settings) {
  const buffer = fs.readFileSync(path.join(INPUT_DIR, file));
  const parsed = parseExcelFile(
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  );
  const detected = detectOptimalSettings(parsed.volunteers, parsed.shifts);
  const base: Settings = {
    ...parsed.settings,
    minPoints: detected.minPoints,
    maxOver: detected.maxOver,
    maxShifts: detected.maxShifts,
    guaranteeLevel: detected.guaranteeLevel,
    detectedGuarantee: detected.guaranteeLevel,
    detectedMinPoints: detected.minPointsRange,
    detectedMaxOver: detected.maxOverRange,
    detectedMaxShifts: detected.maxShiftsRange,
    seed: 4242
  };
  const settings = tweak({ ...base });

  const highs = await loadHighs();
  const started = Date.now();
  const result = await solveShiftAssignment({
    shifts: parsed.shifts,
    volunteers: parsed.volunteers,
    settings,
    highs
  });

  const totalSlots = parsed.shifts.reduce((sum, s) => sum + s.capacity, 0);
  const filled = result.assignments.length;
  console.log(
    `  ${label.padEnd(34)} ${result.status.padEnd(11)} ` +
    `filled ${filled}/${totalSlots}  ${Date.now() - started}ms`
  );
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('usage: diagnose.ts <file.xlsx>');

  const buffer = fs.readFileSync(path.join(INPUT_DIR, file));
  const parsed = parseExcelFile(
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  );
  const detected = detectOptimalSettings(parsed.volunteers, parsed.shifts);
  const fairShare =
    parsed.shifts.reduce((sum, s) => sum + s.points * s.capacity, 0) / parsed.volunteers.length;

  console.log(`\n${file}`);
  console.log(`  campers=${parsed.volunteers.length} shifts=${parsed.shifts.length} ` +
    `slots=${parsed.shifts.reduce((s, x) => s + x.capacity, 0)}`);
  console.log(`  fair share=${fairShare.toFixed(2)} pts  auto minPoints=${detected.minPoints} ` +
    `maxOver=${detected.maxOver} -> band [${detected.minPoints}, ${detected.minPoints + detected.maxOver}]`);
  console.log(`  required mean per person = ${fairShare.toFixed(2)} ` +
    `(headroom above mean: ${(detected.minPoints + detected.maxOver - fairShare).toFixed(2)} pts)`);
  console.log(`  auto guarantee = top ${detected.guaranteeLevel}\n`);

  await trial(file, 'as the app runs it', s => s);
  await trial(file, 'guarantee -> top 5', s => ({ ...s, guaranteeLevel: Math.min(s.guaranteeLevel, 5) }));
  await trial(file, 'guarantee -> off', s => ({ ...s, guaranteeLevel: 0 }));
  await trial(file, 'maxOver +1', s => ({ ...s, maxOver: s.maxOver + 1 }));
  await trial(file, 'maxOver +2', s => ({ ...s, maxOver: s.maxOver + 2 }));
  await trial(file, 'maxShifts +3', s => ({ ...s, maxShifts: s.maxShifts + 3 }));
  await trial(file, 'allowRelaxation on', s => ({ ...s, allowRelaxation: true }));
  await trial(file, 'maxOver +2 & guarantee off', s => ({ ...s, maxOver: s.maxOver + 2, guaranteeLevel: 0 }));
}

main().catch(err => { console.error(err); process.exit(1); });
