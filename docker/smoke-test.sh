#!/usr/bin/env bash
#
# Isolated Docker smoke test for the RapidDispatch backend: PostgreSQL, the migration job and
# the Express API. The dashboard is not part of the Docker stack; it runs on the host with Vite
# (see "Frontend" below).
#
# Usage (from the repository root):
#   bash docker/smoke-test.sh            # run, then remove this project's containers and network
#   KEEP_RUNNING=1 bash docker/smoke-test.sh   # leave PostgreSQL and the API running afterwards
#
# Isolation guarantees:
#   - Uses its own Compose project, "rapid-dispatch-m7-smoke", so its containers, network,
#     images and database volume never collide with the normal "rapid-dispatch" project.
#   - Publishes only on 127.0.0.1, on alternate ports: PostgreSQL 15432 and API 13000.
#     It stops before starting anything if either port is already in use.
#   - Does not read the repository's .env, and ignores any POSTGRES_* or API_HOST_PORT variables
#     exported in the calling shell: every docker compose command gets the script's own values.
#   - Passes those values in a temporary env file (deleted on exit) as well, with
#     fixed synthetic credentials that exist only for this loopback-only project. They are fixed
#     on purpose: the project keeps its database volume between runs, and PostgreSQL only reads
#     POSTGRES_PASSWORD when that volume is first initialised, so a new password on each run
#     would lock the migration job and the API out on the second run.
#   - Never prints environment variables, connection strings or the resolved Compose config.
#   - Cleanup runs "docker compose down --remove-orphans" for this project only. It never uses
#     "-v", "--rmi" or any prune command: the smoke-test volume and images are left in place and
#     listed at the end, and no other project's resources are touched.
#
# Frontend (optional, manual): while the stack is kept running (KEEP_RUNNING=1), the dashboard
# can be pointed at it from the host with
#   API_PROXY_TARGET=http://127.0.0.1:13000 npm run dev -w @rapid-dispatch/web
# and opened at http://127.0.0.1:5173. Vite proxies /api to the API's loopback port; it never
# uses Docker service names.
#
# Requirements: Docker Engine with the Compose plugin (v2.20 or later), bash 3.2+, curl, grep,
# sed. Works with the bash that ships with macOS.

# No pipefail: checks below pipe through grep, which exits 1 on "no match"; each check decides
# for itself whether that is a failure, instead of aborting the whole run.
set -eu

PROJECT=rapid-dispatch-m7-smoke
DB_PORT=15432
API_PORT=13000
API="http://127.0.0.1:${API_PORT}"
ALLOWED_ORIGIN=http://127.0.0.1:5173
# Synthetic, smoke-test-only credentials (see "Isolation guarantees" above). Not a secret: the
# database is published on 127.0.0.1 only and holds demo data only.
SMOKE_DB_USER=rapid_dispatch
SMOKE_DB_PASSWORD=smoke-test-only-not-a-secret
SMOKE_DB_NAME=rapid_dispatch

PASSED=0
FAILED=0
RESULTS=()
WORK_DIR=""
STACK_STARTED=0

pass() { PASSED=$((PASSED + 1)); RESULTS+=("PASS  $1"); printf 'PASS  %s\n' "$1"; }
fail() { FAILED=$((FAILED + 1)); RESULTS+=("FAIL  $1"); printf 'FAIL  %s\n' "$1"; }
info() { printf '      %s\n' "$1"; }
die() { printf 'ERROR %s\n' "$1" >&2; exit 2; }

# Compose gives variables inherited from the shell precedence over --env-file, so an exported
# POSTGRES_PORT or POSTGRES_PASSWORD on the caller's machine could otherwise replace the
# smoke-test values (and bind a port the preflight never checked). The values are therefore
# also set on each docker compose command itself. This affects only that command; the caller's
# shell environment is not changed.
compose() {
  POSTGRES_USER="$SMOKE_DB_USER" \
    POSTGRES_PASSWORD="$SMOKE_DB_PASSWORD" \
    POSTGRES_DB="$SMOKE_DB_NAME" \
    POSTGRES_PORT="$DB_PORT" \
    API_HOST_PORT="$API_PORT" \
    docker compose --project-name "$PROJECT" --env-file "$WORK_DIR/smoke.env" \
    --file docker-compose.yml "$@"
}

