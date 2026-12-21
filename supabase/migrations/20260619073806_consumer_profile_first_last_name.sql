-- Split consumer_profiles.name into first_name / last_name.
-- The old name column was email-derived and unused by the app, so it is replaced.
-- Existing rows are backfilled (first_name = old name, last_name = '') to keep the
-- new columns NOT NULL, then the old column is dropped.

ALTER TABLE public.consumer_profiles
  ADD COLUMN first_name text,
  ADD COLUMN last_name  text;

UPDATE public.consumer_profiles
  SET first_name = name,
      last_name  = ''
  WHERE first_name IS NULL;

ALTER TABLE public.consumer_profiles
  ALTER COLUMN first_name SET NOT NULL,
  ALTER COLUMN last_name  SET NOT NULL;

ALTER TABLE public.consumer_profiles
  DROP COLUMN name;
