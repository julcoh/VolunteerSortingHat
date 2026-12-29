import type { StateStorage } from 'zustand/middleware';

/**
 * Saving work in this browser.
 *
 * Everything stays on the user's own machine. If the browser refuses (private
 * windows, a full disk), the app simply carries on without saving.
 */
export const browserStorage: StateStorage = {
  getItem(name) {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem(name, value) {
    try {
      localStorage.setItem(name, value);
    } catch {
      // Not being able to save must never interrupt the work itself.
    }
  },
  removeItem(name) {
    try {
      localStorage.removeItem(name);
    } catch {
      // Nothing saved, nothing to remove.
    }
  }
};

/** JSON has no Map, Set or Date, so those are written with a tag. */
export function replacer(this: unknown, key: string, value: unknown): unknown {
  const original = (this as Record<string, unknown>)[key];
  if (original instanceof Date) return { $date: original.getTime() };
  if (value instanceof Map) return { $map: [...value] };
  if (value instanceof Set) return { $set: [...value] };
  return value;
}

export function reviver(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object') {
    if ('$date' in value) return new Date(value.$date as number);
    if ('$map' in value) return new Map(value.$map as [unknown, unknown][]);
    if ('$set' in value) return new Set(value.$set as unknown[]);
  }
  return value;
}
