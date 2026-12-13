import { existsSync } from 'node:fs';
import { isIPv4 } from 'node:net';

import { z } from 'zod';

import { QUEUE_PROVIDER_KINDS } from '../infrastructure/queue/create-queue-provider.js';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

/**
 * The API has no authentication, so it may only listen on a loopback address:
 * "localhost", an IPv4 address in 127.0.0.0/8, or the IPv6 loopback "::1".
 * Wildcards (0.0.0.0, ::), LAN addresses and other hostnames are rejected.
 */
export function isLoopbackHost(host: string): boolean {
  if (host === 'localhost' || host === '::1') {
    return true;
  }
  return isIPv4(host) && host.split('.')[0] === '127';
}

/**
 * The only non-loopback address the API may bind to, and only in container mode: every interface
 * of its own container. Docker Compose publishes the port on the host's 127.0.0.1 only, so the
 * API stays unreachable from other machines.
 */
export const CONTAINER_BIND_HOST = '0.0.0.0';

/** Where the API is running. Container mode is refused anywhere else. */
export interface RuntimeEnvironment {
  isContainer: boolean;
}

/**
 * Docker creates /.dockerenv in every container; Podman creates /run/.containerenv.
 * Render sets RENDER=true for hosted services, including Docker services.
 */
export function detectRuntimeEnvironment(
  fileExists: (path: string) => boolean = existsSync,
  source: NodeJS.ProcessEnv = process.env,
): RuntimeEnvironment {
  return {
    isContainer:
      fileExists('/.dockerenv') || fileExists('/run/.containerenv') || source['RENDER'] === 'true',
  };
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /**
   * Explicit opt-in, set only by the Docker Compose API service. Exactly "true" or "false".
   * When true, API_HOST may also be 0.0.0.0 (checked below); nothing else is relaxed.
   */
  API_CONTAINER_MODE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /** Loopback only; see the check below for the single container-mode exception. */
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Comma-separated list of browser origins allowed to call the API. */
  CORS_ORIGIN: z
    .string()
    .default('http://localhost:4173,http://localhost:5173')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    )
    .pipe(z.array(z.url()).min(1)),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).default(60_000),
  /** Requests per client per window for all routes. Sized for a dashboard polling every few seconds. */
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
  /** Additional, stricter limit for POST/PATCH requests per client per window. */
  RATE_LIMIT_WRITE_MAX: z.coerce.number().int().min(1).default(60),
  /** Queue implementation. Only "in-memory" exists; "sqs" is reserved and fails at startup. */
  QUEUE_PROVIDER: z.enum(QUEUE_PROVIDER_KINDS).default('in-memory'),
});

function configSchema(runtime: RuntimeEnvironment) {
  return envSchema.superRefine((config, context) => {
    if (config.API_CONTAINER_MODE && !runtime.isContainer) {
      context.addIssue({
        code: 'custom',
        path: ['API_CONTAINER_MODE'],
        message: 'Container mode is only allowed inside a container',
      });
      return;
    }
    if (isLoopbackHost(config.API_HOST)) {
      return;
    }
    if (config.API_CONTAINER_MODE && config.API_HOST === CONTAINER_BIND_HOST) {
      return;
    }
    context.addIssue({
      code: 'custom',
      path: ['API_HOST'],
      message: config.API_CONTAINER_MODE
        ? 'Must be a loopback address or, in container mode, 0.0.0.0'
        : 'Must be a loopback address: localhost, 127.x.x.x or ::1',
    });
  });
}

export type AppConfig = z.output<typeof envSchema>;

/**
 * Validates configuration at startup. Errors name the offending variables but never
 * include their values, so secrets such as DATABASE_URL cannot leak into logs.
 */
export function loadConfig(
  source: NodeJS.ProcessEnv = process.env,
  runtime: RuntimeEnvironment = detectRuntimeEnvironment(existsSync, source),
): AppConfig {
  const configSource = {
    ...source,
    API_PORT: source['API_PORT'] ?? source['PORT'],
  };
  const result = configSchema(runtime).safeParse(configSource);
  if (!result.success) {
    const variables = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(`Invalid configuration for: ${variables.join(', ')}`);
  }
  return result.data;
}
