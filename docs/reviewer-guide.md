# Reviewer guide

A short route through RapidDispatch for someone evaluating it: how to run it, a booking from
start to finish, the decisions that matter, and how correctness is tested. Allow about
15 minutes, plus image build time on the first run.

## 1. Start it

```bash
npm ci
docker compose up --build            # PostgreSQL, migrations and seed, API
npm run dev -w @rapid-dispatch/web   # second terminal
```

Open <http://127.0.0.1:5173>. The Ambulances available tile should show 12 / 12 (the Fleet
view lists them: 5 ALS, 7 BLS), and the board should be empty: the seed creates ambulances
only. Details and
alternatives are in the [Operations guide](operations.md).

## 2. A booking from request to completion

**In the dashboard:**

1. In the new booking form, enter a synthetic patient name and phone number, pickup latitude
   `17.4375`, longitude `78.4482`, a destination hospital, and priority **Critical**. Select
   **Create booking**. The booking appears on the board as Requested; it is not dispatched
   automatically.
2. Open the booking from the board. The details panel shows its status history with one
   entry.
3. Select **Assign nearest ambulance**. A Critical booking receives the nearest available
   **ALS** ambulance, even if a BLS ambulance is closer. The Ambulances available tile drops to
   11 / 12. (**Choose an ambulance** lists the eligible vehicles if you prefer to pick one.)
4. Select **Mark en route**, **Arrived at pickup**, **Transporting to hospital** and
   **Complete booking** in turn. Only the moves allowed from the current status are offered,
   and each adds a history entry.
5. The booking leaves the Active view; switch the board to **Completed** to find it. Its
   ambulance is available again.

Try **Cancel booking** on another booking: it asks for confirmation first, and cancelling
frees any assigned ambulance.

**The same flow with curl** (replace `<id>` with the `id` returned by the first call):

```bash
curl -s -X POST http://127.0.0.1:3000/bookings \
  -H 'Content-Type: application/json' \
  -d '{"patientName":"Synthetic Patient","patientPhone":"+91 90000 12345","pickupLatitude":17.4375,"pickupLongitude":78.4482,"destinationHospital":"Synthetic General Hospital","priority":"CRITICAL"}'

curl -s -X POST http://127.0.0.1:3000/bookings/<id>/assign

for status in EN_ROUTE AT_PICKUP TO_HOSPITAL COMPLETED; do
  curl -s -X PATCH http://127.0.0.1:3000/bookings/<id>/status \
    -H 'Content-Type: application/json' -d "{\"status\":\"$status\"}"
  echo
done

curl -s http://127.0.0.1:3000/bookings/<id>       # six history entries
```

Every response shape is documented in the [API reference](api.md).

## 3. Things worth trying

All of these are safe: they use synthetic data and only change bookings and ambulance
availability in your local development database.

| Try                                                                                                                                  | Expected                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Assign the same booking twice                                                                                                        | `409 BOOKING_NOT_ASSIGNABLE` with the current status.                                                   |
| `PATCH` a booking from `ASSIGNED` straight to `COMPLETED`                                                                            | `409 INVALID_STATUS_TRANSITION` listing the allowed statuses (`EN_ROUTE`, `CANCELLED`).                 |
| `PATCH` with `{"status":"ASSIGNED"}`                                                                                                 | `400 VALIDATION_ERROR`: assignment only happens through the assign endpoint.                            |
| Create and assign bookings until all 12 ambulances are busy, then assign one more                                                    | `409 NO_AMBULANCE_AVAILABLE`; the booking stays Requested. Complete or cancel one to free an ambulance. |
| Assign a BLS ambulance by id to a Critical booking while an ALS is available: `-d '{"ambulanceId":"<BLS id from GET /ambulances>"}'` | `409 ALS_REQUIRED`.                                                                                     |
| Submit a booking with an extra field, a blank name or latitude `95`                                                                  | `400` with one issue per problem, naming the field but not echoing the value.                           |
| `GET /bookings?limit=500` or `?sort=asc`                                                                                             | `400`: limits are bounded and unknown parameters are rejected.                                          |
| Open the booking in two browser tabs, act on it in one, then act in the other before it refreshes                                    | The second action gets a conflict message and the dashboard reloads the latest state.                   |
| `docker compose stop db`, then `curl -i http://127.0.0.1:3000/health`                                                                | `503 {"status":"unavailable"}`; `docker compose start db` brings back `200`.                            |
| `docker compose logs api` after creating bookings                                                                                    | Request ids, methods, status codes and event ids; no patient names or phone numbers.                    |

