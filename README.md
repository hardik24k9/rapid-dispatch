# RapidDispatch

RapidDispatch is an ambulance booking and dispatch system for a single city (Hyderabad), built
as a portfolio demonstration. A dispatcher records an emergency booking, assigns the nearest
suitable ambulance, and moves the booking through its lifecycle until the patient reaches
hospital. All data is synthetic.

> **Scope.** This is a local, single-machine demonstration. It has no authentication, no
> real ambulance, hospital, GPS or notification integrations, and it has not been deployed
> publicly. It is not a production-ready emergency dispatch service. See
> [Security and limitations](docs/security.md).

## The problem

In an emergency, two things matter most for dispatch: sending the right kind of ambulance,
and never sending the same ambulance to two patients. RapidDispatch focuses on those two
guarantees:

- **The right vehicle.** Critical bookings get an Advanced Life Support (ALS) ambulance
  whenever one is available. They fall back to Basic Life Support (BLS) only when no ALS
  ambulance is available, and never just because an ALS ambulance was momentarily busy with
  another request.
- **Exactly one booking per ambulance.** Assignment is protected by PostgreSQL row locks,
  conditional updates and a partial unique index, and is tested with simultaneous requests
  against a real database.

## Dispatcher workflows

| Workflow            | What happens                                                                                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create a booking    | Patient name and phone, pickup coordinates, destination hospital and priority (Critical, Urgent, Normal). New bookings start as Requested and are never dispatched automatically.                                                   |
| Watch the board     | Active bookings, most urgent first: Critical, then Urgent, then Normal, oldest first within each. Completed and Cancelled views are one click away. The board refreshes every 5 seconds while the tab is visible.                   |
| Assign an ambulance | One click assigns the nearest eligible available ambulance, or the dispatcher picks one from the eligible vehicles listed in the booking details.                                                                                   |
| Progress a booking  | Assigned → En route → At pickup → To hospital → Completed, with cancellation allowed until the patient is on the way to hospital. Only the moves allowed from the current status are offered.                                       |
| Review history      | The details panel shows every status change with its timestamp, and the assigned ambulance.                                                                                                                                         |
| Watch the fleet     | A separate Fleet view lists every ambulance with its type (ALS/BLS), call sign, coordinates and availability, with search and filters; busy vehicles link to their booking. Completing or cancelling a booking frees its ambulance. |

When two dispatchers act on the same booking or ambulance at once, the loser receives a clear
conflict message and the dashboard reloads the latest state.

## Screenshots

Screenshots are not yet included in the repository.

| View                                                  | Status                                |
| ----------------------------------------------------- | ------------------------------------- |
| Dispatcher dashboard (board, new booking form, fleet) | _Placeholder: screenshot to be added_ |
| Booking details with status history                   | _Placeholder: screenshot to be added_ |
| Mobile layout                                         | _Placeholder: screenshot to be added_ |

## Architecture at a glance

```mermaid
flowchart LR
  Browser["Browser"] -->|"http://127.0.0.1:5173"| Vite["Vite dev server<br/>(host)"]
  Vite -->|"/api proxy, prefix stripped<br/>http://127.0.0.1:3000"| API

  subgraph Compose["Docker Compose: project rapid-dispatch"]
    API["api<br/>Express + TypeScript"]
    Migrate["migrate<br/>prisma migrate deploy + seed<br/>(one-shot)"]
    DB[("db<br/>PostgreSQL 17")]
    API --> DB
    Migrate --> DB
  end
```

- **Dashboard** (`apps/web`): React 19 and Vite, run on the host. Vite serves the app and
  proxies `/api` to the API's loopback port, so the browser only ever talks to one origin.
- **API** (`apps/api`): Express 5 and TypeScript. Validates every request with shared Zod
  schemas, runs each change in a PostgreSQL transaction through Prisma, and publishes
  domain events after commit to an in-memory queue that drives (development-only)
  notifications.
- **Contracts** (`packages/contracts`): Zod schemas, enums and the booking state machine,
  shared by the API and the dashboard so both enforce the same rules.
