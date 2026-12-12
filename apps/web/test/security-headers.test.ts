import { describe, expect, it } from 'vitest';

import productionHeaders from '../security-headers.json' with { type: 'json' };
import {
  DEFAULT_API_PROXY_TARGET,
  DEV_SERVER_SECURITY_HEADERS,
  PREVIEW_SECURITY_HEADERS,
  resolveApiProxyTarget,
  rewriteApiPath,
} from '../server-config.ts';

/** The approved production policy, verbatim. */
const APPROVED_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

describe('Vite preview (production) security headers', () => {
  it('use exactly the approved Content-Security-Policy', () => {
    expect(productionHeaders['Content-Security-Policy']).toBe(APPROVED_CSP);
    expect(PREVIEW_SECURITY_HEADERS['Content-Security-Policy']).toBe(APPROVED_CSP);
  });

  it('allow no inline or evaluated scripts or styles, and no wildcard sources', () => {
    expect(APPROVED_CSP).not.toMatch(/unsafe-|'strict-dynamic'|data:[^;]*script|\*/);
  });

  it('send content-type, referrer and framing protection with the policy', () => {
    expect(PREVIEW_SECURITY_HEADERS).toEqual({
      'Content-Security-Policy': APPROVED_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
  });
});

describe('Vite development server security headers', () => {
  it('keep every protection except the CSP, which hot reloading cannot run under', () => {
    expect(DEV_SERVER_SECURITY_HEADERS).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
  });
});

describe('API proxy target', () => {
  it('defaults to the API on its loopback-published port', () => {
    expect(DEFAULT_API_PROXY_TARGET).toBe('http://127.0.0.1:3000');
    expect(resolveApiProxyTarget(undefined)).toBe('http://127.0.0.1:3000');
    expect(resolveApiProxyTarget('')).toBe('http://127.0.0.1:3000');
  });

  it.each([
    ['http://127.0.0.1:13000', 'http://127.0.0.1:13000'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://[::1]:3000', 'http://[::1]:3000'],
    ['http://127.0.0.1:3000/', 'http://127.0.0.1:3000'],
  ])('accepts the loopback target %s', (value, expected) => {
    expect(resolveApiProxyTarget(value)).toBe(expected);
  });

  it.each([
    ['a Docker service name', 'http://api:3000'],
    ['a LAN address', 'http://192.168.1.20:3000'],
    ['the wildcard address', 'http://0.0.0.0:3000'],
    ['another loopback-looking host', 'http://127.0.0.2:3000'],
    ['an external host', 'http://api.example.com:3000'],
    ['a look-alike host', 'http://localhost.example.com:3000'],
    ['HTTPS', 'https://127.0.0.1:3000'],
    ['no port', 'http://127.0.0.1'],
    ['a path', 'http://127.0.0.1:3000/api'],
    ['credentials', 'http://user:secret@127.0.0.1:3000'],
    ['a user name', 'http://user@127.0.0.1:3000'],
    ['a query', 'http://127.0.0.1:3000?x=1'],
    ['not a URL', '127.0.0.1:3000'],
  ])('rejects %s', (_label, value) => {
    expect(() => resolveApiProxyTarget(value)).toThrow(/API_PROXY_TARGET must be/);
    try {
      resolveApiProxyTarget(value);
    } catch (error) {
      expect(String(error)).not.toContain('secret');
    }
  });
});

describe('API proxy path rewrite', () => {
  it.each([
    ['/api/bookings', '/bookings'],
    ['/api/bookings?limit=100', '/bookings?limit=100'],
    ['/api/bookings/0000/assign', '/bookings/0000/assign'],
    ['/api/health', '/health'],
    ['/api', '/'],
    ['/api/', '/'],
    ['/apifoo', '/apifoo'],
  ])('rewrites %s to %s', (path, expected) => {
    expect(rewriteApiPath(path)).toBe(expected);
  });
});
