import { z } from 'zod';

import { AMBULANCE_STATUSES, AMBULANCE_TYPES } from '../enums.js';
import { uuidSchema } from './common.js';

export const ambulanceSummarySchema = z.object({
  id: uuidSchema,
  vehicleNumber: z.string(),
  callSign: z.string().nullable(),
  type: z.enum(AMBULANCE_TYPES),
});
export type AmbulanceSummary = z.infer<typeof ambulanceSummarySchema>;

export const ambulanceSchema = ambulanceSummarySchema.extend({
  status: z.enum(AMBULANCE_STATUSES),
  latitude: z.number(),
  longitude: z.number(),
});
export type AmbulanceResponse = z.infer<typeof ambulanceSchema>;

export const ambulanceListResponseSchema = z.object({ data: z.array(ambulanceSchema) });
export type AmbulanceListResponse = z.infer<typeof ambulanceListResponseSchema>;