- **Database**: PostgreSQL 17 with constraints that back up the application rules, such as
  one active booking per ambulance.

More detail: [Architecture](docs/architecture.md).

## Technology

| Area                 | Choices                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| Language and runtime | TypeScript (strict), Node.js 22                                                                         |
| API                  | Express 5, Zod 4, Prisma 7 with the `pg` driver adapter, pino logging, helmet, cors, express-rate-limit |
| Database             | PostgreSQL 17                                                                                           |
| Dashboard            | React 19, Vite 8, Tailwind CSS 4                                                                        |
| Testing              | Vitest, Supertest, React Testing Library, jsdom                                                         |
| Tooling              | npm workspaces, ESLint (typescript-eslint strict, type-checked), Prettier                               |
| Containers           | Docker Compose: PostgreSQL, a migration job and the API                                                 |

## Prerequisites

- Node.js 22.13 or later in the 22.x line (see `.nvmrc` and `engines` in `package.json`) and
  npm 10 or later.
- Docker Engine with the Compose plugin.
- Free local ports `5432` (PostgreSQL), `3000` (API) and `5173` (dashboard).

## Quick start

```bash
# 1. Install dependencies exactly as locked.
npm ci

# 2. Optional: create a local .env from the example (only needed to override defaults,
#    to run the API outside Docker, or to run the integration tests).
cp .env.example .env

# 3. Start PostgreSQL, apply migrations, seed the demo fleet and start the API.
docker compose up --build

# 4. In a second terminal, start the dashboard.
npm run dev -w @rapid-dispatch/web
```

Open <http://127.0.0.1:5173>. The API is also reachable directly at
<http://127.0.0.1:3000> (for example `curl http://127.0.0.1:3000/health`).

Compose starts three services in order: `db` (until healthy), `migrate` (runs
`prisma migrate deploy` and the idempotent seed, then exits), and `api` (once `migrate` has
succeeded). Every port is published on `127.0.0.1` only. The [Operations guide](docs/operations.md)
covers the alternative of running the API on the host, stopping services, and where data is
kept.

## Configuration

Configuration comes from environment variables. `.env.example` lists them with local,
synthetic defaults; copy it to `.env` to change anything. `.env` is ignored by Git and by the
Docker build context. Never commit real credentials.

