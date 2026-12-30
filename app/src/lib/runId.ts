/** No vowels, so no words; no 0, 1 or L, which look like other characters. */
const LETTERS = '23456789BCDFGHJKMNPQRSTVWXYZ';

/** A short name for one run of the sorter: about 600,000 are possible. */
export function newRunId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), n => LETTERS[n % LETTERS.length]).join('');
}

/** The end of every download's name: "26-12-30_K7QM", for the day it is saved and the run it came from. */
export function fileStamp(runId: string | undefined, today = new Date()): string {
  const day = [today.getFullYear() % 100, today.getMonth() + 1, today.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  return runId ? `${day}_${runId}` : day;
}
