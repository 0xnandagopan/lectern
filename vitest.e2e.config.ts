import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Browser tests. They run in Node and drive real browsers, so they need the
// builds from `npm run build`, `build:firefox` and `build:e2e` first.
// `npm run test:e2e` does all of that.
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['tests/e2e/**/*.e2e.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // One browser at a time keeps runs predictable on small machines.
    fileParallelism: false,
  },
});
