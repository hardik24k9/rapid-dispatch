import type { AmbulanceResponse, AmbulanceSummary } from '@rapid-dispatch/contracts';

import type { AmbulanceRecord } from './ambulance-repository.js';

export function toAmbulanceResponse(ambulance: AmbulanceRecord): AmbulanceResponse {
  return {
    id: ambulance.id,
    vehicleNumber: ambulance.vehicleNumber,
    callSign: ambulance.callSign,
    type: ambulance.type,
    status: ambulance.status,
    latitude: ambulance.latitude,
    longitude: ambulance.longitude,
  };
}

export function toAmbulanceSummary(
  ambulance: Pick<AmbulanceRecord, 'id' | 'vehicleNumber' | 'callSign' | 'type'>,
): AmbulanceSummary {
  return {
    id: ambulance.id,
    vehicleNumber: ambulance.vehicleNumber,
    callSign: ambulance.callSign,
    type: ambulance.type,
  };
}
