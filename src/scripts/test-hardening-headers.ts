// Run from project root: npx tsx src/scripts/test-hardening-headers.ts
//
// Backlog #83, the first half: the security headers, sign-in links kept out
// of the log, the read rule on groups (migration 0017, run here on a real
// Postgres inside this process, PGlite, and nowhere else), every admin field
// checked on the server, and a web address refused as a name.
//
// Exits non-zero on any failure.

import "./stub-server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import nextConfig, {
  CONTENT_SECURITY_POLICY,
  HSTS,
  SECURITY_HEADERS,
  contentSecurityPolicy,
  contentSecurityPolicyDirectives,
} from "../../next.config";
import {
  FIELD_MESSAGES,
  nameHasWebAddress,
  nameRefusal,
  nameTooLong,
  namesRefusal,
  requiredError,
  signupTypedNames,
} from "../lib/formValidation";
import { decideIntake, sanitizeIntakeBody } from "../lib/intakeGuard";
import { FILL_TIME_FIELD, HONEYPOT_FIELD, MIN_FILL_TIME_MS, stripBotFields } from "../lib/botCheck";
import { PARTICIPANT_NAME_MAX, unreadablePlayers } from "../lib/participantInput";
import { withoutAddresses } from "../lib/emailResult";
import { householdIssues, householdFieldIds } from "../components/participants/WhoIsThisFor";
import {
  ADMIN_LIMITS,
  CAPACITY_ORDER_LINE,
  CAPACITY_OVER_LINE,
  CARD_PRICE_LINE,
  PAYMENT_MODE_LINE,
  adminId,
  assessmentBlockRefusal,
  blockTimesRefusal,
  cohortUpdatePatch,
  isCalendarDate,
  assessmentCompleteRefusal,
  assessmentRequestRefusal,
  cohortActionRefusal,
  cohortCreateRefusal,
  cohortUpdateRefusal,
  playerUpdateRefusal,
} from "../lib/adminInput";
import { GROUP_MAX_PLAYERS } from "../content/programs";
import { CARD_MINIMUM_CENTS } from "../lib/enrollGate";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
/** A file's code with its comments taken out. */
const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

