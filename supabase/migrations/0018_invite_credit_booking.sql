-- 0018: the $20 a seat's payment used, kept on the seat's own row (backlog #127)
--
-- When the coach marks an e-transfer received and the amount had a $20
-- assessment credit off, the booking that $20 came from is marked used.
-- Nothing on the seat's row said which booking that was. A paid mark taken
-- back and made again then looked for a $20 afresh, and could use a second
-- one for the same seat.
--
-- This adds one nullable column to cohort_invites: the booking the seat's
-- payment used. The code writes it when it marks the $20 used, and reads it
-- on a later mark. Until this runs the code behaves as it did (the write is
-- refused for the missing column and ignored).
--
-- Additive and idempotent: safe to run twice. No row is changed.

alter table public.cohort_invites
  add column if not exists credit_booking_id uuid;

comment on column public.cohort_invites.credit_booking_id is
  'The assessment booking whose $20 this seat''s e-transfer payment used. Set when the coach marks the transfer received; kept when the mark is taken back, so a second mark uses the same $20.';

-- verify:
-- select column_name, data_type, is_nullable
--   from information_schema.columns
--  where table_schema = 'public'
--    and table_name = 'cohort_invites'
--    and column_name = 'credit_booking_id';
-- Expect one row: credit_booking_id | uuid | YES
--
-- select count(*) as rows_with_a_value
--   from public.cohort_invites
--  where credit_booking_id is not null;
-- Expect 0 right after the first run.
