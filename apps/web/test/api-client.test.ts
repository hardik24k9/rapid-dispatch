import { describe, expect, it, vi } from 'vitest';

import { createApiClient, type FetchFunction } from '../src/lib/api/api-client';
import { ApiError, describeApiError } from '../src/lib/api/errors';
import { listResponse, makeAmbulance, makeBooking, makeDetail, must } from './fixtures';

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

function clientWith(...responses: (Response | Error | DOMException)[]) {
  const fetchMock = vi.fn<FetchFunction>();
  for (const response of responses) {
    if (!(response instanceof Response)) {
      fetchMock.mockRejectedValueOnce(response);
    } else {
      fetchMock.mockResolvedValueOnce(response);
    }
  }
  return { client: createApiClient({ baseUrl: '/api/', fetch: fetchMock }), fetchMock };
}

async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('Expected the request to fail.');
}

describe('API client requests', () => {
  it('lists bookings with query parameters and unwraps the data envelope', async () => {
    const booking = makeBooking();
    const { client, fetchMock } = clientWith(jsonResponse(200, listResponse([booking], 1)));
    const result = await client.listBookings({ status: 'COMPLETED', limit: 100 });

    expect(result.data).toEqual([booking]);
    expect(result.meta.total).toBe(1);
    const [url, init] = must(fetchMock.mock.calls[0], 'a fetch call');
    expect(url).toBe('/api/bookings?status=COMPLETED&limit=100');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });

  it('creates a booking with a JSON body and returns the created booking', async () => {
    const detail = makeDetail();
    const { client, fetchMock } = clientWith(jsonResponse(201, { data: detail }));
    const input = {
      patientName: 'Synthetic Patient',
      patientPhone: '+91 90000 11111',
      pickupLatitude: 17.4,
      pickupLongitude: 78.4,
      destinationHospital: 'Synthetic General Hospital',
      priority: 'URGENT' as const,
    };

    await expect(client.createBooking(input)).resolves.toEqual(detail);
    const [url, init] = must(fetchMock.mock.calls[0], 'a fetch call');
    expect(url).toBe('/api/bookings');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual(input);
  });

  it('requests automatic dispatch with an empty object body', async () => {
    const detail = makeDetail({ status: 'ASSIGNED' });
    const { client, fetchMock } = clientWith(jsonResponse(200, { data: detail }));
    await client.assignBooking(detail.id);
    const [url, init] = must(fetchMock.mock.calls[0], 'a fetch call');
    expect(url).toBe(`/api/bookings/${detail.id}/assign`);
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{}');
  });

  it('sends a dispatcher-chosen ambulance as ambulanceId', async () => {
    const detail = makeDetail({ status: 'ASSIGNED' });
    const { client, fetchMock } = clientWith(jsonResponse(200, { data: detail }));
    const ambulanceId = makeAmbulance().id;
    await client.assignBooking(detail.id, ambulanceId);
    const [url, init] = must(fetchMock.mock.calls[0], 'a fetch call');
    expect(url).toBe(`/api/bookings/${detail.id}/assign`);
    expect(JSON.parse(init.body as string)).toEqual({ ambulanceId });
  });

  it('counts bookings from the server total with a one-item page', async () => {
    const { client, fetchMock } = clientWith(jsonResponse(200, listResponse([makeBooking()], 57)));
    await expect(client.countBookings({ status: 'REQUESTED' })).resolves.toBe(57);
    const [url] = must(fetchMock.mock.calls[0], 'a fetch call');
    expect(url).toBe('/api/bookings?status=REQUESTED&limit=1');
  });

  it('updates status with PATCH and encodes the id in the path', async () => {
    const detail = makeDetail({ status: 'EN_ROUTE' });
    const { client, fetchMock } = clientWith(jsonResponse(200, { data: detail }));
    await client.updateBookingStatus('a/b?c', 'EN_ROUTE');
    const [url, init] = must(fetchMock.mock.calls[0], 'a fetch call');
    expect(url).toBe('/api/bookings/a%2Fb%3Fc/status');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ status: 'EN_ROUTE' });
  });

  it('returns the fleet list', async () => {
    const fleet = [makeAmbulance(), makeAmbulance({ status: 'BUSY', type: 'BLS', callSign: null })];
    const { client } = clientWith(jsonResponse(200, { data: fleet }));
    await expect(client.listAmbulances()).resolves.toEqual(fleet);
  });
});

