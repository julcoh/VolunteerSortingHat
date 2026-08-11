import highsLoader from 'highs';
// The .wasm ships with the `highs` npm package and is emitted as a hashed asset
// by Vite, so it is served from this app's own origin. Nothing is fetched from
// a third-party CDN at runtime - the tool works offline and volunteer data
// never shares a page with someone else's script.
import wasmUrl from 'highs/runtime?url';
import type { HighsLike } from './highsTypes';

/**
 * Load a fresh HiGHS instance.
 *
 * Deliberately NOT cached: a long-lived WASM instance accumulates heap state
 * across solves, which is the most likely source of the "table index is out of
 * bounds" / "signature mismatch" crashes seen in stress testing. Each solve
 * runs in its own worker with its own instance.
 */
export async function loadHighs(): Promise<HighsLike> {
  return await highsLoader({ locateFile: () => wasmUrl });
}
