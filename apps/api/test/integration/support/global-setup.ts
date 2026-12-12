import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { getTestDatabaseUrl } from './test-database.js';

const apiDirectory = fileURLToPath(new URL('../../../', import.meta.url));

/** Applies the committed migrations to the test database before any test runs. */
export default function setup(): void {
  const testDatabaseUrl = getTestDatabaseUrl();
  execFileSync('npx', ['--no-install', 'prisma', 'migrate', 'deploy'], {
    cwd: apiDirectory,
    env: { ...process.env, DATABASE_URL: testDatabaseUrl },
    stdio: 'inherit',
  });
}
