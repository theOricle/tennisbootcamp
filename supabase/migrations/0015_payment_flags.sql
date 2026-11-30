-- 0015: payment flags, the coach's record of a payment that needs a look
-- (backlog #108).
--
-- public.payment_flags: one row per thing a payment did that the coach must
-- see and nothing else on the page would show. Two kinds are written today:
--
--   double_payment       a card payment landed for a seat that was already
--                        paid (for example a checkout tab left open after
--                        the coach marked the e-transfer). Both payments are
--                        kept; the group's admin page says which player was
--                        paid twice and how, and the coach is emailed. No
--                        refund is made here.
--   credit_not_recorded  the coach marked an e-transfer paid, the seat was
--                        marked, and the write that marks the player's $20
--                        assessment credit as used failed. The $20 would
--                        still read unused, so the page says so until the
--                        booking no longer reads unused.
--
-- `ref` names the event once (the Stripe session and the player, or the
-- booking), and (kind, ref) is unique: a webhook delivered twice writes one
-- row, and only the delivery that wrote it emails the coach.
--
-- Additive and idempotent: create ... if not exists, guarded checks. No
-- existing table, column, row or policy is changed. Safe to run twice.
-- Needs nothing from 0014.
--
-- Until this runs the site behaves as before: a second card payment through
-- an invitation is still noted on that invitation, and nothing errors. The
-- code reads a missing table as "not set up yet".

create table if not exists public.payment_flags (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null,
  -- Names the event once: '<stripe session>|<player>' or '<booking id>'.
  ref          text not null,
  cohort_id    text references public.cohorts(id) on delete cascade,
  -- The contact email the payment carried, lowercased.
  email        text,
  player_name  text,
  -- A short, plain line of fact for the coach ("e-transfer, then card").
  detail       text,
  -- The Stripe Checkout session of the payment, when there is one.
  stripe_session_id text,
  created_at   timestamptz not null default now(),
  -- Set when the matter is closed (the second payment was refunded).
  resolved_at  timestamptz
);

do $$ begin
  if not exists (
    select 1 from pg_constraint where conname = 'payment_flags_kind_check'
  ) then
    alter table public.payment_flags
      add constraint payment_flags_kind_check check (kind ~ '^[a-z_]{1,40}$');
  end if;
end $$;

-- One row per event.
create unique index if not exists payment_flags_once on public.payment_flags (kind, ref);
create index if not exists payment_flags_cohort_open
  on public.payment_flags (cohort_id) where resolved_at is null;
create index if not exists payment_flags_session
  on public.payment_flags (stripe_session_id) where stripe_session_id is not null;

-- Server only: row level security on, one rule that refuses visitors and
-- accounts every row, and every privilege withdrawn from them. The
-- service-role client (the webhook, the coach's pages) is the only reader
-- and writer.
alter table public.payment_flags enable row level security;

do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'payment_flags'
      and policyname = 'payment_flags_no_client_access'
  ) then
    create policy payment_flags_no_client_access
      on public.payment_flags
      for all
      to anon, authenticated
      using (false)
      with check (false);
  end if;
end $$;

revoke all on table public.payment_flags from public, anon, authenticated;
grant select, insert, update on table public.payment_flags to service_role;

-- verify:
-- One row. Expected: table_exists true, rls_on true, policies 1,
-- deny_rule true, once_index true, every visitor_* and account_* false,
-- server_read, server_write and server_update true. flags_now is the number
-- of rows: 0 right after the first run.
select
  to_regclass('public.payment_flags') is not null                                as table_exists,
  coalesce((select c.relrowsecurity from pg_class c
             where c.oid = to_regclass('public.payment_flags')), false)          as rls_on,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'payment_flags')                 as policies,
  (select coalesce(bool_and(p.policyname = 'payment_flags_no_client_access'
                            and p.cmd = 'ALL'
                            and p.qual = 'false'
                            and p.with_check = 'false'), false)
     from pg_policies p
    where p.schemaname = 'public' and p.tablename = 'payment_flags')             as deny_rule,
  to_regclass('public.payment_flags_once') is not null                           as once_index,
  has_table_privilege('anon', 'public.payment_flags', 'select')                  as visitor_read,
  has_table_privilege('anon', 'public.payment_flags', 'insert')                  as visitor_write,
  has_table_privilege('authenticated', 'public.payment_flags', 'select')         as account_read,
  has_table_privilege('authenticated', 'public.payment_flags', 'insert')         as account_write,
  has_table_privilege('service_role', 'public.payment_flags', 'select')          as server_read,
  has_table_privilege('service_role', 'public.payment_flags', 'insert')          as server_write,
  has_table_privilege('service_role', 'public.payment_flags', 'update')          as server_update,
  (select count(*) from public.payment_flags)                                    as flags_now;
