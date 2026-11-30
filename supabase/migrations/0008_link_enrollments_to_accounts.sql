-- Tennis Bootcamp — link enrollments to accounts (migration 0008)
--
-- RETIRED (backlog #108). This file changes nothing when it is run.
--
-- What it did, once: enrollment rows were inserted with no user_id, so a
-- player who had an account, paid, and then opened the dashboard saw "You
-- haven't enrolled in any programs yet". This migration backfilled those
-- rows by one rule: contact_email = auth.users.email, trimmed, case aside.
-- It ran on the live database then, and its effect is there.
--
-- Why the update is gone: since backlog #84 a typed contact email never makes
-- a row the property of the account that exists for it. A row saved signed
-- out stays unowned until the address owner signs in through their own
-- emailed link (linkEnrollmentsToAccount). Run again today, the old update
-- would attach every such guest row to whatever account holds that email,
-- on the word of whoever typed it. So the statement is removed, and the
-- file is kept so the numbering stays whole.
--
--   - The database that already ran it: nothing more to do.
--   - A fresh database: it has no rows from before the fix, so there is
--     nothing to backfill.
--
-- This is the only change ever made to this file after it ran: the one
-- update statement was taken out, and this header and the verify block were
-- rewritten to say so. Safe to run any number of times: it only reads.

-- verify:
-- One row, read only. `unlinked` may be above zero and that is correct:
-- those are sign-ups saved while nobody was signed in, and each links when
-- its address owner signs in through their own emailed link. Nothing here
-- links one by its typed email.
select
  count(*)                                    as total,
  count(*) filter (where e.user_id is null)   as unlinked
from public.enrollments e;
