# Local development and operations

How to run, test and clean up RapidDispatch on one machine. Every command runs from the
repository root unless stated otherwise.

- [Two separate Docker projects](#two-separate-docker-projects)
- [Ports](#ports)
- [Start the stack](#start-the-stack)
- [Run the API on the host instead](#run-the-api-on-the-host-instead)
- [Migrations and seed data](#migrations-and-seed-data)
- [Tests](#tests)
- [Docker smoke test](#docker-smoke-test)
- [Stopping and cleaning up safely](#stopping-and-cleaning-up-safely)
- [Troubleshooting](#troubleshooting)

## Two separate Docker projects

The repository uses two separate Compose projects. Each has its own containers, network and
database volume, and their default host ports are different. The smoke-test script checks its
alternate ports before starting anything and exits if either is already in use.

|                 | Development stack                                                                                       | Smoke-test stack                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Started by      | `docker compose up --build`                                                                             | `bash docker/smoke-test.sh`                                                                                                                                                               |
| Compose project | `rapid-dispatch`                                                                                        | `rapid-dispatch-m7-smoke`                                                                                                                                                                 |
| Host ports      | PostgreSQL `127.0.0.1:5432`, API `127.0.0.1:3000` (changeable with `POSTGRES_PORT` and `API_HOST_PORT`) | PostgreSQL `127.0.0.1:15432`, API `127.0.0.1:13000` (fixed)                                                                                                                               |
| Database volume | `rapid-dispatch_db-data`                                                                                | `rapid-dispatch-m7-smoke_db-data`                                                                                                                                                         |
| Images          | `rapid-dispatch-migrate`, `rapid-dispatch-api`                                                          | `rapid-dispatch-m7-smoke-migrate`, `rapid-dispatch-m7-smoke-api`                                                                                                                          |
| Credentials     | From `.env` if present, otherwise the local defaults in `docker-compose.yml`                            | Fixed synthetic values inside the script; `.env` is not read, and exported `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT` and `API_HOST_PORT` values are overridden |

The development volume holds your local bookings. Commands in this guide never remove it.

## Ports

| Port (host, `127.0.0.1` only) | Service                                         |
| ----------------------------- | ----------------------------------------------- |
| `5173`                        | Vite dev server (dashboard)                     |
| `4173`                        | Vite preview of a production build              |
| `3000`                        | API (Compose `api`, or the API run on the host) |
| `5432`                        | PostgreSQL (Compose `db`)                       |
| `13000`, `15432`              | Smoke-test API and PostgreSQL                   |

Vite uses `strictPort`, so it stops with an error instead of picking another port when `5173`
or `4173` is taken.

## Start the stack

Requirements: Node.js 22.13 or later in the 22.x line, npm 10 or later, and Docker Engine with
the Compose plugin.

```bash
npm ci                                 # install exactly the locked dependencies
docker compose up --build              # db → migrate → api, in the foreground
npm run dev -w @rapid-dispatch/web     # second terminal: dashboard at http://127.0.0.1:5173
```

What `docker compose up --build` does:

1. Builds the `migrate` and `api` images from `docker/api/Dockerfile`.
2. Starts `db` and waits until `pg_isready` succeeds. On the volume's first initialisation
   only, the init script creates the `rapid_dispatch_test` database next to the development
   database.
3. Runs `migrate`: `prisma migrate deploy`, then the seed. It exits when done. If it fails,
   `api` is not started; read its output with `docker compose logs migrate`.
4. Starts `api` and checks `GET /health` every 10 seconds.

To run in the background, use `docker compose up --build -d`, then `docker compose ps` and
`docker compose logs -f api`.

`npm run db:up` starts only the `db` service in the background, which is enough for the
integration tests and for [running the API on the host](#run-the-api-on-the-host-instead).

**Pointing the dashboard elsewhere.** Vite proxies `/api` to `http://127.0.0.1:3000` unless
`API_PROXY_TARGET` is set in the shell that starts it. Only loopback `http://` URLs with a
port are accepted, for example:

```bash
API_PROXY_TARGET=http://127.0.0.1:13000 npm run dev -w @rapid-dispatch/web
```

**Production build preview.** `npm run build -w @rapid-dispatch/web` then
`npm run preview -w @rapid-dispatch/web` serves the built dashboard at
<http://127.0.0.1:4173> with the strict Content-Security-Policy, using the same `/api` proxy.

## Run the API on the host instead

Useful while changing API code (it reloads on save). Stop the Compose `api` service first so
port `3000` is free (`docker compose stop api`), or start only the database with
`npm run db:up`.

```bash
cp .env.example .env                         # if you do not have one yet
npm run db:generate -w @rapid-dispatch/api   # generate the Prisma client
npm run db:migrate:deploy -w @rapid-dispatch/api
npm run db:seed -w @rapid-dispatch/api
npm run dev -w @rapid-dispatch/api           # http://127.0.0.1:3000
```

The API, the Prisma CLI and the integration tests read the repository-level `.env` if it
exists. On the host, `API_HOST` must be a loopback address (`127.0.0.1`, `localhost` or
`::1`); the API refuses to start otherwise. `API_CONTAINER_MODE` must stay unset outside a
container.

To run the compiled API instead: `npm run build -w @rapid-dispatch/api`, then
`npm run start -w @rapid-dispatch/api`.

## Migrations and seed data

| Command                                            | Effect                                                                                                                                                                                                          |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run db:migrate:deploy -w @rapid-dispatch/api` | Applies committed migrations that are not yet applied. Never resets data.                                                                                                                                       |
| `npm run db:migrate:status -w @rapid-dispatch/api` | Shows which migrations are applied.                                                                                                                                                                             |
| `npm run db:seed -w @rapid-dispatch/api`           | Upserts the 12 synthetic ambulances by vehicle number (`TS09ZZ0001` to `TS09ZZ0012`). Updates call sign, type and position; never changes availability, so it is safe to rerun while bookings exist.            |
| `npm run db:validate -w @rapid-dispatch/api`       | Validates the Prisma schema; needs no database.                                                                                                                                                                 |
| `npm run db:migrate:dev -w @rapid-dispatch/api`    | Prisma's development workflow for creating a new migration. Prisma may offer to reset the database if it detects drift; only use it when authoring a migration, and decline any reset of data you want to keep. |

The committed migrations are in `apps/api/prisma/migrations/`. Applied migrations are never
edited; changes go into a new migration.

In Compose, the `migrate` service runs the deploy and seed steps on every
`docker compose up`. Seeding never creates bookings; the database starts with ambulances only.

## Tests

| Command                                                   | What it runs                                                                                                                                                                                       | Needs                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `npm run check`                                           | TypeScript (all workspaces), ESLint, Prettier check (including Markdown)                                                                                                                           | Nothing running                    |
| `npm test`                                                | Unit and component tests for contracts, API and dashboard                                                                                                                                          | Nothing running                    |
| `npm test -w @rapid-dispatch/contracts` (or `api`, `web`) | One workspace's unit tests                                                                                                                                                                         | Nothing running                    |
| `npm run test:integration`                                | API integration tests against PostgreSQL                                                                                                                                                           | PostgreSQL and `TEST_DATABASE_URL` |
| `bash docker/smoke-test-env-check.sh`                     | Checks that exported `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT` and `API_HOST_PORT` values do not reach the smoke test's Compose commands, using a fake `docker` command | Bash only; no Docker               |
| `bash docker/smoke-test.sh`                               | End-to-end Docker check of PostgreSQL, the migration job and the API                                                                                                                               | Docker                             |

**Integration tests.**

```bash
npm run db:up                  # PostgreSQL in Docker (creates rapid_dispatch_test on first init)
cp .env.example .env           # provides TEST_DATABASE_URL, if you do not have .env yet
npm run test:integration
```

- `TEST_DATABASE_URL` must name the database `rapid_dispatch_test` on `localhost`,
  `127.0.0.1` or `::1`. Any other database or host is refused before anything runs, so the
  tests cannot touch the development database.
- Before the first test, the committed migrations are applied to the test database.
- The tests empty the test database's tables as they run. They run one file at a time, and
  each file holds a PostgreSQL advisory lock, so two test runs never overlap.
- If the `db` volume was created before the init script existed, or `rapid_dispatch_test` is
  missing, create it once with
  `docker compose exec db createdb -U rapid_dispatch rapid_dispatch_test` (use your
  `POSTGRES_USER` if you changed it).

## Docker smoke test

```bash
bash docker/smoke-test.sh                  # run the checks, then remove its containers and network
KEEP_RUNNING=1 bash docker/smoke-test.sh   # run the checks and leave the stack running
```

It needs Docker Engine with the Compose plugin (v2.20 or later), bash 3.2 or later (the
macOS bash works), `curl`, `grep` and `sed`. Before starting anything it stops if port
`15432` or `13000` is already in use.

**Checks**, printed as `PASS` or `FAIL` with a summary at the end:

| Check | What it verifies                                                                                                        |
| ----- | ----------------------------------------------------------------------------------------------------------------------- |
| 1     | Compose configuration is valid.                                                                                         |
| 2     | The API image builds.                                                                                                   |
| 2     | The migration image builds.                                                                                             |
| 3     | PostgreSQL becomes healthy.                                                                                             |
| 4     | The migration job completes successfully.                                                                               |
| 5     | The API becomes healthy.                                                                                                |
| 6     | The seeded fleet (12 vehicles) is served through the published API port.                                                |
| 7     | API security headers are present, and CORS allows the Vite dev origin and no other.                                     |
| 8     | Host ports are published on `127.0.0.1` only.                                                                           |
| 9     | The `api` and `migrate` containers run as non-root users.                                                               |
| 10    | A synthetic booking is created through the published API (status `REQUESTED`).                                          |
| 11    | The booking is assigned an ALS ambulance and taken through its lifecycle to completion.                                 |
| 12    | The queue delivered `BOOKING_ASSIGNED` and `BOOKING_COMPLETED` notifications, and the API logs contain no patient data. |
| 12a   | `/health` returns `503 {"status":"unavailable"}` while PostgreSQL is stopped.                                           |
| 12b   | `/health` returns `200` again once PostgreSQL is back.                                                                  |
| 13    | `SIGTERM` shuts the API down cleanly (exit code 0, queue drained, nothing abandoned or failed).                         |
| 14    | Only with `KEEP_RUNNING=1`: the API is started again and is healthy, and both services are running.                     |

Each row is reported as its own `PASS` or `FAIL`, so the two image builds and the two health
subchecks count separately: a normal run reports 16 passes, and a `KEEP_RUNNING=1` run reports 17. The script exits 0 when every check passes and 1 if any check fails.

**Isolation.** It uses its own project name and ports and never reads `.env`. It sets
`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT` and `API_HOST_PORT` on each of its own Compose commands, so
values exported in your shell for those variables are overridden there (your shell itself is
not changed). It never prints credentials, connection strings or the resolved Compose configuration.

**What it leaves behind.**

| Run                                        | Removed at the end                                                            | Left in place                                                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `bash docker/smoke-test.sh`                | The project's containers and network (`docker compose down --remove-orphans`) | Volume `rapid-dispatch-m7-smoke_db-data`, images `rapid-dispatch-m7-smoke-migrate` and `rapid-dispatch-m7-smoke-api` |
| `KEEP_RUNNING=1 bash docker/smoke-test.sh` | Nothing                                                                       | Running containers (`db`, `api`), the exited `migrate` container, the project network, the volume and the images     |

The script lists the volume and images it left at the end of every run. Keeping the volume is
deliberate: later runs reuse it, which is why the smoke-test credentials are fixed.

**Using the kept stack.** With `KEEP_RUNNING=1`, the API stays at <http://127.0.0.1:13000>,
and the dashboard can use it:

```bash
API_PROXY_TARGET=http://127.0.0.1:13000 npm run dev -w @rapid-dispatch/web
```

## Stopping and cleaning up safely

Run these commands from the repository root. The development commands do not pass a project
name: Compose selects the repository's default project, `rapid-dispatch`, from the `name:` in
`docker-compose.yml`, unless `COMPOSE_PROJECT_NAME` is set in your shell or `.env`. The smoke-test cleanup commands name their project explicitly with
`-p rapid-dispatch-m7-smoke`. None of the documented commands uses a global prune operation.
Before running any cleanup command, check which project it will act on, for example with
`docker compose ls` and `docker compose ps -a` (or `docker compose -p rapid-dispatch-m7-smoke ps -a`
for the smoke-test project).

**Development stack** (project `rapid-dispatch`):

| Goal                                          | Command                                                   |
| --------------------------------------------- | --------------------------------------------------------- |
| Stop, keep everything                         | `docker compose stop`                                     |
| Start again                                   | `docker compose up -d` (add `--build` after code changes) |
| Remove containers and network, keep your data | `docker compose down`                                     |

`docker compose down` keeps the `rapid-dispatch_db-data` volume, so bookings survive. Do not
add `-v` unless you intend to delete your local development database.

**Smoke-test stack** (project `rapid-dispatch-m7-smoke`):

| Goal                                                 | Command                                                                       |
| ---------------------------------------------------- | ----------------------------------------------------------------------------- |
| Remove containers and network after `KEEP_RUNNING=1` | `docker compose -p rapid-dispatch-m7-smoke down --remove-orphans`             |
| Also remove the smoke-test database (optional)       | `docker volume rm rapid-dispatch-m7-smoke_db-data`                            |
| Also remove the smoke-test images (optional)         | `docker image rm rapid-dispatch-m7-smoke-migrate rapid-dispatch-m7-smoke-api` |

Remove the volume only after the project's containers are gone. Removing it costs nothing but
a slower next run, since it contains only synthetic smoke-test data.

To see exactly what belongs to a project before removing anything:

```bash
docker compose -p rapid-dispatch-m7-smoke ps -a
docker volume ls --filter label=com.docker.compose.project=rapid-dispatch-m7-smoke
docker image ls --filter reference='rapid-dispatch-m7-smoke-*'
```

Do not use `docker system prune`, `docker volume prune`, `docker image prune` or similar global
commands for this project: they act on every project on the machine.

## Troubleshooting

| Symptom                                                        | Likely cause and fix                                                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `Bind for 127.0.0.1:5432 failed: port is already allocated`    | Another PostgreSQL is using the port. Set `POSTGRES_PORT` (and the port in `DATABASE_URL` and `TEST_DATABASE_URL`) in `.env`.   |
| `api` never starts                                             | `migrate` failed; check `docker compose logs migrate`.                                                                          |
| Migration job cannot log in after changing `POSTGRES_PASSWORD` | PostgreSQL reads the password only when the volume is first created. Use the original password, or change it inside PostgreSQL. |
| Dashboard shows a network error                                | The API is not running on the proxy target. Check `curl http://127.0.0.1:3000/health`.                                          |
| Vite: `Port 5173 is already in use`                            | Another Vite server is running; stop it (`strictPort` prevents silently using another port).                                    |
| `/health` returns `503`                                        | The API cannot reach PostgreSQL within 2 seconds. Check `docker compose ps db`.                                                 |
| API exits at startup naming `API_HOST`                         | `API_HOST` is not a loopback address on the host.                                                                               |
| API exits at startup naming `QUEUE_PROVIDER`                   | Only `in-memory` is implemented.                                                                                                |
| Integration tests refuse to start                              | `TEST_DATABASE_URL` is missing, or does not name `rapid_dispatch_test` on a loopback host.                                      |
| `409 ASSIGNMENT_CONTENDED` or `NO_AMBULANCE_AVAILABLE`         | Expected under contention or when the whole fleet is busy. Complete or cancel a booking to free an ambulance, then retry.       |
