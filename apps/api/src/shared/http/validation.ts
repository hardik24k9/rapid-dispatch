import type { ValidationIssue } from '@rapid-dispatch/contracts';
import type { z } from 'zod';

import { AppError } from '../errors/app-error.js';

export type RequestPart = 'body' | 'query' | 'params';

/**
 * Parses one part of a request with a contract schema. On failure throws a 400
 * VALIDATION_ERROR listing field paths and messages. Submitted values are never echoed.
 */
export function parseRequest<S extends z.ZodType>(
  schema: S,
  value: unknown,
  part: RequestPart,
): z.output<S> {
  const result = schema.safeParse(value ?? {});
  if (result.success) {
    return result.data;
  }
  const issues: ValidationIssue[] = result.error.issues.map((issue) => ({
    path: [part, ...issue.path.map(String)].join('.'),
    message: issue.message,
  }));
  throw new AppError(400, 'VALIDATION_ERROR', 'The request is invalid.', { issues });
}
