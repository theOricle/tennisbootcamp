-- 0019: a spot held for one child stays that child's (backlog #129).
--
-- public.claim_seat_holds() counts the invited spots that stand in a
-- payment's way, and leaves the payer's own out. It took every spot under
-- the payer's email for their own, one for each seat claimed, whoever the
-- spot was for. With one seat left and held for an invited child, a sibling
-- signed up under the same email took it, and the invited child was then
-- told the group was full. A sibling's unfinished card checkout hid the
-- invited child's spot the same way, and another family could take it.
--
-- This replaces the function with the same function, less that one rule. A
-- spot under the payer's email is now theirs only when it is for a player
-- on this payment: the account's player the invitation names, by id or by
-- the name on file, or the typed player the seat names. A spot that names
-- nobody (sent to the email alone) is theirs as before. A hold tied to no
-- invitation stands for an invited spot by the same test.
--
-- "By the name on file" follows the sign-up page's own rule. Signed out,
-- the page starts on the invited child's name and the family may edit it (a
-- middle name, an initial, a hyphen, an accent, a letter of the surname),
-- and the site takes the edited name for the invited child
-- (sameChildName, src/lib/childName.ts). So the function does too: for a
-- spot that names an account's player, a typed name that is that player's
-- name typed another way is that player. With the exact name alone, a
-- family who edited the name and had no link would be refused her last
-- seat, which the function this replaces lets through. A spot that names a
-- typed player is still that exact name's, as on the site.
-- public.same_child_name() below is that rule; it is new, reads no table,
-- and answers false if anything in it fails, so it can never stop a claim.
--
-- The answer's shape, the lock, the paid count, the $20 and the hold rows
-- are as they were (0016). The rule is the one in src/lib/seatHolds.ts
-- (planSeatClaim), and src/scripts/test-seat-claim-by-child-sql.ts holds
-- the two to the same answers, on the same rows and on the same names.
--
-- Nothing else changes: no table, no column, no index, no row, no policy.
-- Safe to run more than once. Needs 0014 (the table and the function it
-- replaces) and nothing from 0017 or 0018. Until it runs, the function
-- counts as it did and the site works as before.

-- The same child, typed another way: src/lib/childName.ts (sameChildName),
-- word for word. Each name is read as its words, accents, capitals and
-- punctuation aside. The first names must be the same word. Every other
-- word of the shorter name must be in the longer one, each word of the
-- longer used once: the same word, its initial, or (four letters and up)
-- one letter apart. A first name alone is the same child only as another
-- first name alone.
create or replace function public.same_child_name(p_on_file text, p_typed text)
returns boolean
language plpgsql immutable set search_path = public as $$
declare
  v_text  text;
  v_words text[];
  v_a     text[];
  v_b     text[];
  v_short text[];
  v_long  text[];
  v_used  boolean[];
  v_w     text;
  v_o     text;
  v_hit   integer;
  v_at    integer;
  n       integer;
  s       integer;
  l       integer;