async function main() {
  // ── 1. The Content-Security-Policy ─────────────────────────────────────────
  console.log("1. The Content-Security-Policy");
  {
    const SUPA = "https://abcdefgh.supabase.co";
    const live = contentSecurityPolicyDirectives({ supabaseUrl: `${SUPA}/`, gaId: "G-TEST" });
    const bare = contentSecurityPolicyDirectives({});
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

    check("everything not named comes from the site only", same(live["default-src"], ["'self'"]));
    check("scripts: the site, Next's inline scripts and the analytics library, nothing else", same(live["script-src"], ["'self'", "'unsafe-inline'", "https://www.googletagmanager.com"]), live["script-src"]);
    check("…no eval in a build", !contentSecurityPolicy({ supabaseUrl: SUPA, gaId: "G-TEST" }).includes("unsafe-eval"));
    check("…eval and the reload socket in next dev only", contentSecurityPolicyDirectives({ dev: true })["script-src"].includes("'unsafe-eval'") && contentSecurityPolicyDirectives({ dev: true })["connect-src"].includes("ws:") && !bare["connect-src"].includes("ws:"));
    check("no nonce, so static pages stay static", !/nonce-/.test(CONTENT_SECURITY_POLICY) && !/nonce/i.test(code("next.config.ts")) && !/strict-dynamic/.test(CONTENT_SECURITY_POLICY));
    check("connect: the site, the Supabase project and the analytics endpoints", same(live["connect-src"], ["'self'", SUPA, "https://*.google-analytics.com", "https://*.analytics.google.com", "https://*.googletagmanager.com"]), live["connect-src"]);
    check("…the Supabase project is read from the build's setting, never typed in", !/supabase\.co/.test(code("next.config.ts")) && code("next.config.ts").includes("supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,"));
    check("…as an origin only: a path, a missing value or a non-URL adds nothing", same(bare["connect-src"], ["'self'"]) && same(contentSecurityPolicyDirectives({ supabaseUrl: "not a url" })["connect-src"], ["'self'"]) && same(contentSecurityPolicyDirectives({ supabaseUrl: "javascript:alert(1)" })["connect-src"], ["'self'"]) && same(contentSecurityPolicyDirectives({ supabaseUrl: `${SUPA}/rest/v1; script-src *` })["connect-src"], ["'self'", SUPA]));
    check("…with no analytics id, no analytics host is allowed anywhere", !/google/.test(contentSecurityPolicy({ supabaseUrl: SUPA })) && !/google/.test(contentSecurityPolicy({ supabaseUrl: SUPA, gaId: "  " })));
    check("the analytics script the layout loads is the host the policy allows", read("src/app/layout.tsx").includes("src={`https://www.googletagmanager.com/gtag/js?id="));
    check("images: the site, data: and blob:, and the analytics pixel", same(live["img-src"], ["'self'", "data:", "blob:", "https://*.google-analytics.com", "https://*.googletagmanager.com"]) && same(bare["img-src"], ["'self'", "data:", "blob:"]));
    check("styles: the site and inline styles; fonts: the site", same(live["style-src"], ["'self'", "'unsafe-inline'"]) && same(live["font-src"], ["'self'"]));
    check("…the font is served by the site (next/font), and no page links a font host", read("src/app/layout.tsx").includes('from "next/font/google"') && !/fonts\.(googleapis|gstatic)\.com/.test(read("src/app/layout.tsx")));
    check("nobody frames the site, no <base> elsewhere, no plugins, forms post to the site", same(live["frame-ancestors"], ["'none'"]) && same(live["base-uri"], ["'self'"]) && same(live["object-src"], ["'none'"]) && same(live["form-action"], ["'self'"]));
    check("no wildcard source and no plain http: or https: scheme source", Object.values(live).flat().every((s) => s !== "*" && s !== "https:" && s !== "http:"));
    const preview = contentSecurityPolicyDirectives({ supabaseUrl: SUPA, vercelPreview: true });
    check("Vercel's preview toolbar is allowed on a preview deployment only", preview["script-src"].includes("https://vercel.live") && same(preview["frame-src"], ["https://vercel.live"]) && !/vercel/.test(contentSecurityPolicy({ supabaseUrl: SUPA, gaId: "G-TEST" })) && live["frame-src"] === undefined);
    check("…read from the deployment's own setting", code("next.config.ts").includes('vercelPreview: process.env.VERCEL_ENV === "preview",') && code("next.config.ts").includes('dev: process.env.NODE_ENV === "development",'));
    check("one line, directive then sources, split by semicolons", contentSecurityPolicy({}) === "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'", contentSecurityPolicy({}));

    // Card checkout leaves by navigation, never by a form or a fetch, so the
    // policy needs no payment host.
    const wizard = read("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    const booking = read("src/app/assessment/book/page.tsx");
    check("card checkout and the assessment payment leave by navigation, not by a form post", wizard.includes("window.location.href = sessionUrl;") && booking.includes("window.location.assign(data.url);"));

    const headers = await nextConfig.headers!();
    const everywhere = headers.find((h) => h.source === "/:path*");
    const sent = (key: string) => everywhere?.headers.find((h) => h.key === key)?.value;
    check("sent on every route, enforced", sent("Content-Security-Policy") === CONTENT_SECURITY_POLICY && CONTENT_SECURITY_POLICY.startsWith("default-src 'self'; "));
    check("…never report-only", !headers.some((h) => h.headers.some((x) => /report-only/i.test(x.key))) && !/Report-Only/i.test(code("next.config.ts")));
    check("the headers that were there are still there", ["Referrer-Policy", "X-Frame-Options", "X-Content-Type-Options", "Permissions-Policy"].every((k) => sent(k) === SECURITY_HEADERS.find((h) => h.key === k)?.value) && sent("X-Frame-Options") === "DENY");
    check("the comment about Next's advisory check sits above the setting", read("next.config.ts").includes("  // Also turns off Next's own advisory check in dev and build; CI's npm audit covers high and critical.\n  experimental: { agentUpgrade: false },"));

    // ── 2. HSTS ──────────────────────────────────────────────────────────────
    console.log("\n2. HSTS");
    check("two years, subdomains included, no preload", HSTS === "max-age=63072000; includeSubDomains" && sent("Strict-Transport-Security") === HSTS && !/preload/.test(HSTS));
  }

  // ── 3. Sign-in links stay out of the log ───────────────────────────────────
  console.log("\n3. Sign-in links stay out of the log");
  {
    const saved = { key: process.env.RESEND_API_KEY, log: console.log, warn: console.warn, error: console.error, info: console.info };
    delete process.env.RESEND_API_KEY;
    const lines: string[] = [];
    const capture = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    console.log = console.warn = console.error = console.info = capture;
    const LINK = "https://tennisbootcamp.ca/auth/callback?token_hash=SECRETHASH123&type=magiclink";
    const INVITE = "https://tennisbootcamp.ca/enroll/c1?invite=SECRETINVITETOKEN";
    const TO = "sam.reyes@example.com";
    let threw: unknown = null;
    try {
      const email = await import("../lib/email");
      await email.sendLinkEmail(TO, "Your sign-in link", LINK, "Sign in");
      await email.sendAccountSetupEmail({
        to: TO,
        playerNames: ["Leo Reyes"],
        group: { name: "Beginner Junior Bootcamp", days: "Saturdays 12–1pm", dates: "Jan 16 – Feb 20" },
        paid: true,
        link: LINK,
      } as unknown as Parameters<typeof email.sendAccountSetupEmail>[0]);
      await email.sendCohortInviteEmail({
        to: TO,
        enrollUrl: INVITE,
        participantName: "Leo",
        group: { name: "Beginner Junior Bootcamp", days: "Saturdays 12–1pm", dates: "Jan 16 – Feb 20" },
        tierNames: [],
      } as unknown as Parameters<typeof email.sendCohortInviteEmail>[0]);
    } catch (err) {
      threw = err;
    } finally {
      Object.assign(console, { log: saved.log, warn: saved.warn, error: saved.error, info: saved.info });
      if (saved.key !== undefined) process.env.RESEND_API_KEY = saved.key;
    }
    const all = lines.join("\n");
    check("with no email key, each of the three is skipped without an error", threw === null && lines.length === 3, threw instanceof Error ? threw.message : lines);
    check("the log says an email was skipped", lines.every((l) => /^\[STUB EMAIL — set RESEND_API_KEY\] An? [a-z ]+ email was skipped\.$/.test(l)), lines);
    check("…with no link, no token and no address", !/https?:|SECRET|token|invite=|@|example\.com|Reyes|Leo/i.test(all), all);

    const src = code("src/lib/email.ts");
    const calls = src.match(/console\.(log|warn|error|info|debug)\([\s\S]*?\);/g) ?? [];
    check("no log call in the email module carries a sign-in link, an enroll link or a token", calls.length > 5 && calls.every((c) => !/\b(link|enrollUrl|cardUrl|token|code|otp)\b/i.test(c.replace(/"[^"]*"/g, '""'))), calls.filter((c) => /\b(link|enrollUrl|cardUrl|token)\b/i.test(c.replace(/"[^"]*"/g, '""'))));
    const everyFile = ["src/app/api/auth/sign-in-link/route.ts", "src/app/api/auth/reset-password/route.ts", "src/lib/supabase/enrollmentActions.ts", "src/lib/intakeAccount.ts", "src/app/auth/callback/route.ts"];
    check("…nor does a route that makes one log it", everyFile.every((f) => (code(f).match(/console\.(log|warn|error|info|debug)\([\s\S]*?\);/g) ?? []).every((c) => !/action_link|hashed_token|properties|\$\{[^}]*(link|token|url)[^}]*\}/i.test(c))));
  }

  // ── 4. Migration 0017 ──────────────────────────────────────────────────────
  console.log("\n4. Migration 0017: a signed-in account reads open groups and its own");
  {
    const sql = read("supabase/migrations/0017_cohorts_read_open_or_own.sql");
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const OUTSIDER = uuid(1), INVITED = uuid(2), ENROLLED = uuid(3), ADMIN = uuid(4), EMAIL_ONLY = uuid(5);

    const db = new PGlite();
    // What 0004 builds on: Supabase's roles and auth.uid(), the profiles
    // table and is_admin() as 0002 made it, and 0001's enrollments with its
    // own-rows read rule. Then 0004 itself, whole.
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create table public.profiles (id uuid primary key, role text);
      alter table public.profiles enable row level security;
      create function public.is_admin() returns boolean language sql security definer stable set search_path = public as $$
        select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'admin');
      $$;
      revoke execute on function public.is_admin() from public, anon;
      grant execute on function public.is_admin() to authenticated;
      create table public.enrollments (
        id uuid primary key default gen_random_uuid(),
        user_id uuid references auth.users,
        cohort_id text not null,
        status text default 'pending'
      );
      alter table public.enrollments enable row level security;
      create policy "enrollments_select_own" on public.enrollments for select using ((select auth.uid()) = user_id);
    `);
    await db.exec(read("supabase/migrations/0004_cohorts_admin.sql"));
    await db.exec(`
      grant usage on schema public, auth to anon, authenticated, service_role;
      grant select, insert, update, delete on all tables in schema public to anon, authenticated;
      delete from public.cohorts;
      insert into auth.users (id) values ('${OUTSIDER}'), ('${INVITED}'), ('${ENROLLED}'), ('${ADMIN}'), ('${EMAIL_ONLY}');
      insert into public.profiles (id, role) values ('${ADMIN}', 'admin'), ('${OUTSIDER}', 'player');
    `);
    const cohort = (id: string, status: string, visibility: string) =>
      `insert into public.cohorts (id, program_id, label, start_date, weeks, sessions, price_cents, capacity_max, visibility, status)
       values ('${id}', 'bootcamps', '${id}', '2027-01-16', 6, '[]'::jsonb, 21000, 8, '${visibility}', '${status}');
       insert into public.cohort_sessions (cohort_id, session_date, start_time, end_time) values ('${id}', '2027-01-16', '12:00', '13:00');`;
    await db.exec(
      cohort("open-confirmed", "confirmed", "public") +
        cohort("open-inviting", "inviting", "public") +
        cohort("draft-public", "draft", "public") +
        cohort("cancelled-public", "cancelled", "public") +
        cohort("invite-only", "inviting", "private") +
        cohort("invite-only-2", "confirmed", "private") +
        cohort("enrolled-draft", "draft", "private") +
        cohort("running-private", "running", "private")
    );
    await db.exec(`
      insert into public.cohort_invites (cohort_id, email, user_id, token, expires_at) values
        ('invite-only', 'invited@example.com', '${INVITED}', 't1', '2099-01-01'),
        ('invite-only-2', 'emailonly@example.com', null, 't2', '2099-01-01');
      insert into public.enrollments (user_id, cohort_id, status) values
        ('${ENROLLED}', 'enrolled-draft', 'paid'),
        ('${ENROLLED}', 'running-private', 'paid'),
        (null, 'invite-only-2', 'pending');
    `);
    const ALL = ["cancelled-public", "draft-public", "enrolled-draft", "invite-only", "invite-only-2", "open-confirmed", "open-inviting", "running-private"];
    const OPEN = ["open-confirmed", "open-inviting"];

    /** The ids a role reads from a table, or the error it gets. */
    async function reads(role: "anon" | "authenticated", uid: string | null, table: "cohorts" | "cohort_sessions"): Promise<string> {
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
      await db.exec(`set role ${role}`);
      try {
        const column = table === "cohorts" ? "id" : "cohort_id";
        const { rows } = await db.query<{ id: string }>(`select ${column} as id from public.${table} order by 1`);
        return rows.map((r) => r.id).join(",");
      } catch (err) {
        return `error: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        await db.exec("reset role");
      }
    }
    const both = async (role: "anon" | "authenticated", uid: string | null) => [await reads(role, uid, "cohorts"), await reads(role, uid, "cohort_sessions")];

    const before = { outsider: await both("authenticated", OUTSIDER), anon: await both("anon", null) };
    check("before it runs, any signed-in account reads every group and its classes (what this closes)", before.outsider[0] === ALL.join(",") && before.outsider[1] === ALL.join(","), before.outsider);

    let ran: unknown = null;
    try {
      await db.exec(sql);
      await db.exec(sql);
    } catch (err) {
      ran = err instanceof Error ? err.message : err;
    }
    check("it runs, and runs again", ran === null, ran);
    const verify = sql.split("-- verify:")[1].replace(/^--.*$/gm, "");
    const [v] = (await db.query<Record<string, unknown>>(verify)).rows;
    check("its verify block reads as the file says it should", v.cohorts_rule === true && v.sessions_rule === true && Number(v.old_read_all_rules) === 0 && Number(v.admin_rules) === 2 && v.cohorts_rls_on === true && v.sessions_rls_on === true && Number(v.anon_rules) === 0, v);
    const policies = (await db.query<{ policyname: string }>("select policyname from pg_policies where tablename in ('cohorts','cohort_sessions') order by 1")).rows.map((r) => r.policyname);
    check("two read rules and the two admin rules, and nothing else, after two runs", policies.join() === "cohort_sessions_admin_all,cohort_sessions_select_open_or_own,cohorts_admin_all,cohorts_select_open_or_own", policies);

    const outsider = await both("authenticated", OUTSIDER);
    check("an outsider reads the groups open to the public, and no draft, cancelled or invite-only group", outsider[0] === OPEN.join(","), outsider[0]);
    check("…and only those groups' classes", outsider[1] === OPEN.join(","), outsider[1]);
    const invited = await both("authenticated", INVITED);
    check("an invited account also reads the group it is invited to, and its classes", invited[0] === ["invite-only", ...OPEN].join(",") && invited[1] === invited[0], invited);
    const enrolled = await both("authenticated", ENROLLED);
    check("an enrolled account also reads the groups it is enrolled in, a draft and a running one, and their classes", enrolled[0] === ["enrolled-draft", ...OPEN, "running-private"].join(",") && enrolled[1] === enrolled[0], enrolled);
    const emailOnly = await both("authenticated", EMAIL_ONLY);
    check("an invitation or a row tied to no account opens nothing, as the own-rows rules read them", emailOnly[0] === OPEN.join(",") && emailOnly[1] === OPEN.join(","), emailOnly);
    const admin = await both("authenticated", ADMIN);
    check("an admin reads every group and every class", admin[0] === ALL.join(",") && admin[1] === ALL.join(","), admin);
    const anon = await both("anon", null);
    check("signed-out reads are unchanged, and read no group", anon[0] === before.anon[0] && anon[1] === before.anon[1] && !ALL.some((id) => anon[0].includes(id) || anon[1].includes(id)), { before: before.anon, after: anon });

    // Writes are as they were: no rule lets a player write.
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OUTSIDER]);
    await db.exec("set role authenticated");
    const touched = (await db.query("update public.cohorts set label = 'x' returning id")).rows.length;
    let inserted = false;
    try {
      await db.exec("insert into public.cohort_sessions (cohort_id, session_date, start_time, end_time) values ('open-confirmed', '2027-02-01', '09:00', '10:00')");
      inserted = true;
    } catch {
      inserted = false;
    }
    await db.exec("reset role");
    check("a signed-in player still writes nothing", touched === 0 && !inserted, { touched, inserted });

    check("the file drops the two read-all rules and leaves the admin rules alone", sql.includes('drop policy if exists "cohorts_select_authenticated" on public.cohorts;') && sql.includes('drop policy if exists "cohort_sessions_select_authenticated" on public.cohort_sessions;') && !/drop policy[^;]*admin_all/.test(sql) && !/\b(drop table|alter table|delete from|truncate|update public)\b/i.test(sql.replace(/^--.*$/gm, "")));
    check("the open states are the ones the site shows", /RENDERABLE_DB_STATUS[\s\S]*?"inviting",\s*"confirmed",\s*\]/.test(read("src/lib/cohortVisibility.ts")) && sql.includes("status in ('inviting', 'confirmed') and visibility = 'public'"));

    // The site reads both tables with the service role only, so the rule
    // changes nothing it shows: no file that makes a signed-in user's client
    // reads either table.
    const { readdirSync, statSync } = await import("node:fs");
    const walk = (dir: string): string[] =>
      readdirSync(join(ROOT, dir)).flatMap((name) => {
        const path = `${dir}/${name}`;
        return statSync(join(ROOT, path)).isDirectory() ? (path === "src/scripts" ? [] : walk(path)) : /\.tsx?$/.test(name) ? [path] : [];
      });
    const files = walk("src");
    const userClient = files.filter((f) => /@\/lib\/supabase\/(server|browser)"/.test(read(f)));
    const groupReads = files.filter((f) => /\.from\(\s*["'`]cohort(s|_sessions)["'`]\s*\)|cohorts\s*\(|cohort_sessions\s*\(|cohorts!/.test(code(f).replace(/(function|const|async)\s+\w*[cC]ohorts?\w*\s*\(/g, "").replace(/\w+[cC]ohorts\(/g, "")));
    check("some files read the two tables, and some files use a signed-in user's client", groupReads.length >= 4 && userClient.length >= 10, { groupReads, userClient: userClient.length });
    check("…and no file does both: every read of a group is a server read with the service role", groupReads.every((f) => !userClient.includes(f)), groupReads.filter((f) => userClient.includes(f)));
    check("…each such file makes its client with the service role", groupReads.every((f) => /createServiceClient/.test(read(f))), groupReads.filter((f) => !/createServiceClient/.test(read(f))));
    await db.close();
  }

  // ── 5. Every admin field is checked on the server ─────────────────────────
  console.log("\n5. Every admin field is checked on the server");
  {
    const good = {
      programId: "bootcamps",
      label: "Winter Saturday",
      levelMin: "3",
      levelMax: "3.5",
      locationLabel: "Newtonbrook",
      startDate: "2027-01-16",
      weeks: 6,
      sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
      priceCents: 21000,
      capacityMin: 3,
      capacityMax: 6,
      visibility: "private",
      paymentMode: "etransfer",
      inviteHoldHours: 48,
      makeupMaxWeeks: 2,
    };
    const create = (patch: Record<string, unknown>) => cohortCreateRefusal({ ...good, ...patch });
    check("the form's own block is accepted, with or without its optional fields", create({}) === null && create({ levelMin: null, levelMax: null, locationLabel: null }) === null && cohortCreateRefusal({ programId: "bootcamps", label: "A", startDate: "2027-01-16", weeks: 6, sessions: good.sessions, priceCents: 0, capacityMin: 1, capacityMax: 1 }) === null);
    check("a body that is no object is refused", [null, "x", 5, []].every((b) => typeof cohortCreateRefusal(b) === "string"));
    check("program: one of the site's programs", [create({ programId: "nope" }), create({ programId: 5 }), create({ programId: undefined })].every((r) => r === "Pick a program."));
    check("label: text, not empty, 120 at most", create({ label: " " }) === "Give the cohort a label." && create({ label: { a: 1 } }) === "Give the cohort a label." && create({ label: "x".repeat(121) })?.includes("120") === true && create({ label: "x".repeat(120) }) === null);
    // Re-pinned for backlog #125: the refusal says "location", the word the screens use.
    check("location: text, 120 at most", create({ locationLabel: "x".repeat(121) }) === "Keep the location to 120 characters or fewer." && create({ locationLabel: 7 }) === "Keep the location to 120 characters or fewer.");
    check("start date: a day on the calendar", [create({ startDate: "2027-02-30" }), create({ startDate: "tomorrow" }), create({ startDate: 20270116 }), create({ startDate: "2027-01-16 BC" })].every((r) => r === "Pick a start date."));
    check("weeks: a whole number from 1 to 52", create({ weeks: 0 }) === "Weeks must be at least 1." && create({ weeks: 2.5 }) === "Weeks must be at least 1." && create({ weeks: 53 })?.includes("52") === true && create({ weeks: 52 }) === null);
    check("price: whole cents, never negative, $10,000 at most", create({ priceCents: -1 }) === "Enter a price." && create({ priceCents: 10.5 }) === "Enter a price." && create({ priceCents: "abc" }) === "Enter a price." && create({ priceCents: ADMIN_LIMITS.priceCents + 1 })?.includes("10,000") === true);
    check(`minimum and capacity: never above the ${GROUP_MAX_PLAYERS} the site promises`, create({ capacityMax: GROUP_MAX_PLAYERS + 1 }) === CAPACITY_OVER_LINE && create({ capacityMin: GROUP_MAX_PLAYERS + 1, capacityMax: GROUP_MAX_PLAYERS + 1 }) === CAPACITY_OVER_LINE && create({ capacityMin: GROUP_MAX_PLAYERS, capacityMax: GROUP_MAX_PLAYERS }) === null && CAPACITY_OVER_LINE.includes(String(GROUP_MAX_PLAYERS)));
    check("…a minimum above the capacity is refused, and so is less than one", create({ capacityMin: 5, capacityMax: 4 }) === CAPACITY_ORDER_LINE && create({ capacityMin: 0 }) === "Minimum-to-run must be at least 1." && create({ capacityMax: 0 }) === CAPACITY_ORDER_LINE && create({ capacityMax: "eight" }) === CAPACITY_ORDER_LINE);
    check("class slots: a list of a day, a start and a later end", [create({ sessions: [] }), create({ sessions: "Sat" })].every((r) => r === "Add at least one weekly session slot.") && [create({ sessions: [{ day: "Sat", start: "13:00", end: "12:00" }] }), create({ sessions: [{ day: "Someday", start: "12:00", end: "13:00" }] }), create({ sessions: [{ day: "Sat", start: "25:00", end: "26:00" }] }), create({ sessions: [null] }), create({ sessions: [good.sessions[0], { day: "Sun" }] })].every((r) => r?.startsWith("Check the weekly session slots") === true) && create({ sessions: Array(15).fill(good.sessions[0]) })?.includes("14") === true);
    check("levels: 1.0 to 7.0 in half steps, the right way round", create({ levelMin: 0.5 }) === "Level min must be between 1.0 and 7.0." && create({ levelMax: 7.5 }) === "Level max must be between 1.0 and 7.0." && create({ levelMin: 2.3 }) === "Level min must be between 1.0 and 7.0." && create({ levelMin: {}, levelMax: 3 }) === "Level min must be between 1.0 and 7.0." && create({ levelMin: 4, levelMax: 3 }) === "Level min can't be above level max.");
    check("visibility, payment mode, hold hours and make-up weeks: allowed values and ranges", create({ visibility: "secret" }) === "Visibility is public or private." && create({ paymentMode: "cash" }) === PAYMENT_MODE_LINE && create({ inviteHoldHours: 0 })?.includes("Hold hours") === true && create({ inviteHoldHours: 721 })?.includes("Hold hours") === true && create({ makeupMaxWeeks: -1 })?.includes("Make-up weeks") === true && create({ makeupMaxWeeks: 13 })?.includes("Make-up weeks") === true && create({ makeupMaxWeeks: 0 }) === null);
    check("a block paid by card is refused a price under the card minimum", create({ paymentMode: "card", priceCents: CARD_MINIMUM_CENTS - 1 }) === CARD_PRICE_LINE && create({ paymentMode: undefined, priceCents: 1 }) === CARD_PRICE_LINE && create({ paymentMode: "card", priceCents: CARD_MINIMUM_CENTS }) === null && CARD_PRICE_LINE.includes("$0.50"));
    check("…an e-transfer block is not, and $0 stays 'price not set' (never offered for payment)", create({ paymentMode: "etransfer", priceCents: 1 }) === null && create({ paymentMode: "card", priceCents: 0 }) === null);

    const stored = { capacityMin: 3, capacityMax: 6, priceCents: 21000, paymentMode: "etransfer" as "card" | "etransfer", levelMin: 2, levelMax: 3 };
    const update = (patch: Record<string, unknown>, s = stored) => cohortUpdateRefusal({ action: "update", ...patch }, s);
    check("an edit: what the page sends today is accepted", update({ paymentMode: "card" }) === null && update({ paymentMode: "etransfer" }) === null && update({}) === null);
    check("…each field sent is checked as on create", update({ capacityMax: GROUP_MAX_PLAYERS + 1 }) === CAPACITY_OVER_LINE && update({ label: "" }) === "Give the cohort a label." && update({ weeks: "six" }) === "Weeks must be at least 1." && update({ visibility: "x" }) === "Visibility is public or private." && update({ paymentMode: "cash" }) === PAYMENT_MODE_LINE && update({ sessions: [{ day: "Sat" }] })?.startsWith("Check the weekly") === true && update({ startDate: "2027-13-01" }) === "Pick a start date." && update({ priceCents: -5 }) === "Enter a price." && update({ levelMin: 9 }) === "Level min must be between 1.0 and 7.0.");
    check("…a minimum is weighed against the stored capacity, and a capacity against the stored minimum", update({ capacityMin: 7 }) === CAPACITY_ORDER_LINE && update({ capacityMax: 2 }) === CAPACITY_ORDER_LINE && update({ capacityMin: 7, capacityMax: 8 }) === null && update({ capacityMin: 6 }) === null);
    check("…a switch to card is weighed against the stored price, and a price against the stored mode", update({ paymentMode: "card" }, { ...stored, priceCents: 30 }) === CARD_PRICE_LINE && update({ priceCents: 30 }, { ...stored, paymentMode: "card" }) === CARD_PRICE_LINE && update({ priceCents: 30 }) === null && update({ priceCents: 30, paymentMode: "card" }) === CARD_PRICE_LINE && update({ paymentMode: "card" }, { ...stored, priceCents: 0 }) === null);
    check("…a level is weighed against the stored other end", update({ levelMin: 4 }) === "Level min can't be above level max." && update({ levelMax: 1.5 }) === "Level min can't be above level max." && update({ levelMin: null }) === null);
    check("…a group saved over the limit before can still have its other fields edited", update({ paymentMode: "card" }, { ...stored, capacityMin: 9, capacityMax: 12 }) === null && update({ label: "New label" }, { ...stored, capacityMax: 12 }) === null);

    const act = (body: unknown) => cohortActionRefusal(body);
    const ID = "00000000-0000-4000-8000-000000000001";
    check("an action: the body is an object that names its action in text", [null, [], "x", {}, { action: 5 }].every((b) => typeof act(b) === "string"));
    check("ids are text of a sane shape", adminId(ID) === ID && adminId(" bootcamps-winter-2027-01-16 ") === "bootcamps-winter-2027-01-16" && [5, {}, null, "", "a b", "x".repeat(201), "1; drop table"].every((v) => adminId(v) === null));
    check("invite: lists of ids and of email addresses, 50 at most", act({ action: "invite", participantIds: [ID] }) === null && act({ action: "invite", emails: ["a@example.com"] }) === null && act({ action: "invite", participantIds: "x" }) === "Tick a player or add an email." && typeof act({ action: "invite", participantIds: [{ id: 1 }] }) === "string" && typeof act({ action: "invite", emails: ["not-an-email"] }) === "string" && typeof act({ action: "invite", emails: [5] }) === "string" && typeof act({ action: "invite", emails: Array(51).fill("a@example.com") }) === "string" && typeof act({ action: "invite", emails: [`${"a".repeat(250)}@example.com`] }) === "string");
    check("cancel a class: its id and one of the four reasons", act({ action: "cancel_session", sessionId: ID, reason: "weather" }) === null && act({ action: "cancel_session", sessionId: ID }) === null && act({ action: "cancel_session", sessionId: ID, reason: "bored" }) === "Pick the session and a reason." && act({ action: "cancel_session", sessionId: { a: 1 }, reason: "weather" }) === "Pick the session and a reason.");
    check("the payment actions: the invite's id, the sign-up's id, a note of 500 at most", ["mark_paid", "mark_unpaid", "record_credit", "release_hold", "account_link"].every((a) => act({ action: a, inviteId: ID }) === null && act({ action: a, inviteId: ["x"] }) === "Pick the invite." && act({ action: a }) === "Pick the invite.") && act({ action: "match_signup", inviteId: ID, enrollmentId: ID }) === null && act({ action: "match_signup", inviteId: ID, enrollmentId: 7 }) === "Pick the invite and the sign-up." && act({ action: "mark_paid", inviteId: ID, note: "x".repeat(500) }) === null && act({ action: "mark_paid", inviteId: ID, note: null }) === null && act({ action: "mark_paid", inviteId: ID, note: "x".repeat(501) })?.includes("500") === true && act({ action: "mark_paid", inviteId: ID, note: { a: 1 } })?.includes("500") === true);
    check("clear a flagged line: its id; a status: text", act({ action: "close_flag", flagId: ID }) === null && act({ action: "close_flag", flagId: {} }) === "Pick the line." && act({ action: "set_status", status: ["running"] }) === "Unknown status." && act({ action: "set_status", status: "running" }) === null && act({ action: "reopen" }) === null && act({ action: "open" }) === null);

    check("a player: the id, a level in half steps, a note of 2,000 at most, a week that is a grid", playerUpdateRefusal({ id: ID, level: 3.5, levelNotes: "Steady.", availability: { days: { sat: ["mor"] }, v: 1 } }) === null && playerUpdateRefusal({ id: ID }) === null && playerUpdateRefusal({ level: 3 }) === "Missing player id." && playerUpdateRefusal({ id: ID, level: 8 }) === "Level must be between 1.0 and 7.0." && playerUpdateRefusal({ id: ID, level: 3.2 }) === "Level must be between 1.0 and 7.0." && playerUpdateRefusal({ id: ID, level: "high" }) === "Level must be between 1.0 and 7.0." && typeof playerUpdateRefusal({ id: ID, levelNotes: 5 }) === "string" && typeof playerUpdateRefusal({ id: ID, levelNotes: "x".repeat(2001) }) === "string" && typeof playerUpdateRefusal({ id: ID, availability: "sat" }) === "string" && typeof playerUpdateRefusal({ id: ID, availability: [] }) === "string");

    const block = { blockDate: "2027-01-09", startTime: "09:00", endTime: "11:00", slotMinutes: 20, locationLabel: "Court 2", notes: "" };
    check("an assessment block: a date, two times in order, a slot length, two notes", assessmentBlockRefusal(block, { requireAll: true }) === null && assessmentBlockRefusal({ ...block, blockDate: "" }, { requireAll: true }) === "Date, start time, and end time are required." && assessmentBlockRefusal({ ...block, blockDate: "2027-02-31" }, { requireAll: true }) === "Pick the block's date." && assessmentBlockRefusal({ ...block, startTime: "9am" }, { requireAll: true })?.includes("start time") === true && assessmentBlockRefusal({ ...block, endTime: "08:00" }, { requireAll: true }) === "End time must be after start time." && assessmentBlockRefusal({ ...block, slotMinutes: 1 }, { requireAll: true })?.includes("Slot length") === true && assessmentBlockRefusal({ ...block, slotMinutes: "abc" }, { requireAll: true })?.includes("Slot length") === true && assessmentBlockRefusal({ ...block, locationLabel: "x".repeat(121) }, { requireAll: true }) === "Keep the location to 120 characters or fewer." && assessmentBlockRefusal({ ...block, notes: "x".repeat(501) }, { requireAll: true })?.includes("500") === true);
    check("…an edit checks only what it sends", assessmentBlockRefusal({ notes: "Bring water" }, { requireAll: false }) === null && assessmentBlockRefusal({ locationLabel: null }, { requireAll: false }) === null && assessmentBlockRefusal({ startTime: "09:00:00", endTime: "11:00:00" }, { requireAll: false }) === null && assessmentBlockRefusal({ blockDate: 5 }, { requireAll: false }) === "Pick the block's date." && assessmentBlockRefusal({ startTime: "11:00", endTime: "09:00" }, { requireAll: false }) === "End time must be after start time.");
    check("finishing an assessment: the booking, complete or no-show, the level, the note", assessmentCompleteRefusal({ bookingId: ID, action: "complete", level: 3, coachNotes: "Solid rally." }) === null && assessmentCompleteRefusal({ bookingId: ID, level: "2.5", coachNotes: "Solid rally." }) === null && assessmentCompleteRefusal({ bookingId: ID, action: "no_show" }) === null && assessmentCompleteRefusal({ bookingId: ID, action: "delete" }) === "Unknown action." && assessmentCompleteRefusal({ action: "no_show" }) === "Missing bookingId." && assessmentCompleteRefusal({ bookingId: ID, level: 9, coachNotes: "ok!" }) === "Pick a level between 1.0 and 7.0." && assessmentCompleteRefusal({ bookingId: ID, level: 3, coachNotes: "x" })?.startsWith("Add a short coach note") === true && assessmentCompleteRefusal({ bookingId: ID, level: 3, coachNotes: ["x"] })?.startsWith("Add a short coach note") === true && assessmentCompleteRefusal({ bookingId: ID, level: 3, coachNotes: "x".repeat(2001) })?.includes("2000") === true);
    check("a requested assessment: assign, schedule or paid, each with its own fields", assessmentRequestRefusal({ bookingId: ID, action: "assign", blockId: ID, slotStart: "10:20" }) === null && assessmentRequestRefusal({ bookingId: ID, action: "assign", blockId: ID, slotStart: "soon" }) === "Pick an open slot to assign." && assessmentRequestRefusal({ bookingId: ID, action: "schedule", date: "2027-01-09", time: "10:00" }) === null && assessmentRequestRefusal({ bookingId: ID, action: "schedule", date: "2027-01-32", time: "10:00" }) === "Enter the coordinated date and time." && assessmentRequestRefusal({ bookingId: ID, action: "set_paid", paid: true }) === null && assessmentRequestRefusal({ bookingId: ID, action: "set_paid", paid: "yes" })?.includes("paid") === true && assessmentRequestRefusal({ bookingId: ID, action: "x" }) === "Unknown action." && assessmentRequestRefusal({ bookingId: {}, action: "set_paid", paid: true }) === "Missing bookingId.");

    // Each route asks before it does anything else with the body.
    const before = (path: string, ask: string, firstWork: string[]) => {
      const src = code(path);
      const at = src.indexOf(ask);
      return at !== -1 && firstWork.every((w) => src.indexOf(w, at) > at) && /return NextResponse\.json\(\{ error: \w+ \}, \{ status: 400 \}\);/.test(src.slice(at, at + 400));
    };
    const list = code("src/app/api/admin/cohorts/route.ts");
    check("the create route asks first, and answers a refusal with a 400 and its line", /function parseInput\(body: Record<string, unknown>\): CohortInput \| string \{\s+const refused = cohortCreateRefusal\(body\);\s+if \(refused\) return refused;/.test(list) && list.includes('if (typeof input === "string") {\n      return NextResponse.json({ error: input }, { status: 400 });'));
    check("the cohort page's route asks before any action runs", before("src/app/api/admin/cohorts/[id]/route.ts", "const unreadable = cohortActionRefusal(body);", ["createInvites(", "cancelSession(", "setCohortStatus(", "adminMarkInvitePaid(", "updateCohort("]));
    const detail = code("src/app/api/admin/cohorts/[id]/route.ts");
    const upd = detail.slice(detail.indexOf('if (action === "update") {'));
    check("…and an edit is weighed against the stored cohort before updateCohort", upd.indexOf("const refusedEdit = cohortUpdateRefusal(body, stored);") > 0 && upd.indexOf("cohortUpdateRefusal(") < upd.indexOf("updateCohort(id, patch") && upd.includes("return NextResponse.json({ error: refusedEdit }, { status: 400 });"));
    check("the players route asks before any write", before("src/app/api/admin/players/route.ts", "const refused = playerUpdateRefusal(body);", ["setPlayerLevel(", "setPlayerLevelNotes(", "setPlayerAvailability("]));
    check("the assessment routes ask before any write", before("src/app/api/assessment/admin/blocks/route.ts", "const refused = assessmentBlockRefusal(body, { requireAll: true });", ["createBlock("]) && before("src/app/api/assessment/admin/blocks/[id]/route.ts", 'const refused = adminId(id) === null ? "Pick the block." : assessmentBlockRefusal(body, { requireAll: false });', ["updateBlock("]) && before("src/app/api/assessment/admin/complete/route.ts", "const refused = assessmentCompleteRefusal(body);", ["markNoShow(", "completeBooking("]) && before("src/app/api/assessment/admin/requests/route.ts", "const refused = assessmentRequestRefusal(body);", ["assignRequestedBooking(", "scheduleRequestedBooking(", "setBookingPaid("]));
    check("every admin route still turns away a caller who is not an admin first", ["src/app/api/admin/cohorts/route.ts", "src/app/api/admin/cohorts/[id]/route.ts", "src/app/api/admin/players/route.ts", "src/app/api/assessment/admin/blocks/route.ts", "src/app/api/assessment/admin/blocks/[id]/route.ts", "src/app/api/assessment/admin/complete/route.ts", "src/app/api/assessment/admin/requests/route.ts"].every((p) => { const s = code(p); return s.indexOf("await getAdminUser()") !== -1 && s.indexOf("await getAdminUser()") < s.indexOf("await req.json()"); }));
    const form = read("src/app/admin/cohorts/AdminCohortsClient.tsx");
    check("the form's two fields show the same limit", form.includes('id="new-cohort-min"\n            type="number"\n            min={1}\n            max={GROUP_MAX_PLAYERS}') && form.includes('id="new-cohort-capacity"\n            type="number"\n            min={1}\n            max={GROUP_MAX_PLAYERS}'));
    const lines = [CAPACITY_OVER_LINE, CAPACITY_ORDER_LINE, CARD_PRICE_LINE, PAYMENT_MODE_LINE];
    check("the new lines are plain: no dash, no exclamation mark", lines.every((l) => !/[—–!]| - /.test(l)), lines);
  }

  // ── 5b. Left from the payment half ─────────────────────────────────────────
  console.log("\n5b. A players list the routes cannot read, and the sign-up page's under-18 flag");
  {
    check("a block whose name, dob or participantId is not text is unreadable", [[{ name: 5 }], [{ name: "Leo", dob: {} }], [{ participantId: ["x"] }], [{ name: "Leo" }, { name: true }], [{ dob: 20100101 }]].every((p) => unreadablePlayers(p)));
    check("…text, null or absent reads fine, as before", [[{ name: "Leo", dob: "2015-03-02", participantId: "p1" }], [{ name: null, dob: null, participantId: null }], [{}], [{ name: "Leo", relationship: 5, isMinor: "yes" }], undefined, null, []].every((p) => !unreadablePlayers(p)));
    check("…and what was unreadable still is", [[null], ["x"], [[]], "x", {}].every((p) => unreadablePlayers(p)));
    for (const [file, arg] of [["src/app/api/enroll/route.ts", "body.participants"], ["src/app/api/checkout/route.ts", "enrollmentMeta?.participants"], ["src/app/api/enroll/etransfer/route.ts", "enrollmentMeta.participants"]] as const) {
      const src = code(file);
      const at = src.indexOf(`if (unreadablePlayers(${arg})) {\n      return NextResponse.json({ error: FIELD_MESSAGES.playerNameMissing }, { status: 400 });`);
      check(`${file}: answers it with a 400 before the gate, a hold or a row`, at !== -1 && ["resolveEnrollGate(", "checkSubmissionLimit("].every((w) => src.indexOf(w) > at));
    }
    const participants = code("src/app/api/participants/route.ts");
    check("the sign-up page is given the routes' own under-18 rule, not the raw flag", participants.includes("isMinor: playerIsMinor(p),") && !participants.includes("isMinor: p.is_minor"));
    const { playerIsMinor } = await import("../lib/players");
    check("…so a teen on file reads under 18 whatever the stored flag says", playerIsMinor({ is_minor: false, age_band: "teen" } as never) === true && playerIsMinor({ is_minor: true, age_band: "adult" } as never) === false && playerIsMinor({ is_minor: true, age_band: null } as never) === true);
    const own = read("src/scripts/test-server-own-data.ts");
    check("the renamed check says what it asserts", own.includes('"a seat with no $20 goes on when its price is over the card minimum, and a $0 seat is refused with the price-not-set line", nothingToPayRefusal(2000, [0]) === null && nothingToPayRefusal(0, [0])?.error === PRICE_NOT_SET_ERROR') && !own.includes("is never refused here"));
  }

  // ── 6. A name field refuses a web address ──────────────────────────────────
  console.log("\n6. A name field refuses a web address");
  {
    const refused = ["www.example.com", "Sam www.example.com", "http://example.com", "Leo https://bit.ly/x", "ftp://files", "example.com", "Sam example.ca", "bit.ly/win", "sam@example.com", "Visit Example.COM now", "WWW.EXAMPLE.COM", "tennis.club", "josé.example"];
    const fine = ["St. John", "Mary-Ann", "J.R. O'Neil", "J. R. R. Tolkien", "A.J. Smith", "Maya Chen", "Jean-Luc Picard Jr.", "Dr. Ana María de la Cruz", "O’Brien", "Sam Reyes Sr.", "Zoë Müller", "X Æ A-12", "李小龙", "Ph.D. candidate Lee", "Mr. T"];
    check("www., :// and a bare domain are refused", refused.every(nameHasWebAddress), refused.filter((n) => !nameHasWebAddress(n)));
    check("real names with periods, hyphens and apostrophes pass", fine.every((n) => !nameHasWebAddress(n)), fine.filter(nameHasWebAddress));
    check("the pattern reads text only", [undefined, null, 5, {}, ["www.x.com"]].every((v) => !nameHasWebAddress(v)));
    check("…and the name check refuses what is not text, so no route can make a name of it; a name left out passes", [["www.x.com"], ["Maya Chen"], [], 5, 0, true, false, {}, { name: "Maya Chen" }].every((v) => nameRefusal(v) === FIELD_MESSAGES.nameMissing) && nameRefusal(undefined) === null && nameRefusal(null) === null && nameRefusal("") === null);
    const LINE = FIELD_MESSAGES.nameWebAddress;
    check("the line says what is wrong and the way out, in plain words", LINE === "A name can't include a web address. Type the name only, with a space after any period." && !/[—–!]| - /.test(LINE));
    check("the forms' name check answers it, after the missing-name line", requiredError("") === FIELD_MESSAGES.nameMissing && requiredError("Sam example.com") === LINE && requiredError("www.x.io", "Add the guardian's full name.") === LINE && requiredError("St. John") === null);

    const guest = (name: string, key = "k1") => ({ key, name, relationship: "child" as const, isMinor: true, ageBand: "junior" as const, selfLevel: "new" });
    const issues = (name: string) => householdIssues({ selectedIds: [], guests: [guest(name)], profiles: {} }, false, []);
    check("the who-is-playing step (quiz, booking and sign-up) shows it under the player's name field", issues("Leo www.example.com").some((i) => i.id === householdFieldIds.guestName("k1") && i.message === LINE) && issues("J.R. O'Neil").length === 0 && issues("").every((i) => i.message !== LINE));
    check("…and the length line for one over 120 characters, there too", issues("N".repeat(121)).some((i) => i.id === householdFieldIds.guestName("k1") && i.message === "Keep the name to 120 characters or fewer.") && issues("N".repeat(120)).length === 0);
    const who = read("src/components/participants/WhoIsThisFor.tsx");
    check("…and the add-a-player form does too", who.includes('name: fullName.trim() ? nameRefusal(fullName) ?? undefined : "Add their full name.",') && who.includes('<FieldError fieldId="add-person-name" message={fieldErrors.name} />'));
    check("the quiz's contact step, the booking form and the sign-up page read the same check", read("src/app/intake/page.tsx").includes('const nameErr = requiredError(form.name ?? "");') && read("src/app/assessment/book/page.tsx").includes("const n = requiredError(name);") && read("src/app/enroll/[cohortId]/EnrollWizard.tsx").includes("const hn = requiredError(form.holderName);") && read("src/app/enroll/[cohortId]/EnrollWizard.tsx").includes("const gn = requiredError(form.guardianName, GUARDIAN_NAME_MISSING);"));
    check("the profile's two forms and the set-password page show it under the field", read("src/app/profile/ProfileForm.tsx").includes('<FieldError fieldId="profile-name" message={nameProblem} />') && read("src/app/profile/ProfileForm.tsx").includes("const nameIssue = nameRefusal(fullName);") && read("src/app/profile/PlayerEditor.tsx").includes("const nameIssue = fullName.trim() ? nameRefusal(fullName) : \"Enter their full name.\";") && read("src/app/set-password/page.tsx").includes('<FieldError fieldId="sp-fullname" message={fieldErrors.name} />'));

    // The quiz route: refused before anything is written; a good submission
    // is accepted with the body it always had.
    const wizard = {
      household: { selectedIds: [], profiles: {}, guests: [] },
      goals: [],
      programs: ["bootcamp"],
      preferredLocationIds: [],
      availability: { days: { mon: ["eve"] }, v: 1 },
      newsletter: true,
      name: "J.R. O'Neil",
      phone: "(647) 555-1234",
      email: "jr@example.com",
      who: "adult",
      level: "intermediate",
      ageBand: "adult",
      notes: "See www.example.com for my ranking",
      area: "",
      recommendedProgram: "adult-bootcamps",
      participantIds: [],
      participantProfiles: {},
      participants: [{ name: "Mary-Ann St. John", relationship: "child", isMinor: true, ageBand: "junior", selfLevel: "new" }],
      [HONEYPOT_FIELD]: "",
      [FILL_TIME_FIELD]: MIN_FILL_TIME_MS + 4000,
    };
    const accepted = decideIntake(wizard);
    check("the quiz: a good submission is accepted with the body it always had (a web address in the note is not a name)", accepted.action === "accept" && JSON.stringify(accepted.body) === JSON.stringify(sanitizeIntakeBody(stripBotFields(wizard) as Record<string, unknown>)));
    const reject = { action: "reject", status: 400, error: LINE };
    check("…a web address as the holder's name is refused with the line", JSON.stringify(decideIntake({ ...wizard, name: "Sam www.example.com" })) === JSON.stringify(reject));
    check("…and as a player's name", JSON.stringify(decideIntake({ ...wizard, participants: [{ ...wizard.participants[0], name: "example.com" }] })) === JSON.stringify(reject) && JSON.stringify(decideIntake({ ...wizard, participantProfiles: { p1: { name: "http://x.io" } } })) === JSON.stringify(reject));
    check("…a bot is still dropped before any of it", decideIntake({ ...wizard, name: "www.example.com", [HONEYPOT_FIELD]: "x" }).action === "drop");
    const intake = code("src/app/api/intake/route.ts");
    check("…the route answers a refusal before the Sheet, the account or any email", intake.indexOf('if (decision.action === "reject") {') !== -1 && ["google.sheets(", "checkSubmissionLimit(", "resolveSubmissionParticipants(", "sendRecommendationEmail("].every((w) => intake.indexOf(w) > intake.indexOf('if (decision.action === "reject") {')));

    check("the sign-up routes read every typed name", JSON.stringify(signupTypedNames({ participantName: "a", accountName: "b", guardianName: "c", consentSignedName: "d", participants: [{ name: "e" }, null, "x", { name: 5 }] }).map((v) => v ?? null)) === JSON.stringify(["a", "b", "c", "d", "e", null, null, 5]));
    check("…and any one with a web address refuses the request", namesRefusal(signupTypedNames({ participantName: "Leo", guardianName: "www.example.com" })) === LINE && namesRefusal(signupTypedNames({ participants: [{ name: "Leo" }, { name: "leo.example.com" }] })) === LINE && namesRefusal(signupTypedNames({ consentSignedName: "https://x.io" })) === LINE && namesRefusal(signupTypedNames({ accountName: "x.io" })) === LINE && namesRefusal(signupTypedNames({ participantName: "J.R. O'Neil", guardianName: "Mary-Ann St. John", participants: [{ name: "St. John" }] })) === null && namesRefusal(signupTypedNames(null)) === null);
    for (const [file, arg] of [["src/app/api/enroll/route.ts", "body"], ["src/app/api/checkout/route.ts", "enrollmentMeta"], ["src/app/api/enroll/etransfer/route.ts", "enrollmentMeta"]] as const) {
      const src = code(file);
      const at = src.indexOf(`const nameRefused = namesRefusal(signupTypedNames(${arg}));\n    if (nameRefused) {\n      return NextResponse.json({ error: nameRefused }, { status: 400 });`);
      check(`${file}: refuses it with a 400 before the gate, a hold or a row`, at !== -1 && ["resolveEnrollGate(", "checkSubmissionLimit("].every((w) => src.indexOf(w) > at));
    }
    const book = code("src/app/api/assessment/book/route.ts");
    const bookAt = book.indexOf("const nameRefused = namesRefusal([body.name, (body.participant as { name?: unknown } | null | undefined)?.name]);\n    if (nameRefused) {\n      return NextResponse.json({ error: nameRefused }, { status: 400 });");
    check("the booking route refuses it before a player is looked up or a booking made", bookAt !== -1 && ["resolveSubmissionParticipant(", "checkSubmissionLimit(", "createCheckoutSession"].every((w) => book.indexOf(w) === -1 || book.indexOf(w) > bookAt) && book.indexOf("checkBot(body)") < bookAt);
    const people = code("src/app/api/participants/route.ts");
    const ASK = "const nameRefused = nameRefusal(body.fullName);\n    if (nameRefused) return NextResponse.json({ error: nameRefused }, { status: 400 });";
    const firstAsk = people.indexOf(ASK);
    const secondAsk = people.indexOf(ASK, firstAsk + 1);
    check("adding and renaming a player refuse it before any write, and before the name is read at all", firstAsk !== -1 && firstAsk < people.indexOf("String(body.fullName") && firstAsk < people.indexOf("createParticipant({") && secondAsk !== -1 && secondAsk < people.indexOf("updateParticipantDetails(account.id") && people.indexOf("nameHasWebAddress") === -1);
    const profile = code("src/app/api/profile/route.ts");
    check("the profile route refuses it before the save", profile.indexOf(ASK) !== -1 && profile.indexOf(ASK) < profile.indexOf("updateHolderContact(") && profile.indexOf(ASK) < profile.indexOf("phoneError("));

    // ── 6b. The name check on long input ─────────────────────────────────────
    console.log("\n6b. The name check keeps its speed on long input, and a name has a longest length");
    const earlier = /www\.|:\/\/|[\p{L}\p{N}][\p{L}\p{N}-]*\.\p{L}{2,}/iu;
    const every = [...refused, ...fine, "", " ", "a.b", "a.bc", ".com", "a .com", "a. com", "1.5", "v2.0", "No.1", "x.y.z", "über.de", "Jr.", "a.b.cd", "http:/x", "www", "www ."];
    check("every name in the lists gets the answer it got before", every.every((n) => nameHasWebAddress(n) === earlier.test(n)), every.filter((n) => nameHasWebAddress(n) !== earlier.test(n)));
    const long = ["a".repeat(200_000), "a-".repeat(100_000), "a.".repeat(100_000), "ab1-".repeat(50_000) + ".", "w".repeat(200_000), ":/".repeat(100_000), "é".repeat(200_000), "a.b ".repeat(50_000)];
    const started = performance.now();
    const answers = long.map(nameHasWebAddress);
    const took = performance.now() - started;
    check("eight 200,000-letter names are answered in under a second, all told", took < 1000 && answers.every((a) => a === false), { took, answers });
    const startedRefusal = performance.now();
    const longRefusals = long.map(nameRefusal);
    check("…and each is refused for its length, without the pattern reading it", longRefusals.every((r) => r === FIELD_MESSAGES.nameTooLong) && performance.now() - startedRefusal < 1000);
    const TOO_LONG = FIELD_MESSAGES.nameTooLong;
    check("a name is 120 characters at most, the length the site already kept", PARTICIPANT_NAME_MAX === 120 && TOO_LONG === "Keep the name to 120 characters or fewer." && nameRefusal("a".repeat(120)) === null && nameRefusal("a".repeat(121)) === TOO_LONG && nameRefusal(` ${"a".repeat(120)} `) === null && nameRefusal("Sam example.com") === LINE && nameRefusal("J.R. O'Neil") === null);
    check("the first refusal among several names is the answer", namesRefusal(["Leo", "a".repeat(121), "x.io"]) === TOO_LONG && namesRefusal(["Leo", "x.io"]) === LINE && namesRefusal(["Leo", undefined, "St. John"]) === null && namesRefusal(signupTypedNames({ participants: [{ name: "a".repeat(500) }] })) === TOO_LONG && namesRefusal(signupTypedNames({ consentSignedName: "a".repeat(121) })) === TOO_LONG);
    check("the forms' name check answers it too", requiredError("a".repeat(121)) === TOO_LONG);
    // The quiz refuses a long name too, wherever it is typed, and never cuts it.
    const startedQuiz = performance.now();
    const longQuiz = [
      { name: "a".repeat(200_000) },
      { participants: [{ ...wizard.participants[0], name: "b-".repeat(100_000) }] },
      { participantProfiles: { p1: { name: "c.".repeat(100_000) } } },
      { name: `Sam example.com ${"a".repeat(500)}` },
    ].map((typed) => decideIntake({ ...wizard, ...typed }));
    const tookQuiz = performance.now() - startedQuiz;
    const rejectLong = { action: "reject", status: 400, error: TOO_LONG };
    check("the quiz route refuses a name over 120 characters for its length, without the pattern reading it", tookQuiz < 1000 && longQuiz.every((d) => JSON.stringify(d) === JSON.stringify(rejectLong)), { tookQuiz, longQuiz });
    const longest = decideIntake({ ...wizard, name: ` ${"a".repeat(PARTICIPANT_NAME_MAX)} ` });
    check("…and keeps one of exactly 120 whole", longest.action === "accept" && longest.body.name === "a".repeat(PARTICIPANT_NAME_MAX));
    const users = ["src/lib/intakeGuard.ts", "src/app/api/assessment/book/route.ts", "src/app/api/enroll/route.ts", "src/app/api/checkout/route.ts", "src/app/api/enroll/etransfer/route.ts", "src/app/api/participants/route.ts", "src/app/api/profile/route.ts"];
    check("every route that checks a name asks the one helper that weighs the length first, and none runs the pattern itself", users.every((f) => /\bnames?Refusal\(/.test(code(f)) && !/nameHasWebAddress/.test(code(f))), users.filter((f) => /nameHasWebAddress/.test(code(f))));
    const booking = code("src/app/api/assessment/book/route.ts");
    check("…and the booking route hands it the whole name, never one cut to fit", !/TEXT_LIMITS\.name/.test(booking) && booking.includes('const name = String(body.name ?? "").trim();') && booking.includes('name: typeof p.name === "string" ? p.name.trim() : p.name,'));
    const forms = ["src/components/participants/WhoIsThisFor.tsx", "src/app/profile/PlayerEditor.tsx", "src/app/profile/ProfileForm.tsx", "src/app/intake/page.tsx", "src/app/assessment/book/page.tsx", "src/app/enroll/[cohortId]/EnrollWizard.tsx", "src/app/set-password/page.tsx"];
    check("every form weighs a name the same way in the browser, length and web address together", forms.every((f) => /\b(nameRefusal|requiredError)\(/.test(code(f)) && !/nameHasWebAddress/.test(code(f))), forms.filter((f) => /nameHasWebAddress/.test(code(f))));
    const editor = code("src/app/profile/PlayerEditor.tsx");
    check("…and Cancel takes a refused name's line away with the name", editor.includes("setError(null);\n              setNameProblem(null);\n              setFullName(name);"));
    const helper = code("src/lib/formValidation.ts");
    const helperBody = helper.slice(helper.indexOf("export function nameRefusal("), helper.indexOf("export function namesRefusal("));
    check("…the helper weighs the length before the pattern", helperBody.indexOf("if (nameTooLong(value)) return FIELD_MESSAGES.nameTooLong;") !== -1 && helperBody.indexOf("nameTooLong(value)") < helperBody.indexOf("nameHasWebAddress(") && nameTooLong("a".repeat(121)) && !nameTooLong("a".repeat(120)) && !nameTooLong(5));

    // ── 6c. The signature and the set-password page ──────────────────────────
    console.log("\n6c. The signature field and the set-password page");
    const enrollWizard = read("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    check("the signature field runs the name check in the browser, under the field", enrollWizard.includes("const sn = requiredError(form.consentSignedName, FIELD_MESSAGES.signatureMissing);\n      if (sn) out.push({ id: FIELD_IDS.signature, message: sn });") && requiredError("", FIELD_MESSAGES.signatureMissing) === FIELD_MESSAGES.signatureMissing && requiredError("Sam example.com", FIELD_MESSAGES.signatureMissing) === LINE && requiredError("Sam Reyes", FIELD_MESSAGES.signatureMissing) === null);
    const setPassword = code("src/app/set-password/page.tsx");
    check("the set-password page saves the name through the profile route, never from the browser", setPassword.includes('fetch("/api/profile", {') && !setPassword.includes('.from("profiles")') && !/full_name/.test(setPassword));
    check("…before the password is set, and a refused name stops there", setPassword.indexOf('fetch("/api/profile"') !== -1 && setPassword.indexOf('fetch("/api/profile"') < setPassword.indexOf("supabase.auth.updateUser({ password })") && setPassword.indexOf("if (res?.status === 400) {") < setPassword.indexOf("supabase.auth.updateUser({ password })") && /if \(res\?\.status === 400\) \{[\s\S]*?return;\s*\}\s*\}\s*const \{ error: pwError \}/.test(setPassword));
    check("…a name left blank asks nothing of the server, as before", setPassword.includes("if (fullName.trim()) {\n      const res = await fetch("));
    check("…and the profile route keeps the stored phone on a name-only save", profile.includes("const nameOnly = body.phone === undefined;") && profile.includes("updateHolderContact(user.id, nameOnly ? { fullName } : { fullName, phone })") && code("src/lib/players.ts").includes("...(input.phone === undefined ? {} : { phone })"));
  }

  // ── 7. No address, name, link or token in a log line ───────────────────────
  console.log("\n7. No address, name, link or token in a log line");
  {
    const { readdirSync, statSync } = await import("node:fs");
    const walk = (dir: string): string[] =>
      readdirSync(join(ROOT, dir)).flatMap((name) => {
        const path = `${dir}/${name}`;
        return statSync(join(ROOT, path)).isDirectory() ? (path === "src/scripts" ? [] : walk(path)) : /\.tsx?$/.test(name) ? [path] : [];
      });
    /** Every console call in a file, whole, by matching its brackets. */
    const consoleCalls = (src: string): string[] => {
      const calls: string[] = [];
      const start = /console\.(log|warn|error|info|debug)\(/g;
      for (let m = start.exec(src); m; m = start.exec(src)) {
        let i = m.index + m[0].length;
        for (let depth = 1; depth > 0 && i < src.length; i++) depth += src[i] === "(" ? 1 : src[i] === ")" ? -1 : 0;
        calls.push(src.slice(m.index, i));
      }
      return calls;
    };
    /** What a call computes: its fixed text taken out, its ${…} parts kept. */
    const computed = (call: string) =>
      call
        .replace(/"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/`(?:[^`\\]|\\.)*`/g, (t) => (t.match(/\$\{[^}]*\}/g) ?? []).join(" "))
        // An error's own name, code or message is not a person's.
        .replace(/\b\w*(?:err|error|Err|Error)\??\.(?:name|message|code)\b/g, "");
    const PERSONAL = /\b(to|email|emails|recipient\w*|subject|memo|link|enrollUrl|cardUrl|url|token|tokens|otp|fullName|full_name|participantName|playerName|playerNames|holderName|guardianName|name|names|phone)\b/;
    const files = walk("src");
    const all = files.flatMap((f) => consoleCalls(code(f)).map((c) => ({ f, c })));
    const leaks = all.filter(({ c }) => PERSONAL.test(computed(c)));
    check("the scan reads the log calls there are", all.length > 80 && PERSONAL.test(computed("console.log(`x ${to}`)")) && PERSONAL.test(computed("console.error(`Invite email to ${invite.email} failed:`, err)")) && PERSONAL.test(computed("console.log(`${email.subject} for you`)")) && PERSONAL.test(computed('console.log("sent", link)')) && !PERSONAL.test(computed('console.error("The email to the name on file failed:", err.name)')), all.length);
    check("no log call under src/ puts an address, a name, a link or a token in its text", leaks.length === 0, leaks.map(({ f, c }) => `${f}: ${c.replace(/\s+/g, " ").slice(0, 140)}`));

    const emailSrc = code("src/lib/email.ts");
    const stubs = consoleCalls(emailSrc).filter((c) => c.includes("STUB EMAIL"));
    check("every skipped-email line is a fixed label for its kind", stubs.length === 20 && stubs.every((c) => /^console\.log\(["`]\[STUB EMAIL — set RESEND_API_KEY\] An? [A-Za-z0-9 $-]+ email was skipped(\."\)| → \$\{INBOX\}(\\n {2}\$\{adminUrl\})?`\))$/.test(c)), stubs.filter((c) => !/email was skipped/.test(c)));
    check("…the coach's inbox and the admin page's link are the only things a label carries", stubs.every((c) => (c.match(/\$\{[^}]*\}/g) ?? []).every((v) => v === "${INBOX}" || v === "${adminUrl}")) && emailSrc.includes('const INBOX = "info@tennisbootcamp.ca";'));

    // The same, at run time: every email skipped with sample people in it.
    const saved = { key: process.env.RESEND_API_KEY, log: console.log, warn: console.warn, error: console.error, info: console.info };
    delete process.env.RESEND_API_KEY;
    const lines: string[] = [];
    console.log = console.warn = console.error = console.info = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    const email = await import("../lib/email");
    const sample: Record<string, unknown> = {
      to: "sam.reyes@example.com",
      email: "sam.reyes@example.com",
      name: "Sam Reyes",
      participantName: "Leo Reyes",
      playerName: "Leo Reyes",
      playerNames: ["Leo Reyes"],
      holderName: "Sam Reyes",
      phone: "(647) 555-0100",
      preferredTimes: ["Sat morning"],
      programTitle: "Youth Bootcamps",
      group: { name: "Beginner Junior Bootcamp", days: "Saturdays 12–1pm", dates: "Jan 16 – Feb 20" },
      amountCents: 4321,
      recipientEmail: "pay@example.com",
      memo: "Leo Reyes winter",
      link: "https://tennisbootcamp.ca/auth/callback?token_hash=SECRETHASH123",
      enrollUrl: "https://tennisbootcamp.ca/enroll/c1?invite=SECRETINVITETOKEN",
      adminUrl: "https://tennisbootcamp.ca/admin/cohorts/c1",
      tierNames: [],
      paid: true,
    };
    const senders = Object.entries(email).filter(([n, fn]) => /^send\w+Email$/.test(n) && typeof fn === "function" && n !== "sendLinkEmail" && n !== "sendRecommendationEmail");
    let reached = 0;
    for (const [, fn] of senders) {
      // A sender whose email cannot be built from the sample is passed over:
      // the source checks above hold for it all the same.
      try {
        await (fn as (p: unknown) => Promise<void>)(sample);
        reached++;
      } catch {
        /* the sample did not fit this email's shape */
      }
    }
    Object.assign(console, { log: saved.log, warn: saved.warn, error: saved.error, info: saved.info });
    if (saved.key !== undefined) process.env.RESEND_API_KEY = saved.key;
    const text = lines.join("\n");
    check("skipped at run time with sample people in them, the lines name nobody", reached >= 6 && lines.length >= reached && !/Reyes|Leo|sam\.reyes|pay@example|example\.com|SECRET|token_hash|invite=|555|4321|43.21/.test(text) && (text.match(/[^\s]+@[^\s]+/g) ?? []).every((a) => a === "info@tennisbootcamp.ca"), { reached, senders: senders.length, lines });

    // The error a refused send raises.
    const refused = new email.EmailSendError("validation_error HTTP 422: Invalid `to` field: sam.reyes@example.com, <leo@example.com>");
    check("a refused send's error names nobody, in its message or on itself", refused.name === "EmailSendError" && refused.message === "Resend refused the message: validation_error HTTP 422: Invalid `to` field: [address], <[address]>" && !/@/.test(JSON.stringify({ ...refused }) + String(refused) + (refused.stack ?? "")) && Object.keys(refused).every((k) => !/recipient|to|email/i.test(k)) && email.EmailSendError.length === 1);
    check("…and what a log says about a failed send is its name and that reason, or the name alone", email.emailFailureForLog(refused) === `EmailSendError: ${refused.message}` && email.emailFailureForLog(new TypeError("fetch failed for sam@example.com")) === "TypeError" && email.emailFailureForLog("sam@example.com") === "string");
    check("an address is taken out of any text in one pass", withoutAddresses("a@b.co") === "[address]" && withoutAddresses("to <sam.reyes+x@example.com>; and leo@example.com.") === "to <[address]>; and [address]" && withoutAddresses("no address here") === "no address here" && (() => { const t = performance.now(); withoutAddresses("a@".repeat(100_000) + "x".repeat(200_000)); return performance.now() - t < 1000; })());
    check("the send module raises the error without the recipient", emailSrc.includes('throw new EmailSendError("RESEND_API_KEY is not set");') && emailSrc.includes("throw new EmailSendError(formatResendError(error));") && !/EmailSendError\(params\.to/.test(emailSrc));
    const actions = code("src/lib/cohortActions.ts");
    check("the cohort actions log a failed email by the error's name and reason, never the address", ['console.error("Invite email failed:", emailFailureForLog(err));', 'console.error("Payment receipt email failed (non-blocking):", emailFailureForLog(err));', 'console.error("E-transfer instructions email failed (non-blocking):", emailFailureForLog(err))', 'console.error("Confirmed email failed (non-blocking):", emailFailureForLog(err))', 'console.error("Cancellation email failed (non-blocking):", emailFailureForLog(err))'].every((l) => actions.includes(l)));

    // Another service's answer can repeat the address or the name it was
    // sent, so a call it refused is logged by its status alone.
    const live = { fetch: globalThis.fetch, key: process.env.MAILERLITE_API_KEY, error: console.error };
    const logged: string[] = [];
    process.env.MAILERLITE_API_KEY = "sample";
    globalThis.fetch = async () => new Response(JSON.stringify({ message: "sam.reyes@example.com (Sam Reyes) is not valid." }), { status: 422 });
    console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
    await (await import("../lib/mailerlite")).subscribeToMailerLite("sam.reyes@example.com", "Sam Reyes");
    Object.assign(console, { error: live.error });
    globalThis.fetch = live.fetch;
    if (live.key === undefined) delete process.env.MAILERLITE_API_KEY;
    else process.env.MAILERLITE_API_KEY = live.key;
    check("a newsletter sign-up the service refuses is logged by its status alone", logged.length === 1 && logged[0] === "MailerLite subscribe failed (422)", logged);
    check("…and so is a sign-in link that could not be made", code("src/lib/supabase/enrollmentActions.ts").includes('console.error("Failed to generate activation link (status", magicError?.status ?? "n/a", ")");') && !/console\.\w+\([^;]*magicError\?\.message/.test(code("src/lib/supabase/enrollmentActions.ts")));
  }

  // ── 8. The admin fields left over ──────────────────────────────────────────
  console.log("\n8. Four more admin fields");
  {
    const bookings = code("src/app/api/assessment/admin/bookings/route.ts");
    check("the bookings list takes a real calendar day or none, else a 400, before any read", bookings.includes('if (date !== undefined && !isCalendarDate(date)) {\n    return NextResponse.json({ error: "Enter the date as YYYY-MM-DD." }, { status: 400 });') && bookings.indexOf("isCalendarDate(date)") < bookings.indexOf("listBookings(") && bookings.indexOf("await getAdminUser()") < bookings.indexOf("searchParams") && isCalendarDate("2027-01-09") && ["2027-02-30", "2027-1-9", "today", "2027-01-09' or 1=1", ""].every((d) => !isCalendarDate(d)));
    const detail = code("src/app/api/admin/cohorts/[id]/route.ts");
    const get = detail.slice(detail.indexOf("export async function GET("), detail.indexOf("export async function POST("));
    const post = detail.slice(detail.indexOf("export async function POST("));
    check("a cohort address that carries no id is a 404 before any read, on both handlers", get.indexOf("if (adminId(id) === null) {") !== -1 && get.indexOf("if (adminId(id) === null) {") < get.indexOf("readCohortForAdmin(id)") && post.indexOf("if (adminId(id) === null) {") !== -1 && post.indexOf("if (adminId(id) === null) {") < post.indexOf("await req.json()") && /if \(adminId\(id\) === null\) \{\s+return NextResponse\.json\(\{ error: "[^"]+" \}, \{ status: 404 \}\);/.test(post) && ["a b", "x'; drop table cohorts; --", "../etc", "", "x".repeat(201), "%00"].every((v) => adminId(v) === null) && adminId("bootcamps-winter-2027-01-16") !== null);

    const edit = { action: "update", label: "  Winter Saturday  ", locationLabel: "  Court 2 ", startDate: " 2027-01-16 ", weeks: "6", priceCents: " 21000 ", capacityMin: "3", capacityMax: 6, visibility: "public", inviteHoldHours: "48", makeupMaxWeeks: "2", sessions: [{ day: " Sat", start: "12:00 ", end: " 13:00", extra: "x" }], levelMin: " 3 ", levelMax: "3.5", paymentMode: "card", somethingElse: "x" };
    const stored = { capacityMin: 3, capacityMax: 6, priceCents: 21000, paymentMode: "etransfer" as "card" | "etransfer", levelMin: 2, levelMax: 3 };
    check("an edit writes the values it weighed, trimmed and as numbers, and nothing it was not asked for", cohortUpdateRefusal(edit, stored) === null && JSON.stringify(cohortUpdatePatch(edit)) === JSON.stringify({ label: "Winter Saturday", locationLabel: "Court 2", startDate: "2027-01-16", weeks: 6, priceCents: 21000, capacityMin: 3, capacityMax: 6, inviteHoldHours: 48, makeupMaxWeeks: 2, visibility: "public", sessions: [{ day: "Sat", start: "12:00", end: "13:00" }], levelMin: 3, levelMax: 3.5, paymentMode: "card" }), cohortUpdatePatch(edit));
    check("…a field not sent is not written, a cleared level or note is written empty", JSON.stringify(cohortUpdatePatch({ action: "update", paymentMode: "etransfer" })) === '{"paymentMode":"etransfer"}' && JSON.stringify(cohortUpdatePatch({ action: "update", levelMin: "", levelMax: null, locationLabel: "  ", label: null, weeks: null })) === '{"locationLabel":null,"levelMin":null,"levelMax":null}' && JSON.stringify(cohortUpdatePatch({ action: "update" })) === "{}");
    const upd = detail.slice(detail.indexOf('if (action === "update") {'));
    check("…the route writes that patch, after the check, and no raw field", upd.indexOf("const refusedEdit = cohortUpdateRefusal(body, stored);") < upd.indexOf("const patch = cohortUpdatePatch(body);") && upd.indexOf("const patch = cohortUpdatePatch(body);") < upd.indexOf("updateCohort(id, patch as Partial<CohortInput>)") && !/patch\[\w+\] = body\[/.test(upd) && !/patch\.\w+ = body\./.test(upd));

    const at = { start_time: "09:00:00", end_time: "11:00:00" };
    check("a block's start sent alone, or its end alone, is weighed against the stored other end", blockTimesRefusal({ startTime: "11:30" }, at) === "End time must be after start time." && blockTimesRefusal({ startTime: "11:00" }, at) === "End time must be after start time." && blockTimesRefusal({ startTime: "10:40" }, at) === null && blockTimesRefusal({ endTime: "08:30" }, at) === "End time must be after start time." && blockTimesRefusal({ endTime: "09:00" }, at) === "End time must be after start time." && blockTimesRefusal({ endTime: " 09:20 " }, at) === null);
    check("…both sent, or neither, is the pair check's own business", blockTimesRefusal({ startTime: "12:00", endTime: "13:00" }, at) === null && blockTimesRefusal({ notes: "Bring water" }, at) === null && blockTimesRefusal({ startTime: null, endTime: null }, at) === null && assessmentBlockRefusal({ startTime: "13:00", endTime: "12:00" }, { requireAll: false }) === "End time must be after start time.");
    const blockRoute = code("src/app/api/assessment/admin/blocks/[id]/route.ts");
    check("…the route reads the stored block for it, before the write, and a block that is not there is a 404", blockRoute.indexOf("const stored = await getBlockTimes(id);") !== -1 && blockRoute.indexOf("const stored = await getBlockTimes(id);") < blockRoute.indexOf("updateBlock(id, {") && blockRoute.indexOf("blockTimesRefusal(body, stored)") < blockRoute.indexOf("updateBlock(id, {") && blockRoute.includes('if (!stored) return NextResponse.json({ error: "Block not found." }, { status: 404 });') && blockRoute.indexOf("assessmentBlockRefusal(body, { requireAll: false })") < blockRoute.indexOf("getBlockTimes(id)"));

    const sql = read("supabase/migrations/0017_cohorts_read_open_or_own.sql");
    check("0017's header says what a signed-out read gets: a permission error, before and after", /signed-out visitors \(the anon role has no read rule\s+-- of its own on either table, and a read by it ends in a permission error\s+-- from is_admin\(\)/.test(sql) && !/reads nothing, as before/.test(sql));
    const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
    check("the test that runs every route with such a name is in npm test", scripts.test.split(" && npx tsx src/scripts/test-name-refusals.ts").length === 2);
    check("this file runs in npm test, once", scripts.test.includes(" && npx tsx src/scripts/test-hardening-headers.ts") && scripts.test.split("test-hardening-headers").length === 2 && scripts["check:overflow"] === "npx tsx src/scripts/check-overflow.ts");
  }

  console.log(failed === 0 ? "\nAll hardening checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