container_id() { compose ps --all --quiet "$1" 2>/dev/null | head -n 1; }

inspect() { docker inspect --format "$2" "$(container_id "$1")" 2>/dev/null || true; }

cleanup() {
  local status=$?
  if [ "$STACK_STARTED" = 1 ]; then
    if [ "${KEEP_RUNNING:-0}" = 1 ]; then
      printf '\nKEEP_RUNNING=1: containers were not removed (project %s). Current state:\n' "$PROJECT"
      for service in db api; do
        state=$(inspect "$service" '{{.State.Status}}{{if .State.Health}} ({{.State.Health.Status}}){{end}}')
        printf '  %-4s %s\n' "$service" "${state:-not created}"
      done
      printf 'Remove its containers and network later with:\n'
      printf '  docker compose -p %s down --remove-orphans\n' "$PROJECT"
    else
      printf '\nRemoving this project'"'"'s containers and network (volume and images are kept)...\n'
      compose down --remove-orphans --timeout 20 >/dev/null 2>&1 || true
    fi
    printf '\nResources intentionally left behind:\n'
    docker volume ls --filter "label=com.docker.compose.project=${PROJECT}" --format '  volume  {{.Name}}' || true
    docker image ls --filter "reference=${PROJECT}-*" --format '  image   {{.Repository}}:{{.Tag}}  {{.Size}}' || true
  fi
  if [ -n "$WORK_DIR" ]; then
    rm -rf "$WORK_DIR"
  fi
  if [ "${#RESULTS[@]}" -gt 0 ]; then
    printf '\nResults:\n'
    printf '  %s\n' "${RESULTS[@]}"
  fi
  printf '\nSummary: %d passed, %d failed\n' "$PASSED" "$FAILED"
  if [ "$status" -ne 0 ] && [ "$FAILED" -eq 0 ]; then
    exit "$status"
  fi
  [ "$FAILED" -eq 0 ] || exit 1
}
trap cleanup EXIT

wait_for() {
  # wait_for <description> <timeout seconds> <command...>
  local description=$1 timeout=$2 started
  shift 2
  started=$(date +%s)
  until "$@"; do
    if [ $(($(date +%s) - started)) -ge "$timeout" ]; then
      info "timed out after ${timeout}s waiting for ${description}"
      return 1
    fi
    sleep 2
  done
}

health_is() { [ "$(inspect "$1" '{{if .State.Health}}{{.State.Health.Status}}{{end}}')" = "$2" ]; }
has_exited() { [ "$(inspect "$1" '{{.State.Status}}')" = exited ]; }
api_health_code_is() { [ "$(curl -s -o /dev/null -w '%{http_code}' "$API/health")" = "$1" ]; }

show_logs() {
  info "last log lines of $1:"
  compose logs --no-color --tail 25 "$1" 2>/dev/null | sed 's/^/        /' || true
}

json_field() {
  # json_field <name> : first "name":"value" in stdin (enough for these flat checks)
  grep -o "\"$1\":\"[^\"]*\"" | head -n 1 | sed "s/^\"$1\":\"//; s/\"$//"
}

port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# -------------------------------------------------------------------------------------------
# Pre-flight
# -------------------------------------------------------------------------------------------
[ -f docker-compose.yml ] && [ -f docker/api/Dockerfile ] || die "run this from the repository root"
command -v docker >/dev/null || die "docker is not installed"
docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is not available"
command -v curl >/dev/null || die "curl is not installed"
for port in "$DB_PORT" "$API_PORT"; do
  if port_in_use "$port"; then
    die "127.0.0.1:${port} is already in use; nothing was started"
  fi
done

WORK_DIR=$(mktemp -d)
umask 077
cat >"$WORK_DIR/smoke.env" <<EOF
POSTGRES_USER=${SMOKE_DB_USER}
POSTGRES_PASSWORD=${SMOKE_DB_PASSWORD}
POSTGRES_DB=${SMOKE_DB_NAME}
POSTGRES_PORT=${DB_PORT}
API_HOST_PORT=${API_PORT}
EOF

