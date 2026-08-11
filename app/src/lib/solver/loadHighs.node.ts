import highsLoader from 'highs';
import type { HighsLike } from './highsTypes';

/**
 * Load a HiGHS instance under Node (tests and the stress-test harness).
 * The browser build uses loadHighs.browser.ts instead, which points the
 * loader at the bundled .wasm asset.
 */
export async function loadHighs(): Promise<HighsLike> {
  return await highsLoader();
}