begin
  for n in 1 .. 2 loop
    v_text := coalesce(case when n = 1 then p_on_file else p_typed end, '');
    -- Accents off (the letter and its mark apart, then the marks dropped),
    -- small letters, and everything that is no letter or digit to a space.
    v_text := lower(regexp_replace(normalize(v_text, NFKD), '[\u0300-\u036f]', '', 'g'));
    v_text := regexp_replace(v_text, '[\u0080-\u00bf\u00d7\u00f7\u2000-\u2bff\u2e00-\u2e7f\u3000-\u303f]', ' ', 'g');
    v_text := trim(regexp_replace(v_text, '[^a-z0-9\u0080-\uffff]+', ' ', 'g'));
    v_words := case when v_text = '' then '{}'::text[] else string_to_array(v_text, ' ') end;
    if n = 1 then v_a := v_words; else v_b := v_words; end if;
  end loop;

  if coalesce(cardinality(v_a), 0) = 0 or coalesce(cardinality(v_b), 0) = 0 then
    return false;
  end if;
  if v_a[1] <> v_b[1] then
    return false;
  end if;
  if cardinality(v_a) <= cardinality(v_b) then
    v_short := v_a[2:]; v_long := v_b[2:];
  else
    v_short := v_b[2:]; v_long := v_a[2:];
  end if;
  if coalesce(cardinality(v_short), 0) = 0 then
    return coalesce(cardinality(v_long), 0) = 0;
  end if;

  v_used := array_fill(false, array[cardinality(v_long)]);
  for s in 1 .. cardinality(v_short) loop
    v_w := v_short[s];
    v_hit := 0;
    for l in 1 .. cardinality(v_long) loop
      continue when v_used[l];
      v_o := v_long[l];
      if v_o = v_w
         or (length(v_w) = 1 and left(v_o, 1) = v_w)
         or (length(v_o) = 1 and left(v_w, 1) = v_o) then
        v_hit := l;
      elsif length(v_w) >= 4 and length(v_o) >= 4 and abs(length(v_w) - length(v_o)) <= 1 then
        -- One letter apart: one changed, added or dropped.
        v_at := 1;
        while v_at <= length(v_w) and v_at <= length(v_o) and substr(v_w, v_at, 1) = substr(v_o, v_at, 1) loop
          v_at := v_at + 1;
        end loop;
        if (length(v_w) = length(v_o) and substr(v_w, v_at + 1) = substr(v_o, v_at + 1))
           or (length(v_w) > length(v_o) and substr(v_w, v_at + 1) = substr(v_o, v_at))
           or (length(v_w) < length(v_o) and substr(v_w, v_at) = substr(v_o, v_at + 1)) then
          v_hit := l;
        end if;
      end if;
      exit when v_hit > 0;
    end loop;
    if v_hit = 0 then
      return false;
    end if;
    v_used[v_hit] := true;
  end loop;
  return true;
exception when others then
  -- A name it cannot read is no match: the claim goes on by the exact name.
  return false;
end;
$$;

