import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// Load the repository-level .env when present so TEST_DATABASE_URL can come from it.
const rootEnvFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnvFile)) {
  process.loadEnvFile(rootEnvFile);
}

export default defineConfig({
  resolve: {
    // Resolve workspace packages to their TypeScript sources during tests.
    conditions: ['source'],
  },
  ssr: {
    resolve: {
      conditions: ['source'],
    },
  },
  test: {
    include: ['test/integration/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['test/integration/support/global-setup.ts'],
    // Every file uses the same rapid_dispatch_test database and truncates its tables, so
    // nothing may run concurrently:
    //  - one worker, one file at a time, and tests inside a file never run concurrently;
    //  - each file also holds a PostgreSQL advisory lock for its whole run, which keeps
    //    separate test processes (two terminals, an editor plus the CLI) from overlapping.
    fileParallelism: false,
    maxWorkers: 1,
    sequence: { concurrent: false },
    setupFiles: ['test/integration/support/serialize-test-files.ts'],
    testTimeout: 20_000,
    hookTimeout: 120_000,
  },
});
