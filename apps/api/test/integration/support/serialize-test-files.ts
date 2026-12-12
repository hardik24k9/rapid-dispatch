import { afterAll, beforeAll } from 'vitest';

import { acquireIntegrationTestLock } from './test-database.js';

// Registered for every integration test file through `setupFiles`.
// Each file waits for exclusive use of rapid_dispatch_test before its own hooks and tests run.
let release: (() => Promise<void>) | undefined;

beforeAll(async () => {
  release = await acquireIntegrationTestLock();
});

afterAll(async () => {
  await release?.();
  release = undefined;
});