describe('API client failures', () => {
  it('turns a 409 error envelope into a conflict with its code and Retry-After', async () => {
    const { client } = clientWith(
      jsonResponse(
        409,
        { error: { code: 'ASSIGNMENT_CONTENDED', message: 'Locked.' } },
        { 'Retry-After': '1' },
      ),
    );
    const error = await captureError(client.assignBooking(makeBooking().id));
    expect(error.kind).toBe('http');
    expect(error.status).toBe(409);
    expect(error.code).toBe('ASSIGNMENT_CONTENDED');
    expect(error.isConflict).toBe(true);
    expect(error.retryAfterSeconds).toBe(1);
    expect(describeApiError(error)).toMatch(/try again in a moment/i);
  });

  it('keeps validation issues from a 400 response', async () => {
    const { client } = clientWith(
      jsonResponse(400, {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'The request is invalid.',
          details: { issues: [{ path: 'body.patientPhone', message: 'Must be a phone number' }] },
        },
      }),
    );
    const error = await captureError(client.listAmbulances());
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.issues).toEqual([
      { path: 'body.patientPhone', message: 'Must be a phone number' },
    ]);
  });

  it('reports an unreachable API as a network error', async () => {
    const { client } = clientWith(new TypeError('Failed to fetch'));
    const error = await captureError(client.listAmbulances());
    expect(error.kind).toBe('network');
    expect(describeApiError(error)).toMatch(/cannot reach the dispatch api/i);
  });

  it('reports a request cancelled by its signal as aborted, not as a network failure', async () => {
    const controller = new AbortController();
    controller.abort();
    const { client } = clientWith(new DOMException('Aborted', 'AbortError'));
    const error = await captureError(client.listAmbulances(controller.signal));
    expect(error.kind).toBe('aborted');
  });

  it('handles a non-JSON error page from a proxy', async () => {
    const { client } = clientWith(
      new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    const error = await captureError(client.listAmbulances());
    expect(error).toMatchObject({ kind: 'http', status: 502, code: null });
    expect(describeApiError(error)).toMatch(/internal error/i);
  });

  it('rejects a successful response that is not JSON', async () => {
    const { client } = clientWith(
      new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } }),
    );
    const error = await captureError(client.listAmbulances());
    expect(error.kind).toBe('invalid-response');
  });

  it('rejects JSON that does not match the shared contract', async () => {
    const { client } = clientWith(jsonResponse(200, { data: [{ id: 'not-a-uuid' }] }));
    const error = await captureError(client.listAmbulances());
    expect(error.kind).toBe('invalid-response');
  });

  it('rejects malformed JSON', async () => {
    const { client } = clientWith(
      new Response('{"data": [', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const error = await captureError(client.listAmbulances());
    expect(error.kind).toBe('invalid-response');
  });

  it('never logs, and never puts server messages or patient details in its errors', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method),
    );
    const { client } = clientWith(
      jsonResponse(409, {
        error: { code: 'INVALID_STATUS_TRANSITION', message: 'Synthetic Patient cannot move' },
      }),
    );
    const error = await captureError(
      client.createBooking({
        patientName: 'Synthetic Patient',
        patientPhone: '+91 90000 11111',
        pickupLatitude: 17.4,
        pickupLongitude: 78.4,
        destinationHospital: 'Synthetic General Hospital',
        priority: 'NORMAL',
      }),
    );
    expect(error.message).not.toContain('Synthetic Patient');
    expect(describeApiError(error)).not.toContain('Synthetic Patient');
    for (const spy of consoleSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('does not use browser storage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { client } = clientWith(jsonResponse(200, listResponse([makeBooking()])));
    await client.listBookings();
    expect(setItem).not.toHaveBeenCalled();
  });
});
