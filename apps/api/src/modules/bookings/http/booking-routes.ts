import {
  bookingIdParamsSchema,
  createBookingRequestSchema,
  listBookingsQuerySchema,
  updateBookingStatusRequestSchema,
  type BookingDetailEnvelope,
  type BookingListResponse,
} from '@rapid-dispatch/contracts';
import { Router } from 'express';

import { parseRequest } from '../../../shared/http/validation.js';
import type { BookingService } from '../application/booking-service.js';
import { toBookingDetailResponse, toBookingResponse } from '../booking-mapper.js';

export function createBookingRouter(bookings: BookingService): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    const input = parseRequest(createBookingRequestSchema, req.body, 'body');
    const booking = await bookings.createBooking(input);
    const body: BookingDetailEnvelope = { data: toBookingDetailResponse(booking) };
    res.status(201).location(`/bookings/${booking.id}`).json(body);
  });

  router.get('/', async (req, res) => {
    const query = parseRequest(listBookingsQuerySchema, req.query, 'query');
    const { items, meta } = await bookings.listBookings(query);
    const body: BookingListResponse = { data: items.map(toBookingResponse), meta };
    res.json(body);
  });

  router.get('/:id', async (req, res) => {
    const { id } = parseRequest(bookingIdParamsSchema, req.params, 'params');
    const booking = await bookings.getBooking(id);
    const body: BookingDetailEnvelope = { data: toBookingDetailResponse(booking) };
    res.json(body);
  });

  router.patch('/:id/status', async (req, res) => {
    const { id } = parseRequest(bookingIdParamsSchema, req.params, 'params');
    const { status } = parseRequest(updateBookingStatusRequestSchema, req.body, 'body');
    const booking = await bookings.updateStatus(id, status);
    const body: BookingDetailEnvelope = { data: toBookingDetailResponse(booking) };
    res.json(body);
  });

  return router;
}
