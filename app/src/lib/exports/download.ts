import { strToU8, zipSync } from 'fflate';

export function downloadBlob(content: BlobPart, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  // Give the browser a moment to start reading before the data goes away.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** A person's name as a filename every system accepts. */
export function safeFilename(name: string): string {
  return name.normalize('NFC').replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/\s+/g, '-') || 'person';
}

/** Bundle text files into one .zip. */
export function zipFiles(files: { name: string; content: string }[]): Uint8Array<ArrayBuffer> {
  const entries: Record<string, Uint8Array> = {};
  const taken = new Set<string>();
  for (const file of files) {
    let name = file.name;
    // Two people can share a name; Windows also ignores case.
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = file.name.replace(/(\.\w+)$/, `-${n}$1`);
    taken.add(name.toLowerCase());
    entries[name] = strToU8(file.content);
  }
  return zipSync(entries) as Uint8Array<ArrayBuffer>;
}
