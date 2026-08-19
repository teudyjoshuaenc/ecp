-- A guest browsing the catalog is not yet in the rental flow: no dates, no
-- guest count, and no availability has been checked. Reusing
-- RENTAL_PICK_PROPERTY would put them in a state whose handler expects an
-- availability-checked shortlist and creates a lead on the next reply.
ALTER TYPE "ConversationState" ADD VALUE 'CATALOG_BROWSE' AFTER 'RENTAL_PICK_PROPERTY';
