import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env files itself. Load the repository-level .env when it exists;
// otherwise rely on variables already present in the environment (for example in Docker).
const rootEnvFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnvFile)) {
  process.loadEnvFile(rootEnvFile);
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx --conditions=source prisma/seed.ts',
  },
  datasource: {
    // Read directly so that commands without a database (validate, generate) still work.
    // Commands that need a database fail with a clear "connection url is empty" error.
    url: process.env['DATABASE_URL'] ?? '',
  },
});