printf 'RapidDispatch backend Docker smoke test (project %s; ports %s and %s on 127.0.0.1)\n\n' \
  "$PROJECT" "$DB_PORT" "$API_PORT"

# 1. Compose configuration -------------------------------------------------------------------
if compose config --quiet; then pass "1. docker compose config --quiet"; else fail "1. docker compose config --quiet"; exit 1; fi

# 2. Image builds ----------------------------------------------------------------------------
for service in api migrate; do
  if compose build "$service" >"$WORK_DIR/build-$service.log" 2>&1; then
    pass "2. image builds: $service"
  else
    fail "2. image builds: $service"
    tail -n 30 "$WORK_DIR/build-$service.log" | sed 's/^/        /'
    exit 1
  fi
done

STACK_STARTED=1

# 3. PostgreSQL healthy ----------------------------------------------------------------------
compose up --detach db >/dev/null 2>&1
if wait_for "db to become healthy" 90 health_is db healthy; then
  pass "3. PostgreSQL is healthy"
else
  fail "3. PostgreSQL is healthy"; show_logs db; exit 1
fi

# 4-5. Migration and API -------------------------------------------------------------------
compose up --detach >/dev/null 2>&1 || true

if wait_for "migrate to finish" 180 has_exited migrate && [ "$(inspect migrate '{{.State.ExitCode}}')" = 0 ]; then
  pass "4. migration service exited successfully (migrate deploy + seed)"
else
  fail "4. migration service exited successfully"; show_logs migrate
  if compose logs --no-color migrate 2>/dev/null | grep -qE 'P1000|[Aa]uthentication failed'; then
    info "The database rejected the smoke-test credentials. The retained volume was probably"
    info "initialised with different ones (for example by an older version of this script)."
    info "This script never deletes volumes. To start the smoke test from a fresh database,"
    info "remove that volume yourself, after checking it is the smoke-test one:"
    info "  docker volume rm ${PROJECT}_db-data"
  fi
  exit 1
fi

if wait_for "api to become healthy" 120 health_is api healthy; then
  pass "5. API is healthy (/health)"
else
  fail "5. API is healthy"; show_logs api; exit 1
fi

# 6. Fleet through the published API --------------------------------------------------------
FLEET_COUNT=$(curl -fsS "$API/ambulances" | grep -o '"vehicleNumber"' | wc -l | tr -d ' ')
if [ "$FLEET_COUNT" = 12 ]; then
  pass "6. GET /ambulances through the published loopback port returns the seeded fleet (12 vehicles)"
else
  fail "6. GET /ambulances (vehicles: ${FLEET_COUNT:-0})"
fi

# 7. API security headers and CORS allowlist --------------------------------------------------
header() { grep -i "^$1:" | head -n 1 | sed "s/^[^:]*:[[:space:]]*//" | tr -d '\r'; }
SECURITY_OK=1
HEALTH_HEADERS=$(curl -s -D - -o /dev/null "$API/health")
case "$(printf '%s' "$HEALTH_HEADERS" | header Content-Security-Policy)" in
  "default-src 'none'"*) ;;
  *) SECURITY_OK=0; info "API JSON-only CSP missing" ;;
esac
[ "$(printf '%s' "$HEALTH_HEADERS" | header X-Content-Type-Options)" = nosniff ] || { SECURITY_OK=0; info "X-Content-Type-Options missing"; }
[ -z "$(printf '%s' "$HEALTH_HEADERS" | header X-Powered-By)" ] || { SECURITY_OK=0; info "X-Powered-By is exposed"; }
ALLOWED=$(curl -s -D - -o /dev/null -H "Origin: $ALLOWED_ORIGIN" "$API/ambulances" | header Access-Control-Allow-Origin)
[ "$ALLOWED" = "$ALLOWED_ORIGIN" ] || { SECURITY_OK=0; info "the Vite dev origin is not allowed"; }
DENIED=$(curl -s -D - -o /dev/null -H 'Origin: http://evil.example' "$API/ambulances" | header Access-Control-Allow-Origin)
[ -z "$DENIED" ] || { SECURITY_OK=0; info "an arbitrary origin was allowed"; }
if [ "$SECURITY_OK" = 1 ]; then
  pass "7. API keeps its JSON-only CSP and headers; CORS allows the Vite dev origin and no other"
