-- Records that the owner authorised publishing their property with us, and
-- lets an imported photo be traced back to where it came from.

ALTER TABLE "properties" ADD COLUMN "ownerAgreementAt" TIMESTAMP(3);
ALTER TABLE "properties" ADD COLUMN "ownerAgreementNote" TEXT;

ALTER TABLE "property_photos" ADD COLUMN "sourceUrl" TEXT;
ALTER TABLE "property_photos" ADD COLUMN "sourceRef" TEXT;

-- Re-running an import must update the existing row, not add a duplicate.
-- NULL sourceRef (hand-uploaded photos) is exempt: Postgres treats NULLs as
-- distinct, so any number of uploaded photos still coexist.
CREATE UNIQUE INDEX "property_photos_propertyId_sourceRef_key"
  ON "property_photos" ("propertyId", "sourceRef");