Please do not run `docker compose down -v` or any prune command unless you intend to delete
data; see [Stopping and cleaning up safely](operations.md#stopping-and-cleaning-up-safely).

## 4. Engineering decisions

| Decision                                                                                                                    | Why                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **PostgreSQL row locks for assignment**: booking `FOR UPDATE`, then ambulance `FOR UPDATE SKIP LOCKED` for automatic choice | One assignment per booking and one booking per ambulance, without a global lock. `SKIP LOCKED` lets simultaneous requests take different ambulances instead of queuing behind the same one.           |
| **Fixed lock order** (booking before ambulance) in every path                                                               | Prevents assignment and completion from deadlocking each other.                                                                                                                                       |
| **Short lock timeout (2 s) and bounded retries** (3 attempts, 25 and 75 ms apart)                                           | Requests fail fast with a retryable `409` instead of hanging.                                                                                                                                         |
| **Database constraints that repeat the rules**, including a partial unique index on active bookings per ambulance           | The last line of defence if application logic is wrong.                                                                                                                                               |
| **Critical bookings never fall back to BLS because an ALS is merely locked**                                                | A momentary race should not send a less-equipped vehicle to a critical patient. The fallback happens only when no ALS is available in committed state, and that is checked again after picking a BLS. |
| **Status history written in the same transaction** as each change                                                           | History cannot disagree with the booking.                                                                                                                                                             |
| **One state machine shared** by API and dashboard (`packages/contracts`)                                                    | The UI offers exactly the moves the API accepts.                                                                                                                                                      |
| **Events published after commit, with the history row id as event id**                                                      | Rolled-back changes never produce events, and duplicates are ignored. The trade-off is documented: no outbox, so an event can be lost on a crash.                                                     |
| **Loopback-only, unauthenticated**                                                                                          | Authentication is out of scope; the safe alternative is to make the API unreachable from other machines, and to enforce that in configuration, not only in documentation.                             |
| **No frontend container**: Vite on the host with a same-origin `/api` proxy                                                 | Fewer moving parts and no CORS for the dashboard.                                                                                                                                                     |

The full reasoning is in [Architecture](architecture.md).

## 5. How concurrency and assignment correctness are tested

The integration tests run against a real PostgreSQL database (`rapid_dispatch_test`), not
mocks, because locking behaviour can only be tested there.

`apps/api/test/integration/api/dispatch-concurrency.test.ts` includes:

- one available ambulance and two simultaneous bookings: exactly one is assigned, repeated
  for 10 rounds;
- three available ambulances and six simultaneous bookings: exactly three are assigned, each
  to a different ambulance;
- one booking dispatched four times at once is assigned only once;
- when every available ambulance is locked, the result is contention, not
  "no ambulance available";
- a Critical booking does **not** fall back to BLS while an available ALS ambulance is locked
  by another transaction;
- a Critical booking falls back to BLS only after the other transaction commits the ALS as
  busy;
- a completion and a new dispatch overlapping on the same ambulance leave its status
  consistent, repeated for 5 rounds.

These tests hold real row locks from a separate transaction (`holdAmbulanceLock`,
`holdBookingLock`) to create the race deterministically, and after each scenario check
cross-table invariants (`findDispatchStateProblems`): no ambulance holds more than one active
booking, a busy ambulance has an active booking, an available one has none, and every
booking's history is an unbroken chain from `REQUESTED` to its current status.

`dispatch.test.ts` checks nearest-ambulance selection against an independent Haversine
calculation, the id tie-break, the ALS and BLS rules, dispatcher-chosen ambulances, release
and reuse after completion or cancellation, and rollback when a step fails. The unit tests in
`apps/api/test/unit/dispatch-service.test.ts` cover the retry and contention logic.

Run them with:

```bash
npm run db:up
npm run test:integration                                     # all integration tests
npm run test:integration -w @rapid-dispatch/api -- dispatch  # dispatch tests only
```

The integration tests need `TEST_DATABASE_URL`; see [Tests](operations.md#tests).

## 6. Limitations to keep in mind

- No authentication; loopback use only.
- In-memory, non-durable event queue; notifications are only logged.
- Synthetic data, static ambulance positions, straight-line distance.
- No real ambulance, hospital, GPS or notification integrations.
- A portfolio demonstration: not production-ready and not deployed.

The complete list is in [Security and limitations](security.md#limitations).
