import {
  createAmbulanceRepository,
  type AmbulanceRepository,
} from '../../modules/ambulances/ambulance-repository.js';
import {
  createBookingRepository,
  type BookingRepository,
} from '../../modules/bookings/infrastructure/booking-repository.js';
import type { DatabaseClient } from './unit-of-work.js';

export interface Repositories {
  bookings: BookingRepository;
  ambulances: AmbulanceRepository;
}

export function createRepositories(db: DatabaseClient): Repositories {
  return {
    bookings: createBookingRepository(db),
    ambulances: createAmbulanceRepository(db),
  };
}
