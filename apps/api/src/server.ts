import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createApplication } from './composition-root.js';
import { loadConfig } from './config/env.js';

// Load the repository-level .env when it exists. Variables already set in the environment win.
const rootEnvFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnvFile)) {
  process.loadEnvFile(rootEnvFile);
}

const config = loadConfig();
const application = createApplication(config);
const { logger } = application;

const server = application.app.listen(config.API_PORT, config.API_HOST, () => {
  logger.info({ host: config.API_HOST, port: config.API_PORT }, 'API listening');
});

let shuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  server.close(() => {
    application
      .close()
      .then(() => {
        process.exit(0);
      })
      .catch((error: unknown) => {
        logger.error({ err: error }, 'Error while closing the database connection');
        process.exit(1);
      });
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
