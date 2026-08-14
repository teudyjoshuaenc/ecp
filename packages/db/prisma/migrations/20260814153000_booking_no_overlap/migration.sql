-- Double-booking must be impossible at the storage layer, not merely unlikely
-- at the application layer. An application bug, a racing webhook retry, or two
-- admins clicking "confirmar" at the same instant all fail loudly here.
--
-- Scope: same property + same booking type + overlapping [checkIn, checkOut).
-- LEAD and CANCELLED bookings do not reserve inventory, so they are excluded.
-- Whether an OVERNIGHT and a DAY_PASS may share a date is still an open product
-- question; keeping "type" in the key means they currently can. Drop "type"
-- from the constraint to make any two active bookings mutually exclusive.

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_no_overlap"
  EXCLUDE USING gist (
    "propertyId" WITH =,
    "type" WITH =,
    daterange("checkIn", "checkOut", '[)') WITH &&
  )
  WHERE ("status" IN ('CONFIRMED', 'PAID_OFFLINE') AND "deletedAt" IS NULL);

-- Guard against inverted or empty ranges reaching the table at all.
ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_checkout_after_checkin"
  CHECK ("checkOut" > "checkIn");

-- Availability lookups are the hot path: every "¿está libre el 20?" message
-- hits this. GiST index over the same expression serves range-overlap queries.
CREATE INDEX "bookings_property_daterange_idx"
  ON "bookings" USING gist (
    "propertyId",
    daterange("checkIn", "checkOut", '[)')
  );

-- Partial index for the "blocked days" half of the availability check.
CREATE INDEX "calendar_days_blocking_idx"
  ON "calendar_days" ("propertyId", "date")
  WHERE "status" <> 'AVAILABLE';
