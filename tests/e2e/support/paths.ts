import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Production builds (`npm run build`, `npm run build:firefox`). */
export const CHROME_BUILD = path.join(ROOT, '.output/chrome-mv3');
export const FIREFOX_BUILD = path.join(ROOT, '.output/firefox-mv3');

/** Test-only builds (`npm run build:e2e`). See tests/e2e/README.md. */
export const CHROME_E2E_BUILD = path.join(ROOT, '.output/chrome-mv3-e2e');
export const FIREFOX_E2E_BUILD = path.join(ROOT, '.output/firefox-mv3-e2e');

export const FIXTURES_DIR = path.join(ROOT, 'tests/fixtures');

/** Screenshots and logs. Ignored by git. */
export const ARTIFACTS_DIR = path.join(ROOT, '.artifacts/e2e');
