import { describe, expect, it } from 'vitest';

import integrationConfig from '../../vitest.config.js';

describe('integration test configuration', () => {
  // All integration files share rapid_dispatch_test and truncate its tables, so these
  // settings must never be loosened.
  it('runs integration files one at a time in a single worker', () => {
    const test = integrationConfig.test ?? {};
    expect(test.fileParallelism).toBe(false);
    expect(test.maxWorkers).toBe(1);
    expect(test.sequence?.concurrent).toBe(false);
  });

  it('serialises every file with the database advisory lock', () => {
    expect(integrationConfig.test?.setupFiles).toEqual([
      'test/integration/support/serialize-test-files.ts',
    ]);
  });
});
