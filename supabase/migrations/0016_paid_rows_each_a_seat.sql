-- 0016: every paid sign-up row is a paid seat (backlog #110).
--
-- public.claim_seat_holds() counts a group's paid seats from the database's
-- own records before it holds a seat. It counted the paid enrollment rows
-- under one contact email once per player's name, so two children with one
-- name who each paid by card, with no invitation, were one seat to it, and a
-- full group could hold one seat too many.
--
-- This replaces the function with the same function, word for word, less
-- one word: the "distinct" in its list of paid rows. Each paid row that no
-- paid invite names is now a seat of its own. A row a paid invite names is
-- still that invite's seat, however many rows are in the name, as before.
-- The rule is the one in src/lib/paidSeats.ts, and
-- src/scripts/test-seat-holds-sql.ts holds the two to the same answer.
--
-- Nothing else changes: no table, no column, no index, no row, no policy.
-- Safe to run more than once. Until it runs, the function counts as it did
-- and the site works as before: the claim also takes the caller's count of
-- paid seats (the Sheet's, which counts every paid row) and uses the larger.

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
    select lower(trim(en.contact_email)) as e,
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
-- One row. Expected: claim_function true, counts_each_paid_row true,
-- claim_security_definer true, anon_can_claim false,
-- authenticated_can_claim false, service_role_can_claim true.
select
  f.oid is not null                                                              as claim_function,
  coalesce(position('select distinct lower(trim(en.contact_email))' in pg_get_functiondef(f.oid)) = 0
           and position('select lower(trim(en.contact_email))' in pg_get_functiondef(f.oid)) > 0, false)
                                                                                 as counts_each_paid_row,
  coalesce(f.prosecdef, false)                                                   as claim_security_definer,
  coalesce(has_function_privilege('anon', f.oid, 'execute'), false)              as anon_can_claim,
  coalesce(has_function_privilege('authenticated', f.oid, 'execute'), false)     as authenticated_can_claim,
  coalesce(has_function_privilege('service_role', f.oid, 'execute'), false)      as service_role_can_claim
from (select 1) one
left join pg_proc f
  on f.proname = 'claim_seat_holds'
 and f.pronamespace = 'public'::regnamespace;