-- Called by the server only (and by the claim function, as its owner).
revoke execute on function public.same_child_name(text, text) from public, anon, authenticated;
grant execute on function public.same_child_name(text, text) to service_role;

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
  -- and less the payer's own. A spot is the payer's own when it is the one
  -- whose link they hold, or when it is under their email and is for a
  -- player on this payment (or names nobody).
  with spots as (
    -- One per player: a second invitation to the same email and player
    -- is the same spot (and the payer's own if either link is theirs).
    -- keys: the player it names, as a seat key names a player: the
    -- account's player by id and by the name on file, a typed player by
    -- name. nobody: it was sent to the email alone. pname: the name on
    -- file of the account's player it names, for a name typed another way.
    select lower(trim(i.email)) as e,
           i.participant_id as pid,
           max(p.full_name) filter (where i.participant_id is not null) as pname,
           min(i.invited_at) as invited_at,
           min(i.id::text) as id,
           bool_or(i.id = any (coalesce(p_invite_ids, '{}'::uuid[]))) as own_id,
           (i.participant_id is null
             and bool_or(regexp_replace(trim(coalesce(i.player_name, '')), '\s+', ' ', 'g') = '')) as nobody,
           array_remove(
             array_agg(case when i.participant_id is not null then 'p:' || i.participant_id::text end)
             || array_agg('n:' || nullif(lower(regexp_replace(trim(coalesce(
                  case when i.participant_id is not null then p.full_name else i.player_name end, '')), '\s+', ' ', 'g')), '')),
             null) as keys
      from public.cohort_invites i
      left join public.participants p on p.id = i.participant_id
     where i.cohort_id = p_cohort_id
       and i.status = 'invited'
       and i.expires_at > v_now
       and not exists (
         select 1 from public.seat_holds h
          where h.invite_id = i.id and h.status = 'held' and h.expires_at > v_now
       )
     group by lower(trim(i.email)), i.participant_id
  )
  select count(*),
         count(*) filter (where o.own_id),
         count(*) filter (where o.mine and not o.own_id)
    into v_invited, v_own_id, v_own
    from (
      select g.own_id,
             (g.e = p_email and (g.nobody or g.keys && p_seat_keys
               or (g.pid is not null and exists (
                     select 1 from unnest(p_seat_keys) as sk(k)
                      where sk.k like 'n:%' and public.same_child_name(g.pname, substr(sk.k, 3)))))) as mine
        from spots g
       -- A live hold under the same email that is tied to no invitation (a
       -- card checkout) is that family's invited spot being paid for, when
       -- it is for the player the spot names (by a key, or by the name on
       -- file typed another way): it is counted as the hold, not again as
       -- the invitation. A hold for a player no invitation
       -- names stands for the email's spot that names nobody. A hold for
       -- another child stands for no spot: the invited child's stays held.
       where not exists (
               select 1 from public.seat_holds h
                where h.cohort_id = p_cohort_id and h.status = 'held' and h.expires_at > v_now
                  and h.invite_id is null and h.email = g.e
                  and not (h.email = p_email and h.seat_key = any (p_seat_keys))
                  and (h.seat_key = any (g.keys)
                       or (g.pid is not null and h.seat_key like 'n:%'
                           and public.same_child_name(g.pname, substr(h.seat_key, 3)))
                       or (g.nobody and not exists (
                             select 1 from spots s
                              where s.e = g.e and s.pid is not null
                                and (h.seat_key = any (s.keys)
                                     or (h.seat_key like 'n:%'
                                         and public.same_child_name(s.pname, substr(h.seat_key, 3)))))))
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
-- One row. Expected: claim_function true, keeps_a_childs_spot true,
-- takes_an_edited_name true, counts_each_paid_row true,
-- claim_security_definer true, anon_can_claim false,
-- authenticated_can_claim false, service_role_can_claim true,
-- same_child_function true, same_child_rule true,
-- anon_can_compare false, authenticated_can_compare false,
-- service_role_can_compare true.
select
  f.oid is not null                                                              as claim_function,
  coalesce(position('g.keys && p_seat_keys' in pg_get_functiondef(f.oid)) > 0, false)
                                                                                 as keeps_a_childs_spot,
  coalesce(position('public.same_child_name(g.pname' in pg_get_functiondef(f.oid)) > 0, false)
                                                                                 as takes_an_edited_name,
  coalesce(position('select distinct lower(trim(en.contact_email))' in pg_get_functiondef(f.oid)) = 0
           and position('select lower(trim(en.contact_email))' in pg_get_functiondef(f.oid)) > 0, false)
                                                                                 as counts_each_paid_row,
  coalesce(f.prosecdef, false)                                                   as claim_security_definer,
  coalesce(has_function_privilege('anon', f.oid, 'execute'), false)              as anon_can_claim,
  coalesce(has_function_privilege('authenticated', f.oid, 'execute'), false)     as authenticated_can_claim,
  coalesce(has_function_privilege('service_role', f.oid, 'execute'), false)      as service_role_can_claim,
  s.oid is not null                                                              as same_child_function,
  case when s.oid is null then false else
    coalesce(public.same_child_name('Ava Reyes', 'ava m. reyes-smith'), false)
    and not coalesce(public.same_child_name('Ava Reyes', 'Ben Reyes'), true)
  end                                                                            as same_child_rule,
  coalesce(has_function_privilege('anon', s.oid, 'execute'), false)              as anon_can_compare,
  coalesce(has_function_privilege('authenticated', s.oid, 'execute'), false)     as authenticated_can_compare,
  coalesce(has_function_privilege('service_role', s.oid, 'execute'), false)      as service_role_can_compare
from (select 1) one
left join pg_proc f
  on f.proname = 'claim_seat_holds'
 and f.pronamespace = 'public'::regnamespace
left join pg_proc s
  on s.proname = 'same_child_name'
 and s.pronamespace = 'public'::regnamespace;
