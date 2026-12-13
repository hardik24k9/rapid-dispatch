# API reference

The API is a JSON HTTP API. When run directly on the host, it binds to
`127.0.0.1` by default. Under Docker Compose, it binds to the container
interface, while the host-published port is restricted to `127.0.0.1`.

- **Base URL**: `http://127.0.0.1:3000` (Docker Compose or `npm run dev -w @rapid-dispatch/api`).
  The dashboard calls the same endpoints through Vite at `/api/...`, for example
  `http://127.0.0.1:5173/api/bookings`; the proxy removes the `/api` prefix.
- **Contracts**: every request and response shape is defined with Zod in
  `packages/contracts/src/api/`. The examples below were captured from the running API with
  synthetic data; ids and timestamps will differ.

| Method  | Path                                              | Purpose                                                        |
| ------- | ------------------------------------------------- | -------------------------------------------------------------- |
| `POST`  | [`/bookings`](#post-bookings)                     | Create a booking (status `REQUESTED`).                         |
| `GET`   | [`/bookings`](#get-bookings)                      | List bookings, most urgent first, with filters and pagination. |
| `GET`   | [`/bookings/:id`](#get-bookingsid)                | One booking with its full status history.                      |
| `POST`  | [`/bookings/:id/assign`](#post-bookingsidassign)  | Assign an ambulance, automatically or by choice.               |
| `PATCH` | [`/bookings/:id/status`](#patch-bookingsidstatus) | Move a booking along its lifecycle.                            |
| `GET`   | [`/ambulances`](#get-ambulances)                  | The whole fleet with availability.                             |
| `GET`   | [`/health`](#get-health)                          | Readiness: can the API reach PostgreSQL?                       |

## Conventions

**Envelopes.** Successful responses wrap the result in `data` (and `meta` for lists). Errors
use one envelope:

```json
{
  "error": {
    "code": "BOOKING_NOT_FOUND",
    "message": "Booking not found."
  }
}
```

`code` is stable and machine-readable; `message` is for people; `details` appears only for
some errors (shown below). Unexpected failures never reveal internal details.

**Requests.**

- Bodies must be JSON sent with `Content-Type: application/json`, at most 10 KB. A body sent
  with another content type is ignored, so required fields are reported missing.
- Unknown fields in bodies and unknown query parameters are rejected.
- Text fields are trimmed; a field that is empty after trimming is rejected.
- Booking ids in paths must be UUIDs.

**Timestamps** are ISO 8601 in UTC, for example `2026-12-12T20:12:57.171Z`.

**Headers.** Every response carries `X-Request-Id` and the security headers described in
[Security](security.md#http-security-headers). Rate-limited routes (everything except
`/health`) also send `RateLimit` and `RateLimit-Policy` headers (IETF draft 8 format).

### Booking object

| Field                                      | Type                                                                                                  | Notes                                                                                                                                                                                                                                                                 |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                       | UUID                                                                                                  |                                                                                                                                                                                                                                                                       |
| `patientName`                              | string                                                                                                | Trimmed, 1 to 100 characters.                                                                                                                                                                                                                                         |
| `patientPhone`                             | string                                                                                                | Trimmed, up to 20 characters: digits with an optional leading `+`, spaces or hyphens between digits, at least 7 digits.                                                                                                                                               |
| `pickupLatitude`, `pickupLongitude`        | number                                                                                                | −90 to 90 and −180 to 180.                                                                                                                                                                                                                                            |
| `destinationHospital`                      | string                                                                                                | Trimmed, 1 to 150 characters.                                                                                                                                                                                                                                         |
| `priority`                                 | `CRITICAL` \| `URGENT` \| `NORMAL`                                                                    |                                                                                                                                                                                                                                                                       |
| `status`                                   | `REQUESTED` \| `ASSIGNED` \| `EN_ROUTE` \| `AT_PICKUP` \| `TO_HOSPITAL` \| `COMPLETED` \| `CANCELLED` |                                                                                                                                                                                                                                                                       |
| `ambulance`                                | object or `null`                                                                                      | `{ id, vehicleNumber, callSign, type }`; `callSign` may be `null`, `type` is `ALS` or `BLS`. Kept after completion.                                                                                                                                                   |
| `assignedAt`, `completedAt`, `cancelledAt` | timestamp or `null`                                                                                   | Set by the change that reaches that state.                                                                                                                                                                                                                            |
| `createdAt`, `updatedAt`                   | timestamp                                                                                             |                                                                                                                                                                                                                                                                       |
| `statusHistory`                            | array                                                                                                 | Included in create and detail responses (the create, get, assign and status-update endpoints all return the booking detail); omitted from list responses. Entries are `{ id, fromStatus, toStatus, changedAt }`, oldest first. The first entry is `null → REQUESTED`. |

### Error codes

| HTTP | Code                        | When                                                                                                                                                                                            |
| ---- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `VALIDATION_ERROR`          | A body, query or path value fails validation. `details.issues` lists `{ path, message }`, with paths such as `body.patientName`, `query.limit` or `params.id`. Submitted values are not echoed. |
| 400  | `MALFORMED_JSON`            | The body is not valid JSON.                                                                                                                                                                     |
| 404  | `BOOKING_NOT_FOUND`         | No booking with that id.                                                                                                                                                                        |
| 404  | `AMBULANCE_NOT_FOUND`       | Dispatcher-chosen ambulance does not exist.                                                                                                                                                     |
| 404  | `ROUTE_NOT_FOUND`           | Unknown path or method.                                                                                                                                                                         |
| 409  | `BOOKING_NOT_ASSIGNABLE`    | Assignment requested for a booking that is not `REQUESTED`. `details.currentStatus`.                                                                                                            |
| 409  | `AMBULANCE_NOT_AVAILABLE`   | Dispatcher-chosen ambulance is `BUSY`.                                                                                                                                                          |
| 409  | `ALS_REQUIRED`              | A BLS ambulance was chosen for a `CRITICAL` booking while an ALS ambulance is `AVAILABLE`.                                                                                                      |
| 409  | `NO_AMBULANCE_AVAILABLE`    | Automatic assignment found no `AVAILABLE` ambulance. `details.retryable: true`.                                                                                                                 |
| 409  | `ASSIGNMENT_CONTENDED`      | The booking or a suitable ambulance stayed locked by other requests through all attempts. `details.retryable: true`, header `Retry-After: 1`.                                                   |
| 409  | `INVALID_STATUS_TRANSITION` | The requested status is not allowed from the current one. `details` has `currentStatus`, `requestedStatus`, `allowedStatuses`.                                                                  |
| 409  | `CONFLICT`                  | The booking changed underneath the request, or a lock or serialisation conflict occurred (`details.retryable: true` for the latter).                                                            |
| 413  | `PAYLOAD_TOO_LARGE`         | Body over 10 KB.                                                                                                                                                                                |
| 429  | `RATE_LIMITED`              | More than 300 requests per minute from one client, or more than 60 writes (`POST`, `PATCH`) per minute.                                                                                         |
| 500  | `INTERNAL_ERROR`            | Anything unexpected. The message is always `An unexpected error occurred.`                                                                                                                      |

---

## POST /bookings

Creates a booking in status `REQUESTED` with its initial history entry. It does not assign an
ambulance.

```http
POST /bookings
Content-Type: application/json

{
  "patientName": "Synthetic Patient",
  "patientPhone": "+91 90000 12345",
  "pickupLatitude": 17.4375,
  "pickupLongitude": 78.4482,
  "destinationHospital": "Synthetic General Hospital",
  "priority": "CRITICAL"
}
```

All six fields are required; any other field (for example `status` or `ambulanceId`) is
rejected.

**201 Created**, with `Location: /bookings/<id>`:

```json
{
  "data": {
    "id": "86c18b95-43fa-461c-9d00-afee0d751280",
    "patientName": "Synthetic Patient",
    "patientPhone": "+91 90000 12345",
    "pickupLatitude": 17.4375,
    "pickupLongitude": 78.4482,
    "destinationHospital": "Synthetic General Hospital",
    "priority": "CRITICAL",
    "status": "REQUESTED",
    "ambulance": null,
    "assignedAt": null,
    "completedAt": null,
    "cancelledAt": null,
    "createdAt": "2026-12-12T20:12:57.171Z",
    "updatedAt": "2026-12-12T20:12:57.171Z",
    "statusHistory": [
      {
        "id": "2d67e91c-6730-4dd5-807f-0b40c251aeff",
        "fromStatus": null,
        "toStatus": "REQUESTED",
        "changedAt": "2026-12-12T20:12:57.171Z"
      }
    ]
  }
}
```

**400 VALIDATION_ERROR** example, for a blank name, an invalid phone, an out-of-range
latitude, an unknown priority and an extra `status` field:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request is invalid.",
    "details": {
      "issues": [
        { "path": "body.patientName", "message": "Must not be empty" },
        { "path": "body.patientPhone", "message": "Must be a phone number" },
        { "path": "body.patientPhone", "message": "Must contain at least 7 digits" },
        { "path": "body.pickupLatitude", "message": "Too big: expected number to be <=90" },
        {
          "path": "body.priority",
          "message": "Invalid option: expected one of \"CRITICAL\"|\"URGENT\"|\"NORMAL\""
        },
        { "path": "body", "message": "Unrecognized key: \"status\"" }
      ]
    }
  }
}
```

## GET /bookings

Lists bookings ordered by priority (`CRITICAL`, `URGENT`, `NORMAL`), then oldest first, then
by id.

| Query parameter | Default | Values                                                                                                        |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `status`        | (none)  | Any status. **Without it, only active bookings are returned**: everything except `COMPLETED` and `CANCELLED`. |
| `priority`      | (none)  | `CRITICAL`, `URGENT` or `NORMAL`.                                                                             |
| `page`          | `1`     | Whole number from 1 to 10000.                                                                                 |
| `limit`         | `20`    | Whole number from 1 to 100.                                                                                   |

Page numbers and limits must be plain digits; values such as `1e3` or `0x10` are rejected.
Count and page are read in one snapshot, so `meta.total` matches the returned page.

```http
GET /bookings?status=REQUESTED&priority=CRITICAL&page=1&limit=5
```

**200 OK** (list items do not include `statusHistory`):

```json
{
  "data": [
    {
      "id": "86c18b95-43fa-461c-9d00-afee0d751280",
      "patientName": "Synthetic Patient",
      "patientPhone": "+91 90000 12345",
      "pickupLatitude": 17.4375,
      "pickupLongitude": 78.4482,
      "destinationHospital": "Synthetic General Hospital",
      "priority": "CRITICAL",
      "status": "REQUESTED",
      "ambulance": null,
      "assignedAt": null,
      "completedAt": null,
      "cancelledAt": null,
      "createdAt": "2026-12-12T20:12:57.171Z",
      "updatedAt": "2026-12-12T20:12:57.171Z"
    }
  ],
  "meta": { "page": 1, "limit": 5, "total": 1, "totalPages": 1 }
}
```

**400 VALIDATION_ERROR** for `?limit=500&sort=asc`:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request is invalid.",
    "details": {
      "issues": [
        { "path": "query.limit", "message": "Too big: expected number to be <=100" },
        { "path": "query", "message": "Unrecognized key: \"sort\"" }
      ]
    }
  }
}
```

## GET /bookings/:id

Returns one booking with its full `statusHistory`. See the completion example under
[`PATCH /bookings/:id/status`](#patch-bookingsidstatus) for a booking with a complete history.

- **400 VALIDATION_ERROR** when the id is not a UUID (`params.id`: `Invalid UUID`).
- **404 BOOKING_NOT_FOUND** when no booking has that id.

## POST /bookings/:id/assign

Assigns an ambulance to a `REQUESTED` booking and marks the ambulance `BUSY`.

| Body                          | Behaviour                                                                                                                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none, or `{}`                 | **Automatic.** The nearest `AVAILABLE` ambulance by straight-line distance from the pickup point, ties broken by ambulance id. `CRITICAL` bookings get the nearest ALS ambulance, and a BLS ambulance only when no ALS ambulance is available. |
| `{ "ambulanceId": "<uuid>" }` | **Dispatcher choice.** That ambulance, if it exists and is `AVAILABLE`. A BLS ambulance is refused for a `CRITICAL` booking while any ALS ambulance is `AVAILABLE`.                                                                            |

The full rules, including how locked ambulances are handled, are in
[Architecture](architecture.md#ambulance-assignment-and-locking).

```http
POST /bookings/86c18b95-43fa-461c-9d00-afee0d751280/assign
Content-Type: application/json

{}
```

**200 OK**:

```json
{
  "data": {
    "id": "86c18b95-43fa-461c-9d00-afee0d751280",
    "patientName": "Synthetic Patient",
    "patientPhone": "+91 90000 12345",
    "pickupLatitude": 17.4375,
    "pickupLongitude": 78.4482,
    "destinationHospital": "Synthetic General Hospital",
    "priority": "CRITICAL",
    "status": "ASSIGNED",
    "ambulance": {
      "id": "3274c5af-90c8-44c5-bf24-d33a2b6fd0ce",
      "vehicleNumber": "TS09ZZ0007",
      "callSign": "ALS-03",
      "type": "ALS"
    },
    "assignedAt": "2026-12-12T20:13:03.370Z",
    "completedAt": null,
    "cancelledAt": null,
    "createdAt": "2026-12-12T20:12:57.171Z",
    "updatedAt": "2026-12-12T20:13:03.370Z",
    "statusHistory": [
      {
        "id": "2d67e91c-6730-4dd5-807f-0b40c251aeff",
        "fromStatus": null,
        "toStatus": "REQUESTED",
        "changedAt": "2026-12-12T20:12:57.171Z"
      },
      {
        "id": "51a0ca4b-e225-4662-950a-647a62ee6bda",
        "fromStatus": "REQUESTED",
        "toStatus": "ASSIGNED",
        "changedAt": "2026-12-12T20:13:03.370Z"
      }
    ]
  }
}
```

Errors (real responses):

```json
{
  "error": {
    "code": "BOOKING_NOT_ASSIGNABLE",
    "message": "Only REQUESTED bookings can be assigned an ambulance.",
    "details": { "currentStatus": "ASSIGNED" }
  }
}
```

```json
{
  "error": {
    "code": "NO_AMBULANCE_AVAILABLE",
    "message": "No ambulance is available right now.",
    "details": { "retryable": true }
  }
}
```

```json
{
  "error": {
    "code": "ALS_REQUIRED",
    "message": "An ALS ambulance is available. A CRITICAL booking must be assigned an ALS ambulance."
  }
}
```

```json
{ "error": { "code": "AMBULANCE_NOT_AVAILABLE", "message": "The ambulance is not available." } }
```

```json
{ "error": { "code": "AMBULANCE_NOT_FOUND", "message": "Ambulance not found." } }
```

`ASSIGNMENT_CONTENDED` (409, `Retry-After: 1`, `details.retryable: true`) is returned only
when the booking or every suitable ambulance stays locked by other requests through all three
attempts. It is covered by the integration tests rather than shown here.

## PATCH /bookings/:id/status

Moves a booking to its next status. `ASSIGNED` is not accepted here; use the assignment
endpoint.

```http
PATCH /bookings/86c18b95-43fa-461c-9d00-afee0d751280/status
Content-Type: application/json

{ "status": "EN_ROUTE" }
```

| From                     | Allowed `status` values    |
| ------------------------ | -------------------------- |
| `REQUESTED`              | `CANCELLED`                |
| `ASSIGNED`               | `EN_ROUTE`, `CANCELLED`    |
| `EN_ROUTE`               | `AT_PICKUP`, `CANCELLED`   |
| `AT_PICKUP`              | `TO_HOSPITAL`, `CANCELLED` |
| `TO_HOSPITAL`            | `COMPLETED`                |
| `COMPLETED`, `CANCELLED` | none                       |

`COMPLETED` sets `completedAt`, `CANCELLED` sets `cancelledAt`, and both make the assigned
ambulance `AVAILABLE` again. The booking keeps its `ambulance` for the record.

**200 OK** after `EN_ROUTE`, `AT_PICKUP`, `TO_HOSPITAL` and `COMPLETED`:

```json
{
  "data": {
    "id": "86c18b95-43fa-461c-9d00-afee0d751280",
    "patientName": "Synthetic Patient",
    "patientPhone": "+91 90000 12345",
    "pickupLatitude": 17.4375,
    "pickupLongitude": 78.4482,
    "destinationHospital": "Synthetic General Hospital",
    "priority": "CRITICAL",
    "status": "COMPLETED",
    "ambulance": {
      "id": "3274c5af-90c8-44c5-bf24-d33a2b6fd0ce",
      "vehicleNumber": "TS09ZZ0007",
      "callSign": "ALS-03",
      "type": "ALS"
    },
    "assignedAt": "2026-12-12T20:13:03.370Z",
    "completedAt": "2026-12-12T20:13:08.325Z",
    "cancelledAt": null,
    "createdAt": "2026-12-12T20:12:57.171Z",
    "updatedAt": "2026-12-12T20:13:08.325Z",
    "statusHistory": [
      {
        "id": "2d67e91c-6730-4dd5-807f-0b40c251aeff",
        "fromStatus": null,
        "toStatus": "REQUESTED",
        "changedAt": "2026-12-12T20:12:57.171Z"
      },
      {
        "id": "51a0ca4b-e225-4662-950a-647a62ee6bda",
        "fromStatus": "REQUESTED",
        "toStatus": "ASSIGNED",
        "changedAt": "2026-12-12T20:13:03.370Z"
      },
      {
        "id": "c6f5e512-89e0-480d-b192-9414ba7674e6",
        "fromStatus": "ASSIGNED",
        "toStatus": "EN_ROUTE",
        "changedAt": "2026-12-12T20:13:08.252Z"
      },
      {
        "id": "ecd41e41-1e75-42fa-9b53-e45c58b1acd1",
        "fromStatus": "EN_ROUTE",
        "toStatus": "AT_PICKUP",
        "changedAt": "2026-12-12T20:13:08.281Z"
      },
      {
        "id": "ace3f8e8-b0e8-4178-b984-371f45088a11",
        "fromStatus": "AT_PICKUP",
        "toStatus": "TO_HOSPITAL",
        "changedAt": "2026-12-12T20:13:08.305Z"
      },
      {
        "id": "286ce312-81b0-42b2-baa8-4874ab7e6020",
        "fromStatus": "TO_HOSPITAL",
        "toStatus": "COMPLETED",
        "changedAt": "2026-12-12T20:13:08.325Z"
      }
    ]
  }
}
```

**409 INVALID_STATUS_TRANSITION**, for `COMPLETED` straight from `ASSIGNED`:

```json
{
  "error": {
    "code": "INVALID_STATUS_TRANSITION",
    "message": "A booking cannot move from ASSIGNED to COMPLETED.",
    "details": {
      "currentStatus": "ASSIGNED",
      "requestedStatus": "COMPLETED",
      "allowedStatuses": ["EN_ROUTE", "CANCELLED"]
    }
  }
}
```

**400 VALIDATION_ERROR**, for `{ "status": "ASSIGNED" }`:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request is invalid.",
    "details": {
      "issues": [
        {
          "path": "body.status",
          "message": "Invalid option: expected one of \"EN_ROUTE\"|\"AT_PICKUP\"|\"TO_HOSPITAL\"|\"COMPLETED\"|\"CANCELLED\""
        }
      ]
    }
  }
}
```

Also possible: **404 BOOKING_NOT_FOUND**, and **409 CONFLICT** if the booking changed or a lock
could not be obtained within 2 seconds.

## GET /ambulances

Returns the whole fleet, ordered by vehicle number. There is no pagination and no filtering.

**200 OK** (first entry shown; the seed creates 12):

```json
{
  "data": [
    {
      "id": "fd3462d0-249c-454b-8d2a-c5dc3148a7bf",
      "vehicleNumber": "TS09ZZ0001",
      "callSign": "ALS-01",
      "type": "ALS",
      "status": "AVAILABLE",
      "latitude": 17.4401,
      "longitude": 78.3489
    }
  ]
}
```

`status` is `AVAILABLE` or `BUSY`. Ambulance positions are fixed seed data; there is no
endpoint that changes them.

## GET /health

Operational readiness check. It is not rate limited, is not written to the request log, and
sends `Cache-Control: no-store`.

| Response                       | Meaning                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------- |
| `200 {"status":"ok"}`          | PostgreSQL answered `SELECT 1` within 2 seconds.                                      |
| `503 {"status":"unavailable"}` | PostgreSQL did not answer in time or the query failed. No further detail is returned. |

Only `GET` is supported; other methods return `404 ROUTE_NOT_FOUND`.

## Other errors

```json
{ "error": { "code": "MALFORMED_JSON", "message": "The request body is not valid JSON." } }
```

```json
{ "error": { "code": "PAYLOAD_TOO_LARGE", "message": "The request body is too large." } }
```

```json
{ "error": { "code": "ROUTE_NOT_FOUND", "message": "Route not found." } }
```

## CORS

Browsers may call the API directly only from origins listed in `CORS_ORIGIN`. Allowed methods
are `GET`, `POST` and `PATCH`; the only allowed request header is `Content-Type`; the exposed
response headers are `X-Request-Id` and `Location`. Other origins receive no
`Access-Control-Allow-Origin` header. The dashboard does not need CORS because it calls the API
through Vite's same-origin proxy.
