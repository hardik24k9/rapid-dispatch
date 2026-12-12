# Security and limitations

RapidDispatch is a local portfolio demonstration with synthetic data. The protections below
reduce the risk of running it on a developer machine; they do not make it suitable for real
patients or public exposure. The [limitations](#limitations) section lists what is missing.

- [Network exposure](#network-exposure)
- [Containers](#containers)
- [HTTP security headers](#http-security-headers)
- [CORS](#cors)
- [Input validation and limits](#input-validation-and-limits)
- [Rate limiting](#rate-limiting)
- [Patient data in logs and errors](#patient-data-in-logs-and-errors)
- [Health endpoint](#health-endpoint)
- [Configuration and secrets](#configuration-and-secrets)
- [Limitations](#limitations)

## Network exposure

The API has no authentication, so it must not be reachable from other machines.

- **Compose publishes on loopback only**: PostgreSQL on `127.0.0.1:5432` and the API on
  `127.0.0.1:3000` (or the ports set by `POSTGRES_PORT` and `API_HOST_PORT`, still on
  `127.0.0.1`). The smoke test checks these bindings.
- **On the host, the API binds to loopback only.** `API_HOST` must be `127.0.0.1`,
  `localhost` or `::1`; any other value stops startup.
- **Container mode.** Inside its container the API must listen on the container interface so
  the published port works. It accepts `API_HOST=0.0.0.0` only when `API_CONTAINER_MODE` is
  exactly `true` **and** it detects a container (`/.dockerenv` or `/run/.containerenv`).
  Container mode outside a container stops startup. Compose sets it for the `api` service
  only, and the host side of the port stays on `127.0.0.1`.
- **Vite** listens on `127.0.0.1:5173` (dev) and `127.0.0.1:4173` (preview). Its `/api` proxy
  accepts only loopback `http://` targets with a port, and never Docker service names.
- PostgreSQL and the API share a private Compose network (`backend`); there is no frontend
  container and no reverse proxy.

## Containers

| Measure                        | `api`                                                                                                                      | `migrate`                                | `db`                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------- |
| Non-root user                  | yes (`node`)                                                                                                               | yes (`node`)                             | Official PostgreSQL image (entrypoint drops to the `postgres` user) |
| All Linux capabilities dropped | yes                                                                                                                        | yes                                      | no                                                                  |
| `no-new-privileges`            | yes                                                                                                                        | yes                                      | no                                                                  |
| Read-only root filesystem      | yes, with a `tmpfs` at `/tmp`                                                                                              | no                                       | no                                                                  |
| Contents                       | Compiled JavaScript and production dependencies only (no dev dependencies, no optional packages, install scripts disabled) | Build stage with the Prisma CLI and seed | `postgres:17-alpine`                                                |

- The API runs as PID 1 in exec form, so `SIGTERM` reaches its graceful shutdown.
- `.dockerignore` keeps `.env` files, Git data, `node_modules` and build output out of the
  build context.
- Base images are referenced by tag, not by digest.

## HTTP security headers

**API** (helmet, on every response including errors):

| Header                                                       | Value                                                                                                     |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `Content-Security-Policy`                                    | `default-src 'none';frame-ancestors 'none';base-uri 'none';form-action 'none'` (the API serves JSON only) |
| `Strict-Transport-Security`                                  | helmet default (only meaningful over HTTPS, which is not used locally)                                    |
| `X-Content-Type-Options`                                     | `nosniff`                                                                                                 |
| `X-Frame-Options`                                            | `SAMEORIGIN`                                                                                              |
| `Referrer-Policy`                                            | `no-referrer`                                                                                             |
| `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` | `same-origin`                                                                                             |
| `X-Powered-By`                                               | removed                                                                                                   |

**Dashboard.** `vite preview` (the production build) sends:

```text
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
X-Frame-Options: DENY
```

The dev server sends the same headers except the Content-Security-Policy, because Vite's
development tooling injects inline scripts. The headers are defined once in
`apps/web/security-headers.json` and checked by the dashboard tests.

## CORS

The dashboard calls the API through Vite's same-origin proxy, so it needs no CORS. For direct
browser calls, the API allows only the origins listed in `CORS_ORIGIN`:

- Compose sets `http://127.0.0.1:5173,http://localhost:5173` for the containerised API.
- On the host, the API's default is `http://localhost:4173,http://localhost:5173`, and
  `.env.example` sets `http://localhost:4173`.

Allowed methods are `GET`, `POST` and `PATCH`; the only allowed request header is
`Content-Type`. Other origins receive no CORS headers. `/health` is registered before CORS.

## Input validation and limits

- Every body, query string and path parameter is validated with the shared Zod schemas.
  Unknown fields and query parameters are rejected; text is trimmed and length-limited;
  coordinates must be in range; phone numbers must look like phone numbers; ids must be UUIDs.
- JSON bodies are limited to 10 KB (`413 PAYLOAD_TOO_LARGE`), and malformed JSON returns
  `400 MALFORMED_JSON`.
- Validation errors name the field and the rule, never the submitted value.
- Paging is bounded: `limit` at most 100, `page` at most 10000.
- Every SQL statement is parameterised (Prisma queries and tagged raw SQL); no input is
  concatenated into SQL.
- PostgreSQL constraints repeat the critical rules (valid coordinates, non-blank text, status
  consistency, one active booking per ambulance), so a bug in the application cannot store
  inconsistent data.

## Rate limiting

- 300 requests per minute per client across the API, and 60 writes (`POST`, `PATCH`) per
  minute. Exceeding either returns `429 RATE_LIMITED`. Limits can be tuned with
  `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX` and `RATE_LIMIT_WRITE_MAX`.
- Counters are kept in memory in the API process.
- Clients are identified by the connection's address. Requests through the Vite proxy, and
  requests reaching the API container through Docker's port publishing, share one address, so
  in practice the limits apply to all local traffic together.

## Patient data in logs and errors

Patient names and phone numbers are personal data even when synthetic, and the code treats
them that way.

- **Request logs** record only the request id, method, status code and timing: no URLs,
  query strings, headers or bodies.
- **Redaction**: `patientName`, `patientPhone`, `body`, `authorization` and cookie fields are
  replaced with `[redacted]` if they ever reach a log call.
- **Database errors** are logged by type, error codes and constraint name only, because
  PostgreSQL error details can contain row contents.
- **Events and notifications** carry identifiers, statuses, priority and vehicle details,
  never patient details. The development notification provider logs identifiers only.
- **Error responses** use stable codes. Unexpected errors return
  `500 INTERNAL_ERROR` with a generic message; stack traces are never sent to clients.
- **Dashboard**: patient details are never written to the browser console, `localStorage` or
  `sessionStorage`. The only value stored in the browser is the light/dark theme preference.
- Tests assert these rules (API log output in the HTTP and integration tests; the smoke test
  checks the container logs).

## Health endpoint

`GET /health` returns only `{"status":"ok"}` or `{"status":"unavailable"}`: no version,
configuration, database name or error detail. It is not rate limited (so container health
checks cannot exhaust the limits) and is not written to the request log; a failing check logs
only the error type and code. Responses are marked `Cache-Control: no-store`.

## Configuration and secrets

- Configuration is validated at startup. Errors name the variable and never print its value.
- `.env` is ignored by Git and by the Docker build context. `.env.example` and
  `docker-compose.yml` contain only local placeholders for synthetic data; change them in
  `.env` and never commit real credentials.
- The smoke test uses fixed synthetic credentials that exist only for its own loopback-only
  project, and never prints connection strings or the resolved Compose configuration.
- The API and the migration job use the same PostgreSQL role.

## Limitations

RapidDispatch is **not production-ready** and has **not been deployed publicly**.

- **No authentication or authorisation.** Anyone who can reach the API can read patient
  details and change bookings. It must stay on loopback.
- **Synthetic data only.** Do not enter real patient information.
- **No real integrations.** There is no connection to real ambulances, hospitals, GPS
  tracking, maps, telephony, SMS or email. Ambulance positions are static seed data, and
  distance is straight-line (Haversine), not road distance or travel time.
- **Notifications are simulated.** `DevelopmentNotificationProvider` records notifications
  in memory and logs identifiers; nothing is sent to anyone.
- **The event queue is in memory and not durable.** Queued events are lost when the API
  stops; an event can be lost if the process stops between a commit and its publication;
  failed handlers are not retried and there is no dead-letter queue. `QUEUE_PROVIDER=sqs` is
  reserved and refused at startup.
- **Single process.** Rate limits and the queue live in one API process; running several API
  instances would need shared state.
- **No TLS.** Traffic is plain HTTP on loopback.
- **Shared database role** for migrations and the API, and base images pinned by tag rather
  than digest.
- **No audit of who made a change.** Status history records what changed and when, not by
  whom.
- **Polling, not push.** The dashboard refreshes every 5 seconds and shows at most the 100 most
  urgent bookings of the selected view.
