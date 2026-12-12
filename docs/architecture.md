# Architecture

This document describes how RapidDispatch is built, based on the code in this repository.

- [Components](#components)
- [Repository layout](#repository-layout)
- [Runtime topology](#runtime-topology)
- [Inside the API](#inside-the-api)
- [Booking lifecycle and status history](#booking-lifecycle-and-status-history)
- [Ambulance assignment and locking](#ambulance-assignment-and-locking)
- [Critical bookings: ALS preference and BLS fallback](#critical-bookings-als-preference-and-bls-fallback)
- [Status changes and ambulance release](#status-changes-and-ambulance-release)
- [Events and notifications](#events-and-notifications)
- [Health and readiness](#health-and-readiness)
- [Dashboard](#dashboard)

## Components

| Component     | Location                 | Responsibility                                                                                                            |
| ------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Dashboard     | `apps/web`               | React single-page app for dispatchers, served by Vite on the host. Calls the API through Vite's same-origin `/api` proxy. |
| API           | `apps/api`               | Express HTTP API: validation, booking lifecycle, ambulance assignment, events, health.                                    |
| Contracts     | `packages/contracts`     | Zod schemas, enums, error codes, event schemas and the booking state machine, shared by API and dashboard.                |
| PostgreSQL    | Docker service `db`      | System of record: ambulances, bookings and their status history.                                                          |
| Migration job | Docker service `migrate` | Applies committed migrations and the idempotent seed, then exits.                                                         |

## Repository layout

```text
apps/
  api/
    prisma/            schema, reviewed SQL migrations, synthetic seed
    src/
      app.ts           Express app: security middleware, routes, error handling
      composition-root.ts   wires configuration, database, queue and services
      server.ts        process entry point and graceful shutdown
      config/          environment validation
      health/          GET /health and the database readiness check
      infrastructure/  Prisma client, unit of work, queue provider
      modules/         ambulances, bookings, dispatch, notifications
      shared/          errors, HTTP helpers, logging
    test/unit/         no database
    test/integration/  real PostgreSQL (rapid_dispatch_test)
  web/
    src/               app shell, features (bookings, ambulances), hooks, API client
    test/              component and unit tests (jsdom)
    vite.config.ts     dev server, preview, /api proxy, security headers
packages/
  contracts/           shared schemas and state machine
docker/
  api/Dockerfile       API runtime and migration images
  postgres/init/       creates the test database on first start
  smoke-test.sh        isolated Docker smoke test
docker-compose.yml     db, migrate and api
```

## Runtime topology

```mermaid
flowchart LR
  subgraph Host["Developer machine (host)"]
    Browser["Browser"]
    Vite["Vite dev server<br/>127.0.0.1:5173"]
  end

  subgraph Compose["Docker Compose project: rapid-dispatch (network: backend)"]
    DB[("db: PostgreSQL 17<br/>container port 5432")]
    Migrate["migrate (one-shot)<br/>prisma migrate deploy, then seed"]
    API["api: Express<br/>container port 3000"]
  end

  Browser -->|"page and /api/..."| Vite
  Vite -->|"proxy to http://127.0.0.1:3000<br/>(/api prefix removed)"| API
  API --> DB
  Migrate --> DB
  Host -. "127.0.0.1:5432" .-> DB
  Host -. "127.0.0.1:3000" .-> API
```

**Service order.** Compose starts the services with these conditions:

```mermaid
flowchart LR
  DB["db"] -->|"service_healthy (pg_isready)"| Migrate["migrate"]
  Migrate -->|"service_completed_successfully"| API["api"]
  DB -->|"service_healthy"| API
```

- `db` runs `postgres:17-alpine` with a named volume (`db-data`). On first initialisation it
  runs `docker/postgres/init/01-create-test-database.sql`, mounted read-only, which creates
  `rapid_dispatch_test`.
- `migrate` is built from the `migrate` target of `docker/api/Dockerfile`. It runs
  `prisma migrate deploy` and then the seed, and exits non-zero if either fails. The API never
  runs migrations itself.
- `api` is built from the `runtime` target: compiled JavaScript and production dependencies
  only, started with `node apps/api/dist/server.js` as PID 1 so that `SIGTERM` reaches the
  graceful shutdown.

**Ports.** Compose publishes `127.0.0.1:5432` (PostgreSQL) and `127.0.0.1:3000` (API). There
is no dashboard container: Vite runs on the host and reaches the API through its loopback
port, never through Docker service names. The proxy target is validated to be a loopback
`http://` URL (`apps/web/server-config.ts`).

**Binding inside the container.** On the host, the API may only bind to a loopback address.
Inside its container it must listen on the container's interface so the published port works.
Compose sets `API_CONTAINER_MODE=true` and `API_HOST=0.0.0.0` for the `api` service only; the
API accepts `0.0.0.0` only in that mode and refuses container mode outside a container. See
[Security](security.md#network-exposure).

## Inside the API

```mermaid
flowchart TB
  Request["HTTP request"] --> MW["Middleware: request log (no URLs), helmet,<br/>/health, CORS, rate limits, JSON body (10 KB)"]
  MW --> Routes["Routes: bookings, assignment, ambulances"]
  Routes --> Validation["Zod validation (shared contracts)"]
  Validation --> Services["Services: BookingService, DispatchService, AmbulanceService"]
  Services --> UoW["Unit of work: one Prisma transaction,<br/>lock_timeout per transaction"]
  UoW --> Repos["Repositories (Prisma, tagged raw SQL for locking)"]
  Repos --> PG[("PostgreSQL")]
  Services -->|"after commit"| Publisher["PostCommitPublisher"]
  Publisher --> Queue["In-memory queue"]
  Queue --> Consumer["NotificationConsumer"]
  Consumer --> Provider["DevelopmentNotificationProvider<br/>(records and logs IDs only)"]
  Services -. "errors" .-> Errors["Error handler: stable codes,<br/>generic 500 for anything unexpected"]
```

- **Composition root** (`composition-root.ts`) is the only place that wires dependencies. It
  creates the queue first, so an unsupported queue provider stops startup before the database
  is opened.
- **Unit of work** (`infrastructure/database/unit-of-work.ts`) runs a callback inside one
  Prisma interactive transaction (READ COMMITTED by default, REPEATABLE READ for paged lists so
  count and page agree). It can set a per-transaction `lock_timeout` with `SET LOCAL` semantics.
- **Errors**: expected failures are `AppError`s with an HTTP status and a stable code from the
  contracts. Transient PostgreSQL concurrency errors (`55P03` lock timeout, `40001`
  serialization failure, `40P01` deadlock) become `409 CONFLICT` with `retryable: true`;
  unique violations become `409 CONFLICT`; everything else becomes a generic `500`.

## Booking lifecycle and status history

The state machine is defined once, in `packages/contracts/src/booking-transitions.ts`, and
used by both the API and the dashboard.

```mermaid
stateDiagram-v2
  [*] --> REQUESTED: POST /bookings
  REQUESTED --> ASSIGNED: POST /bookings/:id/assign
  REQUESTED --> CANCELLED
  ASSIGNED --> EN_ROUTE
  ASSIGNED --> CANCELLED
  EN_ROUTE --> AT_PICKUP
  EN_ROUTE --> CANCELLED
  AT_PICKUP --> TO_HOSPITAL
  AT_PICKUP --> CANCELLED
  TO_HOSPITAL --> COMPLETED
  COMPLETED --> [*]
  CANCELLED --> [*]
```

- `ASSIGNED` is reached only through the assignment endpoint. Every other move uses
  `PATCH /bookings/:id/status`, which accepts `EN_ROUTE`, `AT_PICKUP`, `TO_HOSPITAL`,
  `COMPLETED` and `CANCELLED`, and only when the move is allowed from the current status.
- `COMPLETED` and `CANCELLED` are terminal.
- **Status history.** Creating a booking writes the booking and an initial `NULL → REQUESTED`
  history entry in one transaction. Every later change appends one entry
  (`fromStatus → toStatus`, `changedAt`) in the same transaction as the change itself, so the
  history always matches the booking. Entries are returned oldest first.
- **Timestamps.** `assignedAt`, `completedAt` and `cancelledAt` are set by the change that
  reaches that state.

The database enforces these rules independently of the application:

| Constraint                                                                                   | Rule                                                                                                             |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `booking_ambulance_matches_status_check`                                                     | REQUESTED has no ambulance; ASSIGNED to COMPLETED require one; CANCELLED may have either.                        |
| `booking_assigned_at_matches_ambulance_check`                                                | `assigned_at` is set exactly when an ambulance is (or was) assigned.                                             |
| `booking_completed_at_matches_status_check`, `booking_cancelled_at_matches_status_check`     | Terminal timestamps are set exactly in their terminal status.                                                    |
| `booking_one_active_booking_per_ambulance_key`                                               | Partial unique index: an ambulance can hold at most one booking in ASSIGNED, EN_ROUTE, AT_PICKUP or TO_HOSPITAL. |
| `booking_status_history_change_check`                                                        | A history entry always records a real change.                                                                    |
| `booking_status_history_initial_entry_check`, `booking_status_history_one_initial_entry_key` | Exactly one initial entry, and it is `NULL → REQUESTED`.                                                         |
| Range and text checks                                                                        | Coordinates within valid ranges; patient name, phone and destination not blank; vehicle numbers normalised.      |

## Ambulance assignment and locking

`POST /bookings/:id/assign` either picks the nearest eligible ambulance automatically (empty
body or `{}`) or uses a dispatcher-chosen `ambulanceId`. The dashboard offers both: automatic
assignment, and a choice among the eligible ambulances listed in the booking details.

Each attempt runs in one transaction with a 2-second `lock_timeout`:

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant D as DispatchService
  participant PG as PostgreSQL
  C->>D: POST /bookings/:id/assign
  D->>PG: BEGIN, SET LOCAL lock_timeout = 2000ms
  D->>PG: SELECT booking ... FOR UPDATE
  Note over D,PG: 404 if missing, 409 BOOKING_NOT_ASSIGNABLE unless REQUESTED
  alt automatic
    D->>PG: SELECT nearest AVAILABLE ambulance<br/>ORDER BY Haversine distance, id<br/>LIMIT 1 FOR UPDATE SKIP LOCKED
  else dispatcher choice
    D->>PG: SELECT ambulance ... FOR UPDATE
    Note over D,PG: 404 if missing, 409 if not AVAILABLE,<br/>409 ALS_REQUIRED (see below)
  end
  D->>PG: UPDATE booking SET ASSIGNED ... WHERE status = 'REQUESTED'
  D->>PG: UPDATE ambulance SET BUSY ... WHERE status = 'AVAILABLE'
  D->>PG: INSERT status history (REQUESTED → ASSIGNED)
  D->>PG: COMMIT
  D-->>C: 200 booking detail
  D->>D: publish BOOKING_ASSIGNED (after commit)
```

How correctness is kept under concurrency:

1. **Lock order.** Every path that touches both locks the booking first and the ambulance
   second (assignment and status changes alike), so transactions cannot deadlock on each
   other in a cycle.
2. **One assignment per booking.** The booking row lock serialises requests for the same
   booking; the later request sees `ASSIGNED` and gets `409 BOOKING_NOT_ASSIGNABLE`.
3. **One booking per ambulance.** `FOR UPDATE SKIP LOCKED` lets simultaneous automatic
   requests take different ambulances instead of queuing for the same one. The conditional
   updates (`WHERE status = ...`) and the partial unique index are further safeguards.
4. **Nearest first.** Distance is great-circle (Haversine) distance computed in SQL from
   bound parameters; ties are broken by ambulance id.
5. **Bounded retries.** If a suitable ambulance exists but is locked by another transaction,
   or a lock wait times out, the attempt rolls back and is retried in a fresh transaction, up
   to 3 attempts in total with pauses of 25 ms and 75 ms between them, outside any
   transaction. If it still cannot proceed, the API returns `409 ASSIGNMENT_CONTENDED` with
   `Retry-After: 1`.
6. **Nothing available.** When no ambulance is AVAILABLE in committed state, the API returns
   `409 NO_AMBULANCE_AVAILABLE` and the booking is unchanged.

## Critical bookings: ALS preference and BLS fallback

```mermaid
flowchart TD
  Start["CRITICAL booking, automatic assignment"] --> A{"Lock nearest AVAILABLE ALS<br/>(SKIP LOCKED)"}
  A -->|"found"| UseALS["Assign that ALS"]
  A -->|"none lockable"| B{"Any ALS AVAILABLE<br/>in committed state?"}
  B -->|"yes: held by another request"| Retry["Contention: roll back and retry<br/>(never fall back to BLS)"]
  B -->|"no"| C{"Lock nearest AVAILABLE ambulance,<br/>ALS ranked first"}
  C -->|"ALS"| UseALS
  C -->|"BLS"| D{"ALS AVAILABLE in<br/>committed state now?"}
  D -->|"yes: became available meanwhile"| Retry
  D -->|"no"| UseBLS["Assign the BLS"]
  C -->|"none lockable"| E{"Any ambulance AVAILABLE?"}
  E -->|"yes"| Retry
  E -->|"no"| None["409 NO_AMBULANCE_AVAILABLE"]
  Retry --> Limit{"Attempts left?"}
  Limit -->|"yes"| A
  Limit -->|"no"| Contended["409 ASSIGNMENT_CONTENDED<br/>Retry-After: 1"]
```

- **Urgent and Normal** bookings take the nearest unlocked AVAILABLE ambulance of either type.
- **Critical** bookings take the nearest AVAILABLE ALS ambulance, even when a BLS ambulance is
  closer. They fall back to BLS only when no ALS ambulance is AVAILABLE at all. An ALS that is
  merely locked by another in-flight request means "retry", never "use BLS". The second check
  after choosing a BLS covers an ALS that was released and immediately locked by someone else
  in between.
- **Dispatcher choice.** A dispatcher may pick any AVAILABLE ambulance for Urgent and Normal
  bookings, and a farther ALS for a Critical one. Picking a BLS ambulance for a Critical
  booking returns `409 ALS_REQUIRED` while any ALS ambulance is AVAILABLE.

## Status changes and ambulance release

`PATCH /bookings/:id/status` runs in one transaction with a 2-second `lock_timeout`:

1. Lock the booking row (`FOR UPDATE`); `404` if missing.
2. Check the move against the state machine; otherwise `409 INVALID_STATUS_TRANSITION` with
   the current, requested and allowed statuses.
3. Update the booking conditionally on its current status (`409 CONFLICT` if it changed).
4. On `COMPLETED` or `CANCELLED`, mark the assigned ambulance AVAILABLE again.
5. Append the history entry, then commit.

## Events and notifications

```mermaid
sequenceDiagram
  participant S as Service
  participant PG as PostgreSQL
  participant P as PostCommitPublisher
  participant Q as In-memory queue
  participant N as NotificationConsumer
  S->>PG: transaction commits (change + history entry)
  S->>P: publishCommitted(event)
  P->>Q: publish (validated, de-duplicated by eventId)
  Note over P: a publish failure is logged by event id and type,<br/>and the committed change and HTTP response stand
  Q-->>N: deliver asynchronously (up to 4 at a time)
  N->>N: skip if this eventId was already handled
  N->>N: DevelopmentNotificationProvider logs<br/>event, booking, ambulance ids and priority only
```

- **Events.** `BOOKING_ASSIGNED` (after an assignment) and `BOOKING_COMPLETED` (after a
  completion of an assigned booking). Creation, intermediate status changes and cancellation
  do not publish events. Payloads contain identifiers, statuses, priority, timestamps and, for
  assignment, the ambulance type and vehicle number; never patient details.
- **Event ids** are the ids of the status-history rows written in the same transaction, so
  every committed change has exactly one stable id.
- **Queue** (`InMemoryQueueProvider`): asynchronous delivery, up to 4 handlers at once,
  duplicates ignored by event id, one handler per event type, no automatic retries and no
  dead-letter queue. A failed handler is recorded and logged without its payload; other events
  continue.
- **Notifications** go to `DevelopmentNotificationProvider`, which records them in memory and
  logs identifiers only. No SMS, email or other channel exists.
- **Shutdown.** On `SIGTERM` or `SIGINT` the server stops accepting connections, the queue
  stops accepting events and waits up to 5 seconds for running handlers, then Prisma
  disconnects. Events that did not finish are reported as `abandoned`, never as delivered.
- **Durability.** The queue is in memory. Queued events are lost if the process stops, and an
  event can be lost if the process stops after a commit but before publishing. A
  transactional outbox would close that gap; it is not implemented. `QUEUE_PROVIDER=sqs` is
  reserved and fails at startup.

## Health and readiness

`GET /health` runs `SELECT 1` against PostgreSQL with a 2-second limit and returns
`200 {"status":"ok"}` or `503 {"status":"unavailable"}`. It is registered before CORS and the
rate limiters, is not written to the request log, and sends `Cache-Control: no-store`. A
failing check logs only the error type and code. The Compose healthcheck for `api` calls it
every 10 seconds. See [API reference](api.md#get-health).

## Dashboard

- **Data.** One polling loop fetches the booking list (up to 100, the API's maximum page size),
  the fleet, and three KPI counts every 5 seconds. Each count is a `GET /bookings` request with
  `limit=1` that reads `meta.total`, so the KPIs are exact however many bookings exist. It pauses while the tab is hidden, refreshes immediately when
  the tab becomes visible, never overlaps requests, and keeps the last good data on screen
  with an error message when a refresh fails. The details panel polls its booking the same way.
  While the Fleet view is open and the board does not already hold every active booking, it
  also polls the active-booking list to show which booking each busy ambulance is on.
- **Views.** Dispatch (KPIs, booking board, new-booking form) and Fleet (summary, search,
  filters, vehicle list) are tabs in the navbar. Both stay mounted, so filters, form input and
  scroll positions survive switching.
- **Board order.** `sortBookingsForBoard` orders Critical, Urgent, Normal, then oldest first,
  then by id, the same order the API uses for its list.
- **Actions** come from the shared state machine: Assign for Requested bookings, the allowed
  next statuses otherwise, nothing for terminal bookings. Cancelling asks for confirmation.
- **Errors.** A single typed API client validates every response against the shared
  contracts. On `409` the dashboard explains the conflict and reloads the booking, board and
  fleet.
- **Privacy.** Patient details are never written to the console, `localStorage` or
  `sessionStorage`. The only value stored in the browser is the light/dark theme preference.
