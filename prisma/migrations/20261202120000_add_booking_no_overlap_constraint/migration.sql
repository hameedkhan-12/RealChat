-- P0.1: prevent overlapping CONFIRMED bookings per domain at the database level.
--
-- startsAt/endsAt are TIMESTAMP(3) WITHOUT TIME ZONE, so use tsrange (not tstzrange).
-- Half-open ranges ([)) allow one booking to end exactly when the next starts.
-- The partial WHERE clause means only CONFIRMED rows participate, so cancelled,
-- completed and no-show bookings may overlap.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Fail loudly if existing data would violate the constraint. Never silently
-- cancel, delete or modify bookings: an operator must resolve them first.
DO $$
DECLARE
  conflict_count bigint;
  sample_domain uuid;
  sample_a uuid;
  sample_b uuid;
  sample_a_start timestamp;
  sample_a_end timestamp;
  sample_b_start timestamp;
  sample_b_end timestamp;
BEGIN
  SELECT count(*)
    INTO conflict_count
  FROM "Booking" a
  JOIN "Booking" b
    ON a."domainId" = b."domainId"
   AND a."id" < b."id"
   AND a."status" = 'CONFIRMED'
   AND b."status" = 'CONFIRMED'
   AND tsrange(a."startsAt", a."endsAt", '[)')
       && tsrange(b."startsAt", b."endsAt", '[)');

  IF conflict_count > 0 THEN
    SELECT
      a."domainId",
      a."id",
      b."id",
      a."startsAt",
      a."endsAt",
      b."startsAt",
      b."endsAt"
      INTO
        sample_domain,
        sample_a,
        sample_b,
        sample_a_start,
        sample_a_end,
        sample_b_start,
        sample_b_end
    FROM "Booking" a
    JOIN "Booking" b
      ON a."domainId" = b."domainId"
     AND a."id" < b."id"
     AND a."status" = 'CONFIRMED'
     AND b."status" = 'CONFIRMED'
     AND tsrange(a."startsAt", a."endsAt", '[)')
         && tsrange(b."startsAt", b."endsAt", '[)')
    LIMIT 1;

    RAISE EXCEPTION USING
      MESSAGE = format(
        'Cannot add Booking_no_overlapping_confirmed: %s overlapping CONFIRMED booking pair(s) found. Example: domainId=%s bookingA=%s bookingB=%s A=[%s,%s) B=[%s,%s).',
        conflict_count,
        sample_domain,
        sample_a,
        sample_b,
        sample_a_start,
        sample_a_end,
        sample_b_start,
        sample_b_end
      ),
      HINT = 'Resolve these bookings manually before deploying. Diagnostic query: SELECT a."domainId", a."id" AS "bookingA", b."id" AS "bookingB", a."startsAt", a."endsAt", b."startsAt", b."endsAt" FROM "Booking" a JOIN "Booking" b ON a."domainId" = b."domainId" AND a."id" < b."id" AND a."status" = ''CONFIRMED'' AND b."status" = ''CONFIRMED'' AND tsrange(a."startsAt", a."endsAt", ''[)'') && tsrange(b."startsAt", b."endsAt", ''[)'') ;';
  END IF;
END
$$;

-- The old partial unique index only rejected identical startsAt values and is
-- subsumed by the exclusion constraint, which also catches partial overlaps.
-- Keeping it would surface a P2002 unique error before the exclusion check.
DROP INDEX IF EXISTS "Booking_domainId_startsAt_confirmed_key";

ALTER TABLE "Booking"
  ADD CONSTRAINT "Booking_no_overlapping_confirmed"
  EXCLUDE USING gist (
    "domainId" WITH =,
    tsrange("startsAt", "endsAt", '[)') WITH &&
  )
  WHERE ("status" = 'CONFIRMED');
