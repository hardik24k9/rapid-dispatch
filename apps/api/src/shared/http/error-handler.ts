import type { ApiErrorResponse } from '@rapid-dispatch/contracts';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';

import { AppError } from '../errors/app-error.js';
import { isTransientConcurrencyError } from '../errors/database-errors.js';
import type { Logger } from '../logging/logger.js';

export function sendError(res: Response, error: AppError): void {
  if (error.code === 'ASSIGNMENT_CONTENDED') {
    res.setHeader('Retry-After', '1');
  }
  const body: ApiErrorResponse = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  };
  res.status(error.status).json(body);
}

export const routeNotFoundHandler: RequestHandler = (_req, res) => {
  sendError(res, new AppError(404, 'ROUTE_NOT_FOUND', 'Route not found.'));
};

/**
 * Converts any error into the standard error envelope. Expected errors keep their code;
 * everything else becomes a generic 500 so internal details never reach clients.
 */
export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }

    const appError = toAppError(error);
    if (appError.status >= 500) {
      logger.error(
        // No URL or path: they can contain personal data.
        { err: error, requestId: req.id, method: req.method },
        'Request failed',
      );
    }
    sendError(res, appError);
  };
}

function toAppError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (isHttpClientError(error)) {
    if (error.type === 'entity.parse.failed') {
      return new AppError(400, 'MALFORMED_JSON', 'The request body is not valid JSON.');
    }
    if (error.type === 'entity.too.large') {
      return new AppError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
    }
    // Any other 4xx raised by Express or its body parser, such as a path parameter that is
    // not valid percent-encoding. Its message can quote the raw input, so it is not reused.
    return new AppError(400, 'VALIDATION_ERROR', 'The request could not be read.');
  }
  if (isTransientConcurrencyError(error)) {
    return new AppError(
      409,
      'CONFLICT',
      'The resource is being updated by another request. Please retry.',
      {
        retryable: true,
      },
    );
  }
  if (isUniqueConstraintError(error)) {
    return new AppError(
      409,
      'CONFLICT',
      'The request conflicts with the current state of the resource.',
    );
  }
  return new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
}

interface HttpClientError {
  status: number;
  type?: unknown;
}

/** A 4xx error raised by Express or body-parser (they set a numeric `status`). */
function isHttpClientError(error: unknown): error is HttpClientError {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && status >= 400 && status < 500;
}

/** Prisma's P2002: a unique constraint (including partial unique indexes) was violated. */
function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}
