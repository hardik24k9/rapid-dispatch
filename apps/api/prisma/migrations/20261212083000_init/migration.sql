-- CreateEnum
CREATE TYPE "ambulance_type" AS ENUM ('BLS', 'ALS');

-- CreateEnum
CREATE TYPE "ambulance_status" AS ENUM ('AVAILABLE', 'BUSY');

-- CreateEnum
CREATE TYPE "booking_priority" AS ENUM ('CRITICAL', 'URGENT', 'NORMAL');

-- CreateEnum
CREATE TYPE "booking_status" AS ENUM ('REQUESTED', 'ASSIGNED', 'EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL', 'COMPLETED', 'CANCELLED');

-- CreateTable
CREATE TABLE "ambulance" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "vehicle_number" VARCHAR(32) NOT NULL,
    "call_sign" VARCHAR(32),
    "type" "ambulance_type" NOT NULL,
    "status" "ambulance_status" NOT NULL DEFAULT 'AVAILABLE',
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ambulance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_name" VARCHAR(100) NOT NULL,
    "patient_phone" VARCHAR(20) NOT NULL,
    "pickup_latitude" DOUBLE PRECISION NOT NULL,
    "pickup_longitude" DOUBLE PRECISION NOT NULL,
    "destination_hospital" VARCHAR(150) NOT NULL,
    "priority" "booking_priority" NOT NULL,
    "status" "booking_status" NOT NULL DEFAULT 'REQUESTED',
    "ambulance_id" UUID,
    "assigned_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_status_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "booking_id" UUID NOT NULL,
    "from_status" "booking_status",
    "to_status" "booking_status" NOT NULL,
    "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ambulance_vehicle_number_key" ON "ambulance"("vehicle_number");

-- CreateIndex
CREATE UNIQUE INDEX "ambulance_call_sign_key" ON "ambulance"("call_sign");

-- CreateIndex
CREATE INDEX "booking_status_priority_created_at_id_idx" ON "booking"("status", "priority", "created_at", "id");

-- CreateIndex
CREATE INDEX "booking_ambulance_id_idx" ON "booking"("ambulance_id");

-- CreateIndex
CREATE INDEX "booking_status_history_booking_id_changed_at_idx" ON "booking_status_history"("booking_id", "changed_at");

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_ambulance_id_fkey" FOREIGN KEY ("ambulance_id") REFERENCES "ambulance"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_status_history" ADD CONSTRAINT "booking_status_history_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "booking"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---------------------------------------------------------------------------
-- Constraints that Prisma's schema language cannot express.
-- Reviewed by hand. Do not edit after this migration has been applied anywhere;
-- add a new migration instead.
-- ---------------------------------------------------------------------------

-- Ambulance ----------------------------------------------------------------

-- Vehicle numbers are stored trimmed and upper-case and must not be empty.
-- No regional format is imposed; VARCHAR(32) already caps the length.
ALTER TABLE "ambulance"
  ADD CONSTRAINT "ambulance_vehicle_number_normalized_check"
  CHECK ("vehicle_number" = upper(btrim("vehicle_number")) AND char_length("vehicle_number") >= 1);

-- An optional call sign, when present, is trimmed and not empty.
ALTER TABLE "ambulance"
  ADD CONSTRAINT "ambulance_call_sign_not_blank_check"
  CHECK ("call_sign" IS NULL OR ("call_sign" = btrim("call_sign") AND char_length("call_sign") >= 1));

-- Coordinates must be valid. NaN and infinities fail these checks in PostgreSQL.
ALTER TABLE "ambulance"
  ADD CONSTRAINT "ambulance_latitude_range_check" CHECK ("latitude" BETWEEN -90 AND 90),
  ADD CONSTRAINT "ambulance_longitude_range_check" CHECK ("longitude" BETWEEN -180 AND 180);

-- Booking ------------------------------------------------------------------

ALTER TABLE "booking"
  ADD CONSTRAINT "booking_pickup_latitude_range_check" CHECK ("pickup_latitude" BETWEEN -90 AND 90),
  ADD CONSTRAINT "booking_pickup_longitude_range_check" CHECK ("pickup_longitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "booking_patient_name_not_blank_check" CHECK (char_length(btrim("patient_name")) >= 1),
  ADD CONSTRAINT "booking_patient_phone_not_blank_check" CHECK (char_length(btrim("patient_phone")) >= 1),
  ADD CONSTRAINT "booking_destination_hospital_not_blank_check" CHECK (char_length(btrim("destination_hospital")) >= 1);

-- The ambulance reference must match the lifecycle:
--   REQUESTED                                         -> no ambulance
--   ASSIGNED, EN_ROUTE, AT_PICKUP, TO_HOSPITAL, COMPLETED -> ambulance required
--   CANCELLED                                         -> either (depends on when it was cancelled)
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_ambulance_matches_status_check"
  CHECK (
    ("status" = 'REQUESTED' AND "ambulance_id" IS NULL)
    OR ("status" IN ('ASSIGNED', 'EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL', 'COMPLETED') AND "ambulance_id" IS NOT NULL)
    OR "status" = 'CANCELLED'
  );

-- assigned_at is set exactly when an ambulance is (or was) assigned.
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_assigned_at_matches_ambulance_check"
  CHECK (("ambulance_id" IS NULL) = ("assigned_at" IS NULL));

-- completed_at and cancelled_at are set exactly in their terminal status.
ALTER TABLE "booking"
  ADD CONSTRAINT "booking_completed_at_matches_status_check"
  CHECK (("status" = 'COMPLETED') = ("completed_at" IS NOT NULL)),
  ADD CONSTRAINT "booking_cancelled_at_matches_status_check"
  CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL));

-- An ambulance can hold at most one active booking. COMPLETED and CANCELLED
-- bookings keep their historical ambulance_id and are excluded, as is REQUESTED.
-- The full invariant (AVAILABLE -> no active booking, BUSY -> exactly one) spans two
-- tables and is maintained by the booking and dispatch services in one transaction.
CREATE UNIQUE INDEX "booking_one_active_booking_per_ambulance_key"
  ON "booking" ("ambulance_id")
  WHERE "status" IN ('ASSIGNED', 'EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL');

-- Booking status history ---------------------------------------------------

-- Every entry records a real change.
ALTER TABLE "booking_status_history"
  ADD CONSTRAINT "booking_status_history_change_check"
  CHECK ("from_status" IS DISTINCT FROM "to_status");

-- The initial entry (from_status NULL) must be NULL -> REQUESTED.
ALTER TABLE "booking_status_history"
  ADD CONSTRAINT "booking_status_history_initial_entry_check"
  CHECK ("from_status" IS NOT NULL OR "to_status" = 'REQUESTED');

-- At most one initial entry per booking.
CREATE UNIQUE INDEX "booking_status_history_one_initial_entry_key"
  ON "booking_status_history" ("booking_id")
  WHERE "from_status" IS NULL;
