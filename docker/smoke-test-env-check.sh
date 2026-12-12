#!/usr/bin/env bash
#
# Regression check for docker/smoke-test.sh: variables exported in the calling shell must not
# change what the smoke test passes to Docker Compose.
#
# Usage (from the repository root): bash docker/smoke-test-env-check.sh
#
# Needs no Docker: a fake "docker" command is put first on PATH for the smoke test only. It
# records the POSTGRES_* and API_HOST_PORT values each "docker compose" call receives (as
# fingerprints for the password, which is never printed), then fails the first image build so
# the smoke test stops before starting anything. Nothing outside a temporary directory is
# touched, and the caller's environment is not changed.

set -eu

[ -f docker/smoke-test.sh ] || { echo "run this from the repository root" >&2; exit 2; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

cat >"$WORK/docker" <<'FAKE'
#!/usr/bin/env bash
if [ "${1:-}" = compose ] && [ "${2:-}" != version ]; then
  {
    printf 'call=%s\n' "$*"
    printf 'POSTGRES_USER=%s\n' "${POSTGRES_USER-<unset>}"
    printf 'POSTGRES_PASSWORD_SHA=%s\n' "$(printf '%s' "${POSTGRES_PASSWORD-<unset>}" | cksum | cut -d' ' -f1)"
    printf 'POSTGRES_DB=%s\n' "${POSTGRES_DB-<unset>}"
    printf 'POSTGRES_PORT=%s\n' "${POSTGRES_PORT-<unset>}"
    printf 'API_HOST_PORT=%s\n' "${API_HOST_PORT-<unset>}"
  } >>"$FAKE_DOCKER_LOG"
fi
case "$*" in
  "compose version") exit 0 ;;
  *" build "*) exit 1 ;;
  *) exit 0 ;;
esac
FAKE
chmod +x "$WORK/docker"

# Values the smoke test must use, read from the script itself.
expected() { grep -m1 "^$1=" docker/smoke-test.sh | cut -d= -f2-; }
EXPECTED_USER=$(expected SMOKE_DB_USER)
EXPECTED_PASSWORD_SHA=$(printf '%s' "$(expected SMOKE_DB_PASSWORD)" | cksum | cut -d' ' -f1)
EXPECTED_DB=$(expected SMOKE_DB_NAME)
EXPECTED_DB_PORT=$(expected DB_PORT)
EXPECTED_API_PORT=$(expected API_PORT)

# Conflicting values, as a developer's shell might export them. Set for the smoke test only.
LOG="$WORK/compose-calls.log"
set +e
env PATH="$WORK:$PATH" FAKE_DOCKER_LOG="$LOG" \
  POSTGRES_USER=inherited_user \
  POSTGRES_PASSWORD=inherited-password \
  POSTGRES_DB=inherited_db \
  POSTGRES_PORT=5432 \
  API_HOST_PORT=3000 \
  bash docker/smoke-test.sh >"$WORK/smoke.out" 2>&1
SMOKE_EXIT=$?
set -e

FAILED=0
check() {
  if [ "$2" = "$3" ]; then
    printf 'PASS  %s\n' "$1"
  else
    printf 'FAIL  %s (expected %s, got %s)\n' "$1" "$3" "$2"
    FAILED=1
  fi
}

CALLS=$(grep -c '^call=' "$LOG" 2>/dev/null || true)
check "the smoke test stopped at the simulated build failure (exit 1)" "$SMOKE_EXIT" 1
[ "${CALLS:-0}" -ge 2 ] && printf 'PASS  %s docker compose calls recorded\n' "$CALLS" \
  || { printf 'FAIL  expected at least 2 docker compose calls, got %s\n' "${CALLS:-0}"; FAILED=1; }

for name in POSTGRES_USER POSTGRES_PASSWORD_SHA POSTGRES_DB POSTGRES_PORT API_HOST_PORT; do
  case "$name" in
    POSTGRES_USER) want=$EXPECTED_USER ;;
    POSTGRES_PASSWORD_SHA) want=$EXPECTED_PASSWORD_SHA ;;
    POSTGRES_DB) want=$EXPECTED_DB ;;
    POSTGRES_PORT) want=$EXPECTED_DB_PORT ;;
    API_HOST_PORT) want=$EXPECTED_API_PORT ;;
  esac
  values=$(grep "^$name=" "$LOG" | cut -d= -f2- | sort -u | tr '\n' ' ' | sed 's/ $//')
  label=$name
  [ "$name" = POSTGRES_PASSWORD_SHA ] && label="POSTGRES_PASSWORD (fingerprint)"
  check "every docker compose call received the smoke value for $label" "$values" "$want"
done

if grep -q 'inherited' "$LOG" || grep -q 'inherited' "$WORK/smoke.out"; then
  printf 'FAIL  an inherited value reached docker compose or the output\n'; FAILED=1
else
  printf 'PASS  no inherited value reached docker compose or the output\n'
fi

[ "$FAILED" = 0 ] && printf '\nAll checks passed.\n' || { printf '\nSome checks failed.\n'; exit 1; }