else
  fail "7. API security headers / CORS"
fi

# 8. Loopback-only host ports ----------------------------------------------------------------
PORTS_OK=1
for service in db api; do
  BINDINGS=$(docker port "$(container_id "$service")" 2>/dev/null || true)
  [ -n "$BINDINGS" ] || { PORTS_OK=0; info "$service publishes no port"; }
  if printf '%s\n' "$BINDINGS" | grep -v '^[^ ]* -> 127\.0\.0\.1:' | grep -q .; then
    PORTS_OK=0
    info "$service has a non-loopback binding: $(printf '%s' "$BINDINGS" | tr '\n' ' ')"
  fi
  info "$service: $(printf '%s' "$BINDINGS" | tr '\n' ' ')"
done
if [ -n "$(docker port "$(container_id migrate)" 2>/dev/null || true)" ]; then PORTS_OK=0; info "migrate publishes a port"; fi
if [ "$PORTS_OK" = 1 ]; then pass "8. host ports bound to 127.0.0.1 only"; else fail "8. host port bindings"; fi

# 9. Non-root containers ----------------------------------------------------------------------
API_UID=$(compose exec -T api id -u 2>/dev/null | tr -d '\r' || true)
MIGRATE_USER=$(inspect migrate '{{.Config.User}}')
info "api uid=${API_UID:-?} migrate user=${MIGRATE_USER:-?}"
if [ -n "$API_UID" ] && [ "$API_UID" != 0 ] \
  && [ -n "$MIGRATE_USER" ] && [ "$MIGRATE_USER" != root ] && [ "$MIGRATE_USER" != 0 ]; then
  pass "9. api and migrate run as non-root users"
else
  fail "9. non-root users"
fi

# 10-11. Booking lifecycle through the published API -----------------------------------------
JSON='Content-Type: application/json'
CREATED=$(curl -fsS -X POST "$API/bookings" -H "$JSON" \
  -d '{"patientName":"Smoke Synthetic Patient","patientPhone":"+91 90000 31337","pickupLatitude":17.4375,"pickupLongitude":78.4482,"destinationHospital":"Smoke Synthetic Hospital","priority":"CRITICAL"}' || true)
BOOKING_ID=$(printf '%s' "$CREATED" | json_field id)
if [ -n "$BOOKING_ID" ] && [ "$(printf '%s' "$CREATED" | json_field status)" = REQUESTED ]; then
  pass "10. synthetic booking created through the published API (status REQUESTED)"
else
  fail "10. create booking"; BOOKING_ID=""
fi

LIFECYCLE_OK=0
if [ -n "$BOOKING_ID" ]; then
  LIFECYCLE_OK=1
  ASSIGNED=$(curl -fsS -X POST "$API/bookings/$BOOKING_ID/assign" -H "$JSON" -d '{}' || true)
  [ "$(printf '%s' "$ASSIGNED" | json_field status)" = ASSIGNED ] || { LIFECYCLE_OK=0; info "assignment failed"; }
  printf '%s' "$ASSIGNED" | grep -q '"type":"ALS"' || { LIFECYCLE_OK=0; info "critical booking was not given an ALS ambulance"; }
  for status in EN_ROUTE AT_PICKUP TO_HOSPITAL COMPLETED; do
    STEP=$(curl -fsS -X PATCH "$API/bookings/$BOOKING_ID/status" -H "$JSON" -d "{\"status\":\"$status\"}" || true)
    [ "$(printf '%s' "$STEP" | json_field status)" = "$status" ] || { LIFECYCLE_OK=0; info "$status failed"; }
  done
  HISTORY=$(curl -fsS "$API/bookings/$BOOKING_ID" | grep -o '"toStatus"' | wc -l | tr -d ' ')
  [ "$HISTORY" = 6 ] || { LIFECYCLE_OK=0; info "expected 6 history entries, found $HISTORY"; }
