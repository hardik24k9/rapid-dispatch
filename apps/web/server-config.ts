import productionSecurityHeaders from './security-headers.json' with { type: 'json' };

/**
 * Settings for the host-run Vite servers (dev and preview), kept free of Node APIs so the
 * dashboard's tests can check them.
 */

/** The API's loopback-published port, both for `npm run dev -w @rapid-dispatch/api` and Compose. */
export const DEFAULT_API_PROXY_TARGET = 'http://127.0.0.1:3000';

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Where the `/api` proxy sends requests. The API is unauthenticated and only ever published on
 * loopback, so only `http://<loopback>:<port>` is accepted: no other hosts (including Docker
 * service names, which do not resolve on the host), no HTTPS, paths, credentials or queries.
 * Errors never echo the value.
 */
export function resolveApiProxyTarget(value: string | undefined): string {
  if (value === undefined || value.trim() === '') {
    return DEFAULT_API_PROXY_TARGET;
  }
  const invalid = new Error(
    'API_PROXY_TARGET must be http://127.0.0.1:<port>, http://localhost:<port> or http://[::1]:<port>.',
  );
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw invalid;
  }
  const valid =
    url.protocol === 'http:' &&
    LOOPBACK_HOSTNAMES.has(url.hostname) &&
    url.port !== '' &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === '';
  if (!valid) {
    throw invalid;
  }
  return url.origin;
}

/**
 * Strips the `/api` prefix before the request reaches the API: "/api/bookings?x=1" becomes
 * "/bookings?x=1" and "/api" becomes "/". Anything else that merely starts with "/api" (such as
 * "/apifoo") is passed through unchanged, and the API answers it with 404.
 */
export function rewriteApiPath(path: string): string {
  return path.replace(/^\/api(?=\/|$)/, '') || '/';
}

/** Full production headers, including the approved Content-Security-Policy. Used by preview. */
export const PREVIEW_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  ...productionSecurityHeaders,
};

/**
 * Development server headers: everything except the Content-Security-Policy, because hot
 * reloading needs inline scripts. Production assets are only served by the preview.
 */
export const DEV_SERVER_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(productionSecurityHeaders).filter(([name]) => name !== 'Content-Security-Policy'),
);
