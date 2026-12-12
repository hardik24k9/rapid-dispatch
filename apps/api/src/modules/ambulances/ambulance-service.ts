import type { UnitOfWork } from '../../infrastructure/database/unit-of-work.js';
import type { Repositories } from '../../infrastructure/database/repositories.js';
import type { AmbulanceRecord } from './ambulance-repository.js';

export class AmbulanceService {
  constructor(private readonly unitOfWork: UnitOfWork<Repositories>) {}

  listAmbulances(): Promise<AmbulanceRecord[]> {
    return this.unitOfWork.repositories.ambulances.listAll();
  }
}