fi
if [ "$LIFECYCLE_OK" = 1 ]; then
  pass "11. assignment (ALS), status updates and completion work through the Docker stack"
else
  fail "11. booking lifecycle"
fi

# 12. Queue notification processing -----------------------------------------------------------
sleep 2
API_LOGS=$(compose logs --no-color api 2>/dev/null || true)
ASSIGNED_NOTES=$(printf '%s\n' "$API_LOGS" | grep 'Notification recorded' | grep -c '"BOOKING_ASSIGNED"' || true)
COMPLETED_NOTES=$(printf '%s\n' "$API_LOGS" | grep 'Notification recorded' | grep -c '"BOOKING_COMPLETED"' || true)
LEAKS=$(printf '%s\n' "$API_LOGS" | grep -c 'Smoke Synthetic Patient\|90000 31337' || true)
if [ "$ASSIGNED_NOTES" -ge 1 ] && [ "$COMPLETED_NOTES" -ge 1 ] && [ "$LEAKS" = 0 ]; then
  pass "12. queue delivered BOOKING_ASSIGNED and BOOKING_COMPLETED notifications; no patient data in API logs"
else
  fail "12. notifications (assigned: $ASSIGNED_NOTES, completed: $COMPLETED_NOTES, log lines with patient data: $LEAKS)"
fi

# Extra: readiness reports 503 while PostgreSQL is down, and recovers ---------------------------
compose stop --timeout 20 db >/dev/null 2>&1
if wait_for "health to report 503" 30 api_health_code_is 503 \
  && [ "$(curl -s "$API/health")" = '{"status":"unavailable"}' ]; then
  pass "12a. /health returns 503 {\"status\":\"unavailable\"} while PostgreSQL is stopped"
else
  fail "12a. /health while PostgreSQL is stopped"
fi
compose start db >/dev/null 2>&1
if wait_for "db to become healthy again" 90 health_is db healthy \
  && wait_for "health to report 200" 60 api_health_code_is 200; then
  pass "12b. /health returns 200 again once PostgreSQL is back"
else
  fail "12b. /health recovery"
fi

# 13. Graceful shutdown on SIGTERM -------------------------------------------------------------
compose stop --timeout 20 api >/dev/null 2>&1
API_EXIT=$(inspect api '{{.State.ExitCode}}')
SHUTDOWN_LINE=$(compose logs --no-color api 2>/dev/null | grep '"Shutdown complete"' | tail -n 1 || true)
QUEUE_LINE=$(compose logs --no-color api 2>/dev/null | grep -E '"Queue stopped' | tail -n 1 || true)
info "shutdown log: $(printf '%s' "$SHUTDOWN_LINE" | sed 's/.*"succeeded"/"succeeded"/' | cut -c1-80)"
if [ "$API_EXIT" = 0 ] && printf '%s' "$SHUTDOWN_LINE" | grep -q '"abandoned":0' \
  && printf '%s' "$SHUTDOWN_LINE" | grep -q '"failed":0' \
  && printf '%s' "$QUEUE_LINE" | grep -q '"Queue stopped"'; then
  pass "13. SIGTERM: clean shutdown (exit 0), queue drained, nothing reported as abandoned or failed"
else
  fail "13. graceful shutdown (exit code: ${API_EXIT:-?})"; show_logs api
fi

# 14. KEEP_RUNNING: bring the API back after the shutdown check ---------------------------------
if [ "${KEEP_RUNNING:-0}" = 1 ]; then
  compose start api >/dev/null 2>&1 || true
  if wait_for "/health to return 200" 90 api_health_code_is 200 \
    && wait_for "Docker to report the API healthy" 90 health_is api healthy \
    && [ "$(inspect db '{{.State.Running}}')" = true ] \
    && [ "$(inspect api '{{.State.Running}}')" = true ]; then
    pass "14. KEEP_RUNNING: API restarted after the shutdown check; PostgreSQL and API are running, /health is 200"
  else
    fail "14. KEEP_RUNNING: API restart"; show_logs api
  fi
fi
