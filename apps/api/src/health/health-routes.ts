import { Router } from 'express';

import type { ReadinessCheck } from './readiness.js';

/** The whole response body. Deliberately minimal and stable. */
export type HealthResponse = { status: 'ok' } | { status: 'unavailable' };

/**
 * GET /health: 200 {"status":"ok"} when PostgreSQL is reachable, otherwise
 * 503 {"status":"unavailable"}. No details about the failure are returned.
 */
export function createHealthRouter(readiness: ReadinessCheck): Router {
  const router = Router();
  router.get('/', async (_req, res) => {
    const ready = await readiness.isReady();
    const body: HealthResponse = ready ? { status: 'ok' } : { status: 'unavailable' };
    res
      .status(ready ? 200 : 503)
      .set('Cache-Control', 'no-store')
      .json(body);
  });
  return router;
}
