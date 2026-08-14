-- Calendar blocks can now come from two places, so the sync bookkeeping columns
-- are renamed off the "ical" prefix. RENAME rather than drop/add: these columns
-- carry the last-sync state, and losing it would make every property look as if
-- it had never synced.

CREATE TYPE "CalendarSource" AS ENUM ('NONE', 'ICAL', 'AIRBNB');

ALTER TABLE "properties" RENAME COLUMN "icalLastSyncAt" TO "calendarLastSyncAt";
ALTER TABLE "properties" RENAME COLUMN "icalSyncStatus" TO "calendarSyncStatus";
ALTER TABLE "properties" RENAME COLUMN "icalSyncError"  TO "calendarSyncError";
ALTER TABLE "properties" RENAME COLUMN "icalEventCount" TO "calendarBlockCount";

ALTER TABLE "properties" ADD COLUMN "airbnbListingId" TEXT;
ALTER TABLE "properties" ADD COLUMN "calendarSource" "CalendarSource" NOT NULL DEFAULT 'NONE';

-- Anything that already has a feed configured is an iCal property.
UPDATE "properties" SET "calendarSource" = 'ICAL' WHERE "icalImportUrl" IS NOT NULL;

-- The sync sweep selects on this; without it the sweep scans every property.
CREATE INDEX "properties_calendar_source_idx"
  ON "properties" ("calendarSource")
  WHERE "deletedAt" IS NULL AND "calendarSource" <> 'NONE';
