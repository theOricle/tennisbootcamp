-- 0017: a signed-in account reads only the groups open to the public and
-- its own (backlog #83).
--
-- 0004 let every signed-in account read every row of public.cohorts and
-- public.cohort_sessions (`using (true)`): a draft, a private (invite-only)
-- group and a cancelled one included, with their dates, price and class
-- times. This replaces those two read rules:
--
--   cohorts          a signed-in account reads a group that is open to the
--                    public (status inviting or confirmed, visibility
--                    public: the states src/lib/cohortVisibility.ts shows),
--                    or a group it holds an invitation in
--                    (cohort_invites.user_id is the account), or a group it
--                    holds an enrollment in (enrollments.user_id is the
--                    account). The two "own" checks read cohort_invites and
--                    enrollments under their own self-read rules
--                    (cohort_invites_select_own, enrollments_select_own), so
--                    an account is tied to a row exactly as those rules tie
--                    it.
--   cohort_sessions  a signed-in account reads the dated classes of a group
--                    it can read. The check reads public.cohorts under the
--                    rule above, so the two can never disagree.
--
-- The rule keeps a group open to the public readable after its first class
-- has begun, while its status still reads confirmed: the status and the
-- visibility are what the database knows, and the first class is worked out
-- by the site from the class days.
--
-- Unchanged: cohorts_admin_all and cohort_sessions_admin_all (an admin reads
-- and writes every row); signed-out visitors (the anon role has no read rule
-- of its own on either table, and a read by it ends in a permission error
-- from is_admin(), which the admin rule calls and anon may not run: no rows
-- either way, before and after); every write (the site writes with the
-- service role, which row rules do not apply to); every table, column, index
-- and row.
--
-- The site reads both tables with the service role only, so it behaves the
-- same before and after this runs.
--
-- Idempotent: each rule is dropped if it is there, then made, inside one
-- transaction. Safe to run twice.

begin;

drop policy if exists "cohorts_select_authenticated" on public.cohorts;
drop policy if exists "cohorts_select_open_or_own" on public.cohorts;
create policy "cohorts_select_open_or_own" on public.cohorts
  for select to authenticated
  using (
    (status in ('inviting', 'confirmed') and visibility = 'public')
    or exists (
      select 1 from public.cohort_invites i
      where i.cohort_id = cohorts.id and i.user_id = (select auth.uid())
    )
    or exists (
      select 1 from public.enrollments e
      where e.cohort_id = cohorts.id and e.user_id = (select auth.uid())
    )
  );

drop policy if exists "cohort_sessions_select_authenticated" on public.cohort_sessions;
drop policy if exists "cohort_sessions_select_open_or_own" on public.cohort_sessions;
create policy "cohort_sessions_select_open_or_own" on public.cohort_sessions
  for select to authenticated
  using (
    exists (select 1 from public.cohorts c where c.id = cohort_sessions.cohort_id)
  );

commit;

-- verify:
-- One row. Expected: cohorts_rule true, sessions_rule true,
-- old_read_all_rules 0, admin_rules 2, cohorts_rls_on true,
-- sessions_rls_on true, anon_rules 0.
select
  exists (select 1 from pg_policies
           where schemaname = 'public' and tablename = 'cohorts'
             and policyname = 'cohorts_select_open_or_own' and cmd = 'SELECT'
             and roles = '{authenticated}'
             and qual ilike '%inviting%' and qual ilike '%cohort_invites%' and qual ilike '%enrollments%')
                                                                                 as cohorts_rule,
  exists (select 1 from pg_policies
           where schemaname = 'public' and tablename = 'cohort_sessions'
             and policyname = 'cohort_sessions_select_open_or_own' and cmd = 'SELECT'
             and roles = '{authenticated}' and qual ilike '%cohorts%')           as sessions_rule,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename in ('cohorts', 'cohort_sessions')
      and (policyname in ('cohorts_select_authenticated', 'cohort_sessions_select_authenticated')
           or coalesce(qual, '') = 'true'))                                      as old_read_all_rules,
  (select count(*) from pg_policies
    where schemaname = 'public'
      and policyname in ('cohorts_admin_all', 'cohort_sessions_admin_all'))      as admin_rules,
  (select relrowsecurity from pg_class where oid = 'public.cohorts'::regclass)   as cohorts_rls_on,
  (select relrowsecurity from pg_class where oid = 'public.cohort_sessions'::regclass)
                                                                                 as sessions_rls_on,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename in ('cohorts', 'cohort_sessions')
      and 'anon' = any (roles))                                                  as anon_rules;
