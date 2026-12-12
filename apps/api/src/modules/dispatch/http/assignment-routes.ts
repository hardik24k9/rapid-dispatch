import {
  assignBookingRequestSchema,
  bookingIdParamsSchema,
  type BookingDetailEnvelope,
} from '@rapid-dispatch/contracts';
import { Router } from 'express';

import { parseRequest } from '../../../shared/http/validation.js';
import { toBookingDetailResponse } from '../../bookings/booking-mapper.js';
import type { AssignmentService } from '../application/assignment-service.js';

/** Mounted under /bookings: POST /bookings/:id/assign */
export function createAssignmentRouter(assignments: AssignmentService): Router {
  const router = Router();

  router.post('/:id/assign', async (req, res) => {
    const { id } = parseRequest(bookingIdParamsSchema, req.params, 'params');
    const { ambulanceId } = parseRequest(assignBookingRequestSchema, req.body, 'body');
    const booking = await assignments.assignAmbulance(id, ambulanceId);
    const body: BookingDetailEnvelope = { data: toBookingDetailResponse(booking) };
    res.json(body);
  });

  return router;
}
