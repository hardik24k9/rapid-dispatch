import { pino, type DestinationStream, type Logger, type LevelWithSilent } from 'pino';

export type { Logger };

/**
 * Fields that must never be written to logs. Request and response bodies are not logged
 * at all; these paths are a safety net in case an object containing them is logged.
 */
const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.patientName',
  '*.patientPhone',
  '*.body',
  'patientName',
  'patientPhone',
  'body',
];

export function createLogger(level: LevelWithSilent, destination?: DestinationStream): Logger {
  const options = {
    level,
    base: null,
    redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
    serializers: { err: serializeError },
  };
  return destination === undefined ? pino(options) : pino(options, destination);
}

interface SafeErrorLog {
  type: string;
  code?: string;
  sqlState?: string;
  constraint?: string;
  message?: string;
  stack?: string;
}

/**
 * Logs errors without leaking data. Database errors carry row contents in their message and
 * metadata (for example PostgreSQL's "Failing row contains (...)" detail, which includes patient
 * details), so for those only the error type, codes and constraint name are kept. Other errors
 * keep their message and stack.
 */
export function serializeError(error: unknown): SafeErrorLog {
  if (!(error instanceof Error)) {
    return { type: typeof error };
  }
  const record = error as Error & { code?: unknown; meta?: unknown };
  const code = typeof record.code === 'string' ? record.code : undefined;
  if (isDatabaseError(record.name, code)) {
    const cause = driverErrorCause(record.meta);
    const sqlState = typeof cause?.originalCode === 'string' ? cause.originalCode : undefined;
    const constraint = constraintName(cause);
    return {
      type: record.name,
      ...(code === undefined ? {} : { code }),
      ...(sqlState === undefined ? {} : { sqlState }),
      ...(constraint === undefined ? {} : { constraint }),
    };
  }
  return {
    type: record.name,
    ...(code === undefined ? {} : { code }),
    message: record.message,
    ...(record.stack === undefined ? {} : { stack: record.stack }),
  };
}

function isDatabaseError(name: string, code: string | undefined): boolean {
  return (
    name.startsWith('PrismaClient') ||
    name === 'DriverAdapterError' ||
    name === 'DatabaseError' ||
    (code !== undefined && /^P\d{4}$/.test(code))
  );
}

interface DriverErrorCause {
  originalCode?: unknown;
  originalMessage?: unknown;
  constraint?: unknown;
}

function driverErrorCause(meta: unknown): DriverErrorCause | undefined {
  if (typeof meta !== 'object' || meta === null) {
    return undefined;
  }
  const cause = (meta as { driverAdapterError?: { cause?: unknown } }).driverAdapterError?.cause;
  return typeof cause === 'object' && cause !== null ? cause : undefined;
}

/**
 * The constraint name comes from the structured field when present, otherwise from the
 * driver's one-line message (which names the constraint but holds no row data).
 */
function constraintName(cause: DriverErrorCause | undefined): string | undefined {
  const constraint = cause?.constraint;
  if (typeof constraint === 'object' && constraint !== null && 'index' in constraint) {
    return typeof constraint.index === 'string' ? constraint.index : undefined;
  }
  if (typeof constraint === 'string') {
    return constraint;
  }
  const message = cause?.originalMessage;
  if (typeof message === 'string') {
    return /constraint "([^"]+)"/.exec(message)?.[1];
  }
  return undefined;
}
