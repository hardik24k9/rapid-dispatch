-- ---------------------------------------------------------------------------
-- Tighten whitespace CHECK constraints from the initial migration.
--
-- btrim(x) only removes ordinary spaces, so values made of tabs or newlines, or with a
-- trailing newline, passed the original checks. These replacements use the POSIX class
-- [[:space:]] (space, tab, newline, carriage return, vertical tab, form feed) and reject
-- control characters inside identifiers.
--
-- Constraint names are unchanged. Everything runs in one DO block, which PostgreSQL executes
-- as a single statement, so either all constraints are replaced or none are. If existing rows
-- violate a new rule, the migration fails without changing anything; no data is rewritten.
-- Reviewed by hand. Do not edit after it has been applied anywhere; add a new migration.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  -- Ambulance --------------------------------------------------------------

  -- Vehicle numbers: upper-case, no leading or trailing whitespace of any kind, not empty,
  -- and no control characters (tabs, newlines) anywhere. Ordinary inner spaces stay allowed
  -- so that no regional format is imposed ("KA 01 AB 1234" is valid).
  ALTER TABLE "ambulance"
    DROP CONSTRAINT "ambulance_vehicle_number_normalized_check",
    ADD CONSTRAINT "ambulance_vehicle_number_normalized_check"
    CHECK (
      "vehicle_number" = upper("vehicle_number")
      AND "vehicle_number" ~ '^[^[:space:]](.*[^[:space:]])?$'
      AND "vehicle_number" !~ '[[:cntrl:]]'
    );

  -- Optional call sign: when present, the same trimming and control-character rules.
  ALTER TABLE "ambulance"
    DROP CONSTRAINT "ambulance_call_sign_not_blank_check",
    ADD CONSTRAINT "ambulance_call_sign_not_blank_check"
    CHECK (
      "call_sign" IS NULL
      OR (
        "call_sign" ~ '^[^[:space:]](.*[^[:space:]])?$'
        AND "call_sign" !~ '[[:cntrl:]]'
      )
    );

  -- Booking ----------------------------------------------------------------

  -- Patient details and hospital must contain at least one non-whitespace character.
  ALTER TABLE "booking"
    DROP CONSTRAINT "booking_patient_name_not_blank_check",
    DROP CONSTRAINT "booking_patient_phone_not_blank_check",
    DROP CONSTRAINT "booking_destination_hospital_not_blank_check",
    ADD CONSTRAINT "booking_patient_name_not_blank_check" CHECK ("patient_name" ~ '[^[:space:]]'),
    ADD CONSTRAINT "booking_patient_phone_not_blank_check" CHECK ("patient_phone" ~ '[^[:space:]]'),
    ADD CONSTRAINT "booking_destination_hospital_not_blank_check" CHECK ("destination_hospital" ~ '[^[:space:]]');
END
$$;