| Variable                                                         | Used by                     | Purpose                                                                                                                                                                  |
| ---------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`              | Docker Compose              | Database credentials for the `db` container; Compose also builds the containerised API's connection string from them.                                                    |
| `POSTGRES_PORT`, `API_HOST_PORT`                                 | Docker Compose              | Host ports (default `5432` and `3000`), always bound to `127.0.0.1`.                                                                                                     |
| `DATABASE_URL`                                                   | API on the host, Prisma CLI | PostgreSQL connection string.                                                                                                                                            |
| `TEST_DATABASE_URL`                                              | Integration tests           | Must point at the `rapid_dispatch_test` database on a loopback host.                                                                                                     |
| `API_HOST`, `API_PORT`                                           | API on the host             | Bind address (loopback addresses only) and port.                                                                                                                         |
| `CORS_ORIGIN`                                                    | API                         | Comma-separated browser origins allowed to call the API directly.                                                                                                        |
| `LOG_LEVEL`, `NODE_ENV`                                          | API                         | Logging level and environment.                                                                                                                                           |
| `QUEUE_PROVIDER`                                                 | API                         | `in-memory` (the only implementation).                                                                                                                                   |
| `API_PROXY_TARGET`                                               | Vite                        | Where the dashboard's `/api` proxy sends requests. Read from the shell that starts Vite, not from `.env`. Loopback `http://` URLs only; default `http://127.0.0.1:3000`. |
| `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `RATE_LIMIT_WRITE_MAX` | API                         | Optional rate-limit tuning (defaults: 60-second window, 300 requests, 60 writes).                                                                                        |

The API validates its configuration at startup and refuses to start on an invalid value,
naming the variable but never printing its value.

## Database, migrations and seed data

- The schema lives in `apps/api/prisma/schema.prisma`. Constraints that Prisma cannot express
  (check constraints and partial unique indexes) are reviewed SQL in
  `apps/api/prisma/migrations/`.
- `docker compose up` applies migrations through the `migrate` service. On the host, use
  `npm run db:migrate:deploy -w @rapid-dispatch/api`.
- The seed adds a synthetic fleet of 12 Hyderabad ambulances (5 ALS, 7 BLS). It is
  idempotent: rerunning it updates those vehicles' details by vehicle number and never resets
  their availability. Vehicle numbers and call signs are invented.
- When the Compose database volume is first created, an init script also creates the
  `rapid_dispatch_test` database used by the integration tests.

## Testing

```bash
npm run check                 # typecheck, lint and formatting
npm test                      # unit and component tests (contracts, API, dashboard)
npm run test:integration      # API against a real PostgreSQL test database
bash docker/smoke-test-env-check.sh   # smoke-test isolation check (no Docker needed)
bash docker/smoke-test.sh     # isolated Docker smoke test of PostgreSQL + API
```

| Suite           | Covers                                                                                                                                                                                                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts       | Request and response schemas, the booking state machine, event schemas.                                                                                                                                                                                                                                                                     |
| API unit        | HTTP behaviour and error envelopes, security headers, CORS, body limit, rate limits, configuration and logging safety, the health check, container mode, the queue and notifications, dispatch retry logic.                                                                                                                                 |
| API integration | Every endpoint against PostgreSQL; database constraints; seeding; nearest-ambulance selection checked against an independent Haversine calculation; ALS rules; simultaneous assignment, completion and cancellation; post-commit events; health with the database up and down.                                                              |
| Dashboard       | Board ordering, the booking form, actions per status, status history, the Fleet view (search and filters), Dispatch/Fleet navigation, the colour theme, conflict and network errors, polling (interval, pause when hidden, no overlap, cleanup), focus handling in the details dialog, security headers and the `/api` proxy configuration. |

Integration tests need PostgreSQL running (for example `npm run db:up`) and
`TEST_DATABASE_URL` set; they refuse any database other than `rapid_dispatch_test` on a
loopback host. Details: [Operations guide](docs/operations.md#tests).

## Security

The API publishes on loopback only, validates and size-limits every request, rate-limits
clients, sends strict security headers, allows CORS only for listed origins, keeps patient
details out of logs, and returns generic messages for unexpected errors. The API and migration
containers run as non-root users with dropped capabilities; the API container's filesystem is
read-only. The dashboard's production preview sends a strict
Content-Security-Policy. See [Security and limitations](docs/security.md).

## Known limitations

- The event queue is in memory: events are lost if the API stops, and an event can be lost if
  the process stops between a commit and its publication.
- No authentication or authorisation. The API must stay on loopback.
- Notifications are recorded in the API log only; nothing is sent to anyone.
- Ambulance positions are static seed data; distance is straight-line (Haversine), not road
  distance or travel time.
- The board shows at most the 100 most urgent bookings of the selected view.
- Not deployed anywhere; local use only.

## Future improvements

- A transactional outbox and a durable queue for at-least-once event delivery.
- Authentication and role-based access for dispatchers and administrators.
- Real notification channels and hospital handover integrations.
- Live vehicle locations and road-network travel times.
- Push updates (for example Server-Sent Events) instead of polling.
- TLS, separate database roles for migrations and the API, and digest-pinned images for any
  shared deployment.

## Documentation

- [Architecture](docs/architecture.md): components, booking lifecycle, assignment and locking,
  events and notifications, health checks.
- [API reference](docs/api.md): every endpoint, with real request and response examples.
- [Operations guide](docs/operations.md): startup, ports, migrations, tests, the Docker smoke
  test and safe cleanup.
- [Security and limitations](docs/security.md).
- [Reviewer guide](docs/reviewer-guide.md): a guided tour and the engineering decisions.
