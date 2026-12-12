import type { AmbulanceListResponse } from '@rapid-dispatch/contracts';
import { Router } from 'express';

import { toAmbulanceResponse } from './ambulance-mapper.js';
import type { AmbulanceService } from './ambulance-service.js';

export function createAmbulanceRouter(ambulances: AmbulanceService): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    const fleet = await ambulances.listAmbulances();
    const body: AmbulanceListResponse = { data: fleet.map(toAmbulanceResponse) };
    res.json(body);
  });

  return router;
}
