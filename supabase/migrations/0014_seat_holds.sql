-- 0014: a seat held while a person pays, and the player's name on a seat
-- (backlog #87).
--
-- 1. public.seat_holds: one row per seat a person has started to pay for, by
--    card checkout or by "I've sent the e-transfer". A hold counts against the
--    group's seats while its status is 'held' and its time has not run out.
--    It moves to 'paid' when the payment lands and to 'released' when the
--    time runs out or the payment is a test. A hold can also carry the
--    assessment booking whose $20 it takes off, so two open checkouts cannot
--    both use the same $20.
-- 2. public.claim_seat_holds(): the one place a hold is taken. It runs under
--    a lock for the group, so two people at the last seat are answered one
--    after the other: the first gets the hold, the second gets none. Inside
--    the lock it also counts the group's paid seats from the database's own
--    records, and the invitations still inside their hold.
-- 3. cohort_invites.player_name: the player a seat is for, kept apart from
--    payment_note, which the coach's "Mark paid" note replaces.
--
-- Additive and idempotent: create ... if not exists, add column if not
-- exists, create or replace function. No existing row, column or policy is
-- changed. Safe to run twice.
--
-- Until this runs the site behaves as before: no seat is held, the seat count
-- is capacity minus paid rows, and the e-transfer step matches rows as it did.
-- The code reads a missing table, function or column as "not set up yet".

create table if not exists public.seat_holds (
  id                 uuid primary key default gen_random_uuid(),
  cohort_id          text not null references public.cohorts(id) on delete cascade,
  -- The contact email the payment carries, lowercased.
  email              text not null,
  -- Which player the seat is for: 'p:<participant id>' or 'n:<name, lowercased>'.
  seat_key           text not null,
  kind               text not null check (kind in ('card', 'etransfer')),
  status             text not null default 'held' check (status in ('held', 'paid', 'released')),
  expires_at         timestamptz not null,
  paid_at            timestamptz,
  -- The assessment booking whose $20 this seat's price takes off, if any.
  credit_booking_id  uuid,
  -- The e-transfer invite this seat waits on, once it is known.
  invite_id          uuid,
  created_at         timestamptz not null default now()
);

-- One live hold per player in a group, and one live hold per $20.
create unique index if not exists seat_holds_live_seat
  on public.seat_holds (cohort_id, email, seat_key) where status = 'held';
create unique index if not exists seat_holds_live_credit
  on public.seat_holds (credit_booking_id) where status = 'held' and credit_booking_id is not null;
create index if not exists seat_holds_cohort_status on public.seat_holds (cohort_id, status);
create index if not exists seat_holds_invite on public.seat_holds (invite_id) where invite_id is not null;

-- Server only: row level security on, and no policy. The service-role client
-- (the payment routes, the webhook, the coach's pages) is the only reader and
-- writer; a browser session reads and writes nothing here.
alter table public.seat_holds enable row level security;
revoke all on table public.seat_holds from anon, authenticated;

alter table public.cohort_invites add column if not exists player_name text;

-- Take a hold for each seat of one payment, or none at all.
--
--   p_paid      the group's paid seats, as the caller counted them; the
--               function counts them again from the paid invites and paid
--               enrollment rows, inside the lock, and goes by the larger
--   p_capacity  the group's most players
--   p_seat_keys one entry per player; p_credit_ids the $20 each one takes off
--               (null for none), in the same order
--
-- Answers {"held": false, "by": "invite" | "payment"} when the seats do not
-- fit ("invite": an invited player's held spot is in the way), and otherwise
-- {"held": true, "seats": [{"key", "id", "credit"}]}. "credit" is null when
-- the $20 asked for is already reserved by another open payment. A person's
-- own hold that is renewed keeps the $20 it had reserved when the renewal
-- names none.
--
-- Counted against the group:
--   - its paid seats (above);
--   - every other live hold, and every hold paid in the last minute (so a
--     payment that is landing right now cannot be missed between its two
--     records). A person's own live hold for the same player is renewed,
--     never counted twice;
--   - the invitations still inside their hold (status 'invited', not yet
--     expired) that no live hold is tied to: an invited player is told the
--     spot is held, so nobody else's hold may take it. One per player (a
--     second invitation to the same email and player is the same spot),
--     earliest first, and only as many as there are seats free of paid and
--     paying players: invitations sent beyond the free seats hold nothing,
--     so they can never lock the earlier invited players out. The payer's
--     own invitation is left out: the one whose link they hold
--     (p_invite_ids), whatever email they type, and any under their own
--     email, one for each other seat claimed.
--
-- The first player's hold is tied to the invitation whose link the payer
-- holds (p_invite_ids[1]) as it is taken, so from that moment the spot is
-- counted once, as the hold, by every other claim.
--
-- A paid seat, by contact email (the rule of src/lib/paidSeats.ts): each
-- paid invite that names a player (two that name the same player are two
-- seats: two children with one name); each paid enrollment row, one per
-- player's name, that no such invite names; each paid invite that names
-- nobody and was marked paid by e-transfer (the coach's mark on it moves no
-- row, so it is a seat of its own); and each other paid invite that names
-- nobody, beyond those rows.
create or replace function public.claim_seat_holds(
  p_cohort_id   text,
  p_email       text,
  p_kind        text,
  p_seat_keys   text[],
  p_credit_ids  uuid[],
  p_capacity    integer,
  p_paid        integer,
  p_expires_at  timestamptz,
  p_invite_ids  uuid[] default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_now     timestamptz := clock_timestamp();
  v_want    integer := coalesce(cardinality(p_seat_keys), 0);
  v_others  integer;
  v_db_paid integer;
  v_invited integer;
  v_own     integer;
  v_own_id  integer;
  v_paid    integer;
  v_credit  uuid;
  v_invite  uuid;
  v_id      uuid;
  v_seats   jsonb := '[]'::jsonb;
  i         integer;
begin
  if v_want = 0 then
    return jsonb_build_object('held', false, 'by', 'payment');
  end if;

  -- One claim at a time for a group.
  perform pg_advisory_xact_lock(hashtextextended('seat_holds:' || p_cohort_id, 0));

  -- Time ran out: those seats, and any $20 they reserved, are free again.
  update public.seat_holds h
     set status = 'released'
   where h.status = 'held'
     and h.expires_at <= v_now
     and (h.cohort_id = p_cohort_id
          or (p_credit_ids is not null and h.credit_booking_id = any (p_credit_ids)));

  select count(*) into v_others
    from public.seat_holds h
   where h.cohort_id = p_cohort_id
     and (
       (h.status = 'held' and not (h.email = p_email and h.seat_key = any (p_seat_keys)))
       or (h.status = 'paid' and h.paid_at > v_now - interval '60 seconds')
     );

  -- The paid seats, from the database's own records.
  with inv as (
    select lower(trim(i.email)) as e,
           nullif(lower(regexp_replace(trim(coalesce(p.full_name, i.player_name, '')), '\s+', ' ', 'g')), '') as n,
           i.payment_method as m
      from public.cohort_invites i
      left join public.participants p on p.id = i.participant_id
     where i.cohort_id = p_cohort_id and i.status = 'paid'
  ),
  rws as (
    select distinct lower(trim(en.contact_email)) as e,
           lower(regexp_replace(trim(coalesce(en.participant_name, '')), '\s+', ' ', 'g')) as n
      from public.enrollments en
     where en.cohort_id = p_cohort_id and en.status = 'paid'
       and coalesce(trim(en.contact_email), '') <> ''
  ),
  named as (select e, n, count(*) as k from inv where n is not null group by e, n),
  emails as (select e from inv union select e from rws)
  select coalesce(sum(
           (select coalesce(sum(a.k), 0) from named a where a.e = k.e)
           + (select count(*) from rws r where r.e = k.e
                 and not exists (select 1 from named a where a.e = r.e and a.n = r.n))
           + (select count(*) from inv i where i.e = k.e and i.n is null and i.m = 'etransfer')
           + greatest(
               (select count(*) from inv i where i.e = k.e and i.n is null and i.m is distinct from 'etransfer')
               - (select count(*) from rws r where r.e = k.e
                     and not exists (select 1 from named a where a.e = r.e and a.n = r.n)),
               0)
         ), 0)::integer
    into v_db_paid
    from emails k;

  v_paid := greatest(p_paid, v_db_paid, 0);

  -- The invitations still inside their hold: one per player, earliest
  -- first, only as many as there are seats free of paid and paying players,
  -- and less the payer's own.
  select count(*),
         count(*) filter (where o.own_id),
         count(*) filter (where o.own_email and not o.own_id)
    into v_invited, v_own_id, v_own
    from (
      select g.own_id, g.e = p_email as own_email
        from (
          -- One per player: a second invitation to the same email and player
          -- is the same spot (and the payer's own if either link is theirs).
          select lower(trim(i.email)) as e,
                 min(i.invited_at) as invited_at,
                 min(i.id::text) as id,
                 bool_or(i.id = any (coalesce(p_invite_ids, '{}'::uuid[]))) as own_id,
                 row_number() over (partition by lower(trim(i.email)) order by min(i.invited_at), min(i.id::text)) as nth
            from public.cohort_invites i
           where i.cohort_id = p_cohort_id
             and i.status = 'invited'
             and i.expires_at > v_now
             and not exists (
               select 1 from public.seat_holds h
                where h.invite_id = i.id and h.status = 'held' and h.expires_at > v_now
             )
           group by lower(trim(i.email)), i.participant_id
        ) g
       -- A live hold under the same email that is tied to no invitation (a
       -- card checkout) is that family's invited spot being paid for: it is
       -- counted as the hold, not again as the invitation.
       where g.nth > (
               select count(*) from public.seat_holds h
                where h.cohort_id = p_cohort_id and h.status = 'held' and h.expires_at > v_now
                  and h.invite_id is null and h.email = g.e
                  and not (h.email = p_email and h.seat_key = any (p_seat_keys))
             )
       order by g.invited_at, g.id
       limit greatest(p_capacity - v_paid - v_others, 0)
    ) o;
  v_invited := v_invited - v_own_id - least(v_own, greatest(v_want - v_own_id, 0));

  if v_paid + v_others + v_invited + v_want > p_capacity then
    return jsonb_build_object('held', false, 'by', case when v_invited > 0 then 'invite' else 'payment' end);
  end if;

  for i in 1 .. v_want loop
    v_credit := case when p_credit_ids is null then null else p_credit_ids[i] end;
    if v_credit is not null and exists (
      select 1 from public.seat_holds h
       where h.status = 'held'
         and h.credit_booking_id = v_credit
         and not (h.cohort_id = p_cohort_id and h.email = p_email and h.seat_key = p_seat_keys[i])
    ) then
      v_credit := null;
    end if;

    -- The invitation whose link the payer holds is tied to the first
    -- player's hold here, inside the claim (backlog #108). Before, the
    -- payment route tied it in a second write after the claim: until that
    -- write landed (or if it failed) the spot was counted twice, as the hold
    -- and as the invitation, and the next invited player could be refused.
    v_invite := case when i = 1 and p_invite_ids is not null then p_invite_ids[1] else null end;

    begin
      insert into public.seat_holds as h (cohort_id, email, seat_key, kind, status, expires_at, credit_booking_id, invite_id)
      values (p_cohort_id, p_email, p_seat_keys[i], p_kind, 'held', p_expires_at, v_credit, v_invite)
      on conflict (cohort_id, email, seat_key) where status = 'held'
      do update set kind = excluded.kind,
                    expires_at = excluded.expires_at,
                    invite_id = coalesce(excluded.invite_id, h.invite_id),
                    -- A renewal that names no $20 keeps the one the hold
                    -- already reserved: "I've sent the e-transfer" chosen a
                    -- second time must not free the family's $20 for another
                    -- open payment to take (backlog #108).
                    credit_booking_id = coalesce(excluded.credit_booking_id, h.credit_booking_id)
      returning h.id into v_id;
    exception when unique_violation then
      -- The $20 was reserved by a payment in another group at this moment:
      -- the seat is still held, without it.
      v_credit := null;
      insert into public.seat_holds as h (cohort_id, email, seat_key, kind, status, expires_at, credit_booking_id, invite_id)
      values (p_cohort_id, p_email, p_seat_keys[i], p_kind, 'held', p_expires_at, null, v_invite)
      on conflict (cohort_id, email, seat_key) where status = 'held'
      do update set kind = excluded.kind,
                    expires_at = excluded.expires_at,
                    invite_id = coalesce(excluded.invite_id, h.invite_id)
      returning h.id into v_id;
    end;

    v_seats := v_seats || jsonb_build_object('key', p_seat_keys[i], 'id', v_id, 'credit', v_credit);
  end loop;

  return jsonb_build_object('held', true, 'seats', v_seats);
end;
$$;

-- Called by the server only.
revoke execute on function public.claim_seat_holds(text, text, text, text[], uuid[], integer, integer, timestamptz, uuid[])
  from public, anon, authenticated;
grant execute on function public.claim_seat_holds(text, text, text, text[], uuid[], integer, integer, timestamptz, uuid[])
  to service_role;

-- verify:
-- One row. Expected: table_exists true, rls_on true, policies 0,
-- live_seat_index true, live_credit_index true, player_name_column true,
-- claim_function true, claim_security_definer true, anon_can_claim false,
-- authenticated_can_claim false, service_role_can_claim true.
-- holds_now is the number of rows in the new table: 0 right after the first
-- run.
select
  to_regclass('public.seat_holds') is not null                                   as table_exists,
  coalesce((select c.relrowsecurity from pg_class c
             where c.oid = to_regclass('public.seat_holds')), false)             as rls_on,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'seat_holds')                    as policies,
  to_regclass('public.seat_holds_live_seat') is not null                         as live_seat_index,
  to_regclass('public.seat_holds_live_credit') is not null                       as live_credit_index,
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'cohort_invites'
             and column_name = 'player_name')                                    as player_name_column,
  f.oid is not null                                                              as claim_function,
  coalesce(f.prosecdef, false)                                                   as claim_security_definer,
  coalesce(has_function_privilege('anon', f.oid, 'execute'), false)              as anon_can_claim,
  coalesce(has_function_privilege('authenticated', f.oid, 'execute'), false)     as authenticated_can_claim,
  coalesce(has_function_privilege('service_role', f.oid, 'execute'), false)      as service_role_can_claim,
  (select count(*) from public.seat_holds)                                       as holds_now
from (select 1) one
left join pg_proc f
  on f.proname = 'claim_seat_holds'
 and f.pronamespace = 'public'::regnamespace;
