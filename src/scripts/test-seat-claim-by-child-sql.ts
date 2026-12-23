// A spot held for one child stays that child's (backlog #129, migration 0019).
//
// Runs the migrations' own SQL on a real Postgres inside this process
// (PGlite), as test-seat-holds-sql.ts does: 0014, then 0016, then 0019
// twice. Each case is put to the database function and to its TypeScript
// twin (planSeatClaim) on the same rows, and the two must give the same
// answer: before 0019 by the rule 0016 left, after it by the new one.
//
// The case that started it: one seat left, held for an invited child, and a
// sibling signed up under the same email. Before 0019 the sibling takes the
// seat; after it the sibling is told the seat is held, and the invited child
// still gets it.
//
// An edited name (fix round 129a): 0019 reads the invited child's name typed
// another way as the site does. Its public.same_child_name() and the code's
// sameChildName are put the same pairs of names and must give the same
// answer on every one; and a family with no link who edited the invited
// child's name still gets her last seat, as 0016 gave it.
//
// A name's exact key (fix round 133a): 0019 writes it in the small letters
// the site writes it in, not in the database's own lower(). A seat held
// for a typed name goes to that name in capitals too, and a paid player is
// one seat, with a dotted capital I, a sharp s or a Greek final sigma in it.
//
// A name's spaces (fix round 133b): 0019 reads them by the site's list, not
// by the database's own. The same holds with a no-break space, a figure
// space, a narrow no-break space, an ideographic space or U+FEFF in a name.
//
//   npx tsx src/scripts/test-seat-claim-by-child-sql.ts

import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { planSeatClaim, seatKey, type OpenInvitation, type SeatClaim, type SeatHold } from "../lib/seatHolds";
import { sameChildName } from "../lib/childName";
import { npmTestRuns } from "./run-tests.mjs";

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) console.log(`  ✓ ${name}`);
  else {
    failed++;
    console.error(`  ✗ ${name}`, detail === undefined ? "" : JSON.stringify(detail));
  }
}

const ROOT = process.cwd();
const migration = (name: string) =>
  readFileSync(join(ROOT, "supabase/migrations", name), "utf8").replace(/\r\n/g, "\n");

/** What the migrations build on, cut to the columns read here. */
const BEFORE = `
  create role anon;
  create role authenticated;
  create role service_role;
  create table public.cohorts (id text primary key);
  create table public.participants (id uuid primary key default gen_random_uuid(), full_name text);
  create table public.cohort_invites (
    id uuid primary key default gen_random_uuid(),
    cohort_id text not null references public.cohorts(id),
    email text not null,
    status text not null default 'invited',
    participant_id uuid references public.participants(id),
    invited_at timestamptz not null default now(),
    expires_at timestamptz not null,
    payment_method text,
    payment_note text
  );
  create table public.enrollments (
    id uuid primary key default gen_random_uuid(),
    user_id uuid,
    cohort_id text not null,
    contact_email text,
    participant_name text,
    status text default 'pending'
  );
`;

type Row = Record<string, unknown>;
type Answer = { held: boolean; by?: string; seats?: { key: string; id: string; credit: string | null }[] };
type Rule = "0016" | "0019";

const lit = (value: string | null) => (value === null ? "null" : `'${value.replace(/'/g, "''")}'`);
const textArray = (values: readonly string[]) => `array[${values.map(lit).join(", ")}]::text[]`;
const uuidArray = (values: readonly string[] | null) =>
  values === null ? "null::uuid[]" : `array[${values.map(lit).join(", ")}]::uuid[]`;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(String(v)).toISOString());

const C = "c-winter";
const MUM = "mum@example.com";
const GRAN = "gran@example.com";
const OTHER = "other@example.com";
const AVA = uuid(1);
const CAL = uuid(2);
const AVA_KEY = `p:${AVA}`;
const I_AVA = uuid(101);
const I_AVA_2 = uuid(102);
const I_OPEN = uuid(103);
const I_TYPED = uuid(104);
const I_CAL = uuid(105);

type Seed = { id: string; email: string; participant_id?: string | null; player_name?: string | null; invited_at?: string };
type Claim = { email: string; seatKeys: string[]; capacity: number; inviteIds?: string[]; kind?: "card" | "etransfer" };

async function main() {
  const db = new PGlite();
  await db.exec(BEFORE);
  const rows = async <T extends Row = Row>(sql: string): Promise<T[]> => (await db.query<T>(sql)).rows;
  await db.exec(migration("0014_seat_holds.sql"));
  await db.exec(migration("0016_paid_rows_each_a_seat.sql"));

  async function reset(invites: Seed[] = []) {
    await db.exec("delete from public.seat_holds; delete from public.cohort_invites; delete from public.enrollments; delete from public.participants; delete from public.cohorts;");
    await db.exec(`insert into public.cohorts (id) values (${lit(C)});`);
    await db.exec(`insert into public.participants (id, full_name) values (${lit(AVA)}, 'Ava  Reyes'), (${lit(CAL)}, 'Cal Reyes');`);
    let n = 0;
    for (const i of invites) {
      await db.exec(
        `insert into public.cohort_invites (id, cohort_id, email, status, participant_id, invited_at, expires_at, player_name)
         values (${lit(i.id)}, ${lit(C)}, ${lit(i.email)}, 'invited', ${lit(i.participant_id ?? null)},
                 ${lit(i.invited_at ?? `2026-12-01T10:0${n++}:00Z`)}, '2099-01-01T00:00:00Z', ${lit(i.player_name ?? null)});`
      );
    }
  }

  let serial = 7000;
  /** One claim, put to the database function and to its twin on the same rows. */
  async function claim(c: Claim, rule: Rule): Promise<Answer & { agrees: boolean }> {
    const expires = new Date(Date.now() + 35 * 60 * 1000);
    const holds = (await rows<Row>("select * from public.seat_holds")).map(
      (r): SeatHold => ({
        id: String(r.id),
        cohort_id: String(r.cohort_id),
        email: String(r.email),
        seat_key: String(r.seat_key),
        kind: r.kind as SeatHold["kind"],
        status: r.status as SeatHold["status"],
        expires_at: iso(r.expires_at) as string,
        paid_at: iso(r.paid_at),
        credit_booking_id: (r.credit_booking_id as string | null) ?? null,
        invite_id: (r.invite_id as string | null) ?? null,
      })
    );
    const invites = (
      await rows<Row>(
        `select i.*, p.full_name as participant_name from public.cohort_invites i
           left join public.participants p on p.id = i.participant_id where i.cohort_id = ${lit(C)}`
      )
    ).map(
      (r): OpenInvitation => ({
        id: String(r.id),
        cohort_id: String(r.cohort_id),
        email: String(r.email),
        status: String(r.status),
        expires_at: iso(r.expires_at) as string,
        invited_at: iso(r.invited_at),
        participant_id: (r.participant_id as string | null) ?? null,
        player_name: (r.player_name as string | null) ?? null,
        participant_name: (r.participant_name as string | null) ?? null,
      })
    );
    const [{ answer }] = await rows<{ answer: Answer }>(
      `select public.claim_seat_holds(${lit(C)}, ${lit(c.email)}, ${lit(c.kind ?? "card")}, ${textArray(c.seatKeys)},
              null::uuid[], ${c.capacity}, 0, ${lit(expires.toISOString())}::timestamptz,
              ${c.inviteIds ? uuidArray(c.inviteIds) : "null::uuid[]"}) as answer`
    );
    const twinClaim: SeatClaim = {
      cohortId: C,
      email: c.email,
      kind: c.kind ?? "card",
      seatKeys: c.seatKeys,
      capacityMax: c.capacity,
      paidSeats: 0,
      expiresAt: expires,
      inviteIds: c.inviteIds,
    };
    const twin = planSeatClaim(holds, twinClaim, new Date(), () => uuid(++serial), invites, rule);
    const agrees =
      twin.held === answer.held &&
      (twin.held
        ? JSON.stringify(twin.seats.map((s) => s.key)) === JSON.stringify((answer.seats ?? []).map((s) => s.key))
        : twin.by === answer.by);
    return { ...answer, agrees };
  }

  const avaInvited: Seed = { id: I_AVA, email: MUM, participant_id: AVA };

  /** The cases, by the rule the database has. */
  async function cases(rule: Rule) {
    const fixed = rule === "0019";

    console.log(`\nOne seat left, held for Ava (${rule})`);
    {
      await reset([avaInvited]);
      const ben = await claim({ email: MUM, seatKeys: ["n:ben reyes"], capacity: 1 }, rule);
      check(
        fixed
          ? "her brother, under the same email, is told the seat is held for an invitation"
          : "before 0019 her brother, under the same email, takes it",
        fixed ? ben.held === false && ben.by === "invite" : ben.held === true,
        ben
      );
      check("…and the rule in the code answers the same", ben.agrees, ben);
      const ava = await claim({ email: MUM, seatKeys: [AVA_KEY], capacity: 1 }, rule);
      check(
        fixed ? "…and Ava still gets her seat" : "…and Ava is then turned away from the seat held for her",
        fixed ? ava.held === true : ava.held === false,
        ava
      );
      check("…the rule in the code the same", ava.agrees, ava);
    }

    console.log(`\nThe invited child herself (${rule})`);
    {
      await reset([avaInvited]);
      const byId = await claim({ email: MUM, seatKeys: [AVA_KEY], capacity: 1 }, rule);
      check("Ava, picked from the account, gets the seat held for her", byId.held === true && byId.agrees, byId);
      await reset([avaInvited]);
      const byName = await claim({ email: MUM, seatKeys: ["n:ava reyes"], capacity: 1 }, rule);
      check("…and typed by her name on file, whatever its spacing and capitals", byName.held === true && byName.agrees, byName);
      await reset([{ id: I_TYPED, email: MUM, player_name: " ava   REYES " }]);
      const typed = await claim({ email: MUM, seatKeys: ["n:ava reyes"], capacity: 1 }, rule);
      check("a seat held for a typed name goes to that name", typed.held === true && typed.agrees, typed);
      const again = await claim({ email: MUM, seatKeys: ["n:ava reyes"], capacity: 1 }, rule);
      check("…and a second press renews it", again.held === true && again.agrees, again);
      // Her name edited, and no link: the same first name, a middle initial
      // added. 0016 gives any spot under the email to the family; 0019 must
      // know her by the edited name, or it refuses her the seat held for her.
      for (const typedName of ["ava m. reyes", "ava reyes-smith", "ava reyess", "ava maria reyes"]) {
        await reset([avaInvited]);
        const editedName = await claim({ email: MUM, seatKeys: [`n:${typedName}`], capacity: 1 }, rule);
        check(`…and typed "${typedName}", with no link: still the seat held for her`, editedName.held === true && editedName.agrees, editedName);
      }
      await reset([avaInvited]);
      const eva = await claim({ email: MUM, seatKeys: ["n:eva reyes"], capacity: 1 }, rule);
      check(
        fixed ? "…another first name is another child: told the seat is held" : "…before 0019 another first name takes it too",
        (fixed ? eva.held === false && eva.by === "invite" : eva.held === true) && eva.agrees,
        eva
      );
      // A seat held for a typed name is that exact name's, as on the site.
      await reset([{ id: I_TYPED, email: MUM, player_name: "Ava Reyes" }]);
      const typedSeat = await claim({ email: MUM, seatKeys: ["n:ava m. reyes"], capacity: 1 }, rule);
      check(
        fixed ? "a seat held for a typed name is not an edited name's" : "before 0019 a seat held for a typed name goes to any name under the email",
        (fixed ? typedSeat.held === false && typedSeat.by === "invite" : typedSeat.held === true) && typedSeat.agrees,
        typedSeat
      );
      await reset([{ id: I_TYPED, email: MUM, player_name: "Ava Reyes" }]);
      const brother = await claim({ email: MUM, seatKeys: ["n:ben reyes"], capacity: 1 }, rule);
      check(
        fixed ? "…and never to her brother" : "…and before 0019 to her brother too",
        (fixed ? brother.held === false && brother.by === "invite" : brother.held === true) && brother.agrees,
        brother
      );
    }

    console.log(`\nAn invitation that names nobody (${rule})`);
    {
      await reset([{ id: I_OPEN, email: MUM }]);
      const ben = await claim({ email: MUM, seatKeys: ["n:ben reyes"], capacity: 1 }, rule);
      check("is the family's to use for any child, as it was", ben.held === true && ben.agrees, ben);
      await reset([{ id: I_OPEN, email: MUM }]);
      const two = await claim({ email: MUM, seatKeys: ["n:ben reyes", "n:dee reyes"], capacity: 1 }, rule);
      check("…for one child, never two", two.held === false && two.agrees, two);
    }

    console.log(`\nThe whole family at once (${rule})`);
    {
      await reset([avaInvited]);
      const both = await claim({ email: MUM, seatKeys: ["n:ben reyes", AVA_KEY], capacity: 2 }, rule);
      check("Ben and Ava, two seats left, one held for Ava: both are held", both.held === true && both.agrees, both);
      await reset([avaInvited, { id: I_CAL, email: MUM, participant_id: CAL }]);
      const three = await claim({ email: MUM, seatKeys: ["n:ben reyes", AVA_KEY], capacity: 2 }, rule);
      check(
        fixed
          ? "with a second seat held for Cal, Ben has none to take"
          : "before 0019, Ben takes the seat held for Cal",
        (fixed ? three.held === false && three.by === "invite" : three.held === true) && three.agrees,
        three
      );
      await reset([avaInvited, { id: I_AVA_2, email: MUM, participant_id: AVA }]);
      const twice = await claim({ email: MUM, seatKeys: [AVA_KEY], capacity: 1 }, rule);
      check("two invitations to Ava are one seat, and hers", twice.held === true && twice.agrees, twice);
    }

    console.log(`\nA relative, with Ava's link (${rule})`);
    {
      await reset([avaInvited]);
      const gran = await claim({ email: GRAN, seatKeys: ["n:ava reyes"], capacity: 1, inviteIds: [I_AVA] }, rule);
      check("pays for Ava's held seat from her own email", gran.held === true && gran.agrees, gran);
      await reset([avaInvited]);
      const stranger = await claim({ email: OTHER, seatKeys: ["n:zed"], capacity: 1 }, rule);
      check("another family is told the seat is held", stranger.held === false && stranger.by === "invite" && stranger.agrees, stranger);
    }

    console.log(`\nA brother's checkout beside Ava's invitation (${rule})`);
    {
      await reset([avaInvited]);
      const ben = await claim({ email: MUM, seatKeys: ["n:ben reyes"], capacity: 2 }, rule);
      check("two seats left: Ben takes the one that is not held", ben.held === true && ben.agrees, ben);
      const stranger = await claim({ email: OTHER, seatKeys: ["n:zed"], capacity: 2 }, rule);
      check(
        fixed
          ? "…and Ava's stays held: another family cannot take it"
          : "…and before 0019 his checkout hid Ava's seat: another family takes it",
        (fixed ? stranger.held === false && stranger.by === "invite" : stranger.held === true) && stranger.agrees,
        stranger
      );
      if (fixed) {
        const ava = await claim({ email: MUM, seatKeys: [AVA_KEY], capacity: 2 }, rule);
        check("…and Ava takes it", ava.held === true && ava.agrees, ava);
      }
      await reset([avaInvited]);
      const hers = await claim({ email: MUM, seatKeys: ["n:ava reyes"], capacity: 2 }, rule);
      const next = await claim({ email: OTHER, seatKeys: ["n:zed"], capacity: 2 }, rule);
      check("Ava's own checkout is her invited seat, counted once", hers.held === true && next.held === true && hers.agrees && next.agrees, { hers, next });
      // Her own checkout under her name edited is her invited seat too.
      await reset([avaInvited]);
      const hersEdited = await claim({ email: MUM, seatKeys: ["n:ava m. reyes"], capacity: 2 }, rule);
      const nextEdited = await claim({ email: OTHER, seatKeys: ["n:zed"], capacity: 2 }, rule);
      check("…and so is her checkout with her name edited: counted once", hersEdited.held === true && nextEdited.held === true && hersEdited.agrees && nextEdited.agrees, { hersEdited, nextEdited });
      await reset([{ id: I_OPEN, email: MUM }]);
      const open = await claim({ email: MUM, seatKeys: ["n:ben reyes"], capacity: 2 }, rule);
      const after = await claim({ email: OTHER, seatKeys: ["n:zed"], capacity: 2 }, rule);
      check("a checkout under an invitation that names nobody is that invitation, as it was", open.held === true && after.held === true && open.agrees && after.agrees, { open, after });
    }
  }

  await cases("0016");

  console.log("\n0019 runs, and runs again");
  {
    await db.exec(migration("0019_seat_held_for_its_child.sql"));
    await db.exec(migration("0019_seat_held_for_its_child.sql"));
    const file = migration("0019_seat_held_for_its_child.sql");
    const verify = file.split("-- verify:")[1].replace(/^--.*$/gm, "");
    const [v] = await rows(verify);
    check(
      "its verify block reads as the file says it should",
      v.claim_function === true &&
        v.keeps_a_childs_spot === true &&
        v.takes_an_edited_name === true &&
        v.counts_each_paid_row === true &&
        v.keys_in_table_letters === true &&
        v.keys_in_listed_spaces === true &&
        v.claim_security_definer === true &&
        v.anon_can_claim === false &&
        v.authenticated_can_claim === false &&
        v.service_role_can_claim === true &&
        v.same_child_function === true &&
        v.same_child_rule === true &&
        v.exact_name_function === true &&
        v.exact_name_key === true &&
        v.plain_spaces_function === true &&
        v.exact_name_spaces === true &&
        v.anon_can_compare === false &&
        v.authenticated_can_compare === false &&
        v.service_role_can_compare === true &&
        v.anon_can_key === false &&
        v.authenticated_can_key === false &&
        v.service_role_can_key === true &&
        v.anon_can_space === false &&
        v.authenticated_can_space === false &&
        v.service_role_can_space === true &&
        Object.keys(v).length === 25,
      v
    );
    const body = file.split("-- verify:")[0].replace(/^\s*--.*$/gm, "");
    check(
      "it replaces the claim function and adds the name rule, a name's small letters and a name's spaces, and nothing else: no table, column, index or policy",
      !/\b(create\s+table|alter\s+table|create\s+(unique\s+)?index|drop\s|create\s+policy|truncate|insert\s+into|update\s+public|delete\s+from)/i.test(
        body.split("create or replace function public.claim_seat_holds")[0]
      ) &&
        !/\b(create\s+table|alter\s+table|create\s+(unique\s+)?index|drop\s|create\s+policy|truncate)/i.test(body) &&
        (body.match(/create or replace function/gi) ?? []).length === 4 &&
        (body.match(/create or replace function public\.(claim_seat_holds|same_child_name|name_small_letters|name_plain_spaces)\(/gi) ?? []).length === 4,
      null
    );
    const [{ n: helpers }] = await rows<{ n: number }>("select count(*)::int as n from pg_proc where proname = 'same_child_name'");
    check("…one name rule, not a second beside it", Number(helpers) === 1, helpers);
    const [{ n: keyHelpers }] = await rows<{ n: number }>("select count(*)::int as n from pg_proc where proname = 'name_small_letters'");
    check("…and one function for a name's small letters", Number(keyHelpers) === 1, keyHelpers);
    const [{ n: spaceHelpers }] = await rows<{ n: number }>("select count(*)::int as n from pg_proc where proname = 'name_plain_spaces'");
    check("…and one for a name's spaces", Number(spaceHelpers) === 1, spaceHelpers);
    const [{ n }] = await rows<{ n: number }>("select count(*)::int as n from pg_proc where proname = 'claim_seat_holds'");
    check("…and leaves one claim function, not a second beside it", Number(n) === 1, n);
  }

  await cases("0019");

  console.log("\nThe same child, typed another way: the database's rule and the code's, on the same names");
  {
    const names = [
      "Ava Reyes", "ava reyes", "  Ava   Reyes ", "AVA REYES", "Ava M. Reyes", "Ava M Reyes", "Ava Marie Reyes", "Ava Maria Reyes",
      "Ava Reyes-Smith", "ava reyes smith", "Ava Reyess", "Ava Reyez", "Ava Reye", "Ava R", "Ava R.", "Ava", "A Reyes", "A. Reyes",
      "Eva Reyes", "Avah Reyes", "Ben Reyes", "Ava Smith", "Ava Lee", "Ava Leo", "Ava Lees", "Reyes Ava", "Ava Reyes Reyes",
      "Zoë Reyes", "Zoe Reyes", "ZOË REYES", "Zoé Reyes", "José María Núñez", "Jose Maria Nunez", "Jose M. Nunez", "Jose Nunes",
      "Seán O'Brien", "Sean O’Brien", "Sean OBrien", "Sean O Brien", "Sean Brien", "Anne-Marie Côté", "Anne Marie Cote", "Anne Cote",
      "Anne M. Cote", "Mary Jane Van Der Berg", "Mary Van Berg", "Mary J. V. Berg", "Mary Berg Van", "Li Wei", "Li Wey", "Li W",
      "Ava Reyes Jr.", "Ava Reyes 2", "Ava_Reyes", "Ava, Reyes", "Ava (Avie) Reyes", "Dr. Ava Reyes", "Ava Reyes – Smith",
      "Ava\tReyes", "Ava Reyes!", "Avá Reyès", "Ava  M.  R.", "Ava M R", "Ava R M", "Ava Rey", "Ava Reyesa", "Ava Reys",
      "Ava\u00b7Reyes", "Ava \u00abAvie\u00bb Reyes", "Ava\u0085Reyes", "Ava\u00a0Reyes", "Abcd Efgh", "Abcd Efgx", "Abcd Efg", "Abcd Efghi", "Abcd Xfgh", "Abcd Efhg", "", " ", "-", "…", "'",
      // Scripts where a vowel or a sound is a combining mark (fix round 129b):
      // the mark is part of the name, so two names that differ by one are
      // two children, in the database's rule and in the code's alike.
      "सीमा शर्मा", "सोमा शर्मा", "सीमा शर्म", "सीमा", "सीमा श. शर्मा", "शर्मा सीमा", "शर्मा सोमा",
      "রিমা দাস", "রুমা দাস", "மீனா குமார்", "மோனா குமார்", "மீனா குமர்",
      "สมชาย ใจดี", "สมชัย ใจดี", "مُحَمَّد علي", "محمد علي", "מֹשֶׁה כהן", "משה כהן",
      "ながの はな", "なかの はな", "김 민준", "김 민춘", "Nguyễn Văn An", "Nguyen Van An",
    ];
    const answers = await rows<{ a: string; b: string; same: boolean | null }>(
      `select a.n as a, b.n as b, public.same_child_name(a.n, b.n) as same
         from unnest(${textArray(names)}) as a(n) cross join unnest(${textArray(names)}) as b(n)`
    );
    const differ = answers.filter((r) => r.same !== sameChildName(r.a, r.b)).map((r) => [r.a, r.b, r.same]);
    check(`${answers.length} pairs of names: the two give the same answer on every one`, answers.length === names.length * names.length && differ.length === 0, differ.slice(0, 12));
    const yes = answers.filter((r) => r.same === true && r.a !== r.b).length;
    const no = answers.filter((r) => r.same === false).length;
    check("…and the pairs hold many of both answers", yes > 100 && no > 1000, { yes, no });
    // The names a mark sets apart: each pair is two children, on both sides.
    const apart: [string, string][] = [
      ["सीमा शर्मा", "सोमा शर्मा"],
      ["রিমা দাস", "রুমা দাস"],
      ["மீனா குமார்", "மோனா குமார்"],
      ["สมชาย ใจดี", "สมชัย ใจดี"],
      ["ながの はな", "なかの はな"],
    ];
    const asOne = apart.filter(
      ([a, b]) => sameChildName(a, b) || answers.find((r) => r.a === a && r.b === b)?.same !== false || !sameChildName(a, a) || !sameChildName(b, b)
    );
    check("…two names a combining mark sets apart are two children, in the code as in the database (the code took them for one)", asOne.length === 0, asOne);
    check(
      "…and a Latin accent is still no difference",
      sameChildName("Zoë Reyes", "Zoe Reyes") && sameChildName("Nguyễn Văn An", "Nguyen Van An") && answers.find((r) => r.a === "Nguyễn Văn An" && r.b === "Nguyen Van An")?.same === true
    );
    const [nulls] = await rows<{ a: boolean; b: boolean; c: boolean }>(
      "select public.same_child_name(null, 'Ava Reyes') as a, public.same_child_name('Ava Reyes', null) as b, public.same_child_name(null, null) as c"
    );
    check("…no name is nobody's: false, never an error", nulls.a === false && nulls.b === false && nulls.c === false && !sameChildName(null, "Ava Reyes") && !sameChildName(null, null), nulls);
    const [may] = await rows<{ anon: boolean; authed: boolean; server: boolean }>(
      `select has_function_privilege('anon', 'public.same_child_name(text, text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.same_child_name(text, text)', 'execute') as authed,
              has_function_privilege('service_role', 'public.same_child_name(text, text)', 'execute') as server`
    );
    check("only the server may call it", may.anon === false && may.authed === false && may.server === true, may);
  }

  console.log("\nA name's exact key: the database writes it as the site does (0019)");
  {
    // The site's key for the typed name, put to a seat held for the same
    // name in capitals. The database's own lower() wrote another key for
    // each of these, and the family was told the seat was held.
    const typedTwoWays: [string, string, string][] = [
      ["a dotted capital I", "İPEK IŞIK", "İpek Işik"],
      ["a capital sharp s", "ANNA STRAẞE", "Anna Straße"],
      ["a Greek final sigma", "ΝΙΚΟΣ ΠΑΠΠΑΣ", "Νικος Παππας"],
      ["an accent on a capital", "ÉMILE ROUX", "Émile Roux"],
    ];
    for (const [why, onSeat, typed] of typedTwoWays) {
      await reset([{ id: I_TYPED, email: MUM, player_name: onSeat }]);
      const own = await claim({ email: MUM, seatKeys: [seatKey({ name: typed })], capacity: 1 }, "0019");
      check(`a seat held for a typed name with ${why} goes to that name, typed in small letters`, own.held === true && own.agrees, { onSeat, typed, key: seatKey({ name: typed }), own });
      await reset([{ id: I_TYPED, email: MUM, player_name: typed }]);
      const back = await claim({ email: MUM, seatKeys: [seatKey({ name: onSeat })], capacity: 1 }, "0019");
      check("…and the other way round", back.held === true && back.agrees, { key: seatKey({ name: onSeat }), back });
    }
    await reset([{ id: I_TYPED, email: MUM, player_name: "İpek Işık" }]);
    const other = await claim({ email: MUM, seatKeys: [seatKey({ name: "Ipek Isik" })], capacity: 1 }, "0019");
    check("…a typed name's seat is still that exact name's: without the dots it is another name", other.held === false && other.by === "invite" && other.agrees, other);
    // A paid player is one seat: the paid invitation and the paid sign-up
    // row carry the one name, in capitals and in small letters.
    for (const [why, onSeat, typed] of typedTwoWays) {
      await reset();
      await db.exec(
        `insert into public.cohort_invites (id, cohort_id, email, status, expires_at, player_name, payment_method)
           values (${lit(uuid(120))}, ${lit(C)}, ${lit(OTHER)}, 'paid', '2099-01-01T00:00:00Z', ${lit(onSeat)}, 'etransfer');
         insert into public.enrollments (cohort_id, contact_email, participant_name, status) values (${lit(C)}, ${lit(OTHER)}, ${lit(typed)}, 'paid');`
      );
      const next = await claim({ email: MUM, seatKeys: ["n:ben reyes"], capacity: 2 }, "0019");
      check(`a paid player with ${why} in the name is one seat, not two: the next family gets the other`, next.held === true, next);
      const full = await claim({ email: GRAN, seatKeys: ["n:zed"], capacity: 2 }, "0019");
      check("…and the group is then full", full.held === false && full.by === "payment", full);
    }
    const [may] = await rows<{ anon: boolean; authed: boolean; server: boolean }>(
      `select has_function_privilege('anon', 'public.name_small_letters(text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.name_small_letters(text)', 'execute') as authed,
              has_function_privilege('service_role', 'public.name_small_letters(text)', 'execute') as server`
    );
    check("only the server may call it", may.anon === false && may.authed === false && may.server === true, may);
  }

  console.log("\nA name's spaces: the database reads them as the site does (0019)");
  {
    // The site's key for the name typed with a plain space, put to a seat
    // held for the same name with another space in it. The database's own
    // \\s and trim() did not know these, wrote another key, and the family
    // was told the seat was held.
    const spacedTwoWays: [string, string, string][] = [
      ["a no-break space (U+00A0)", "Ava\u00a0Marie", "Ava Marie"],
      ["a figure space (U+2007)", "Ava\u2007Marie", "Ava Marie"],
      ["a narrow no-break space (U+202F)", "Ava\u202fMarie", "Ava Marie"],
      ["an ideographic space (U+3000)", "\u7530\u4e2d\u3000\u82b1\u5b50", "\u7530\u4e2d \u82b1\u5b50"],
      ["U+FEFF", "Ava\ufeffMarie", "ava marie"],
      ["a no-break space at its end and two inside", "Ava\u00a0\u00a0Marie\u00a0", "Ava Marie"],
    ];
    for (const [why, onSeat, typed] of spacedTwoWays) {
      await reset([{ id: I_TYPED, email: MUM, player_name: onSeat }]);
      const own = await claim({ email: MUM, seatKeys: [seatKey({ name: typed })], capacity: 1 }, "0019");
      check(`a seat held for a typed name with ${why} goes to that name, typed with a plain space`, own.held === true && own.agrees, { onSeat, typed, key: seatKey({ name: typed }), own });
      await reset([{ id: I_TYPED, email: MUM, player_name: typed }]);
      const back = await claim({ email: MUM, seatKeys: [seatKey({ name: onSeat })], capacity: 1 }, "0019");
      check("…and the other way round", back.held === true && back.agrees, { key: seatKey({ name: onSeat }), back });
    }
    await reset([{ id: I_TYPED, email: MUM, player_name: "Ava\u00a0Marie" }]);
    const other = await claim({ email: MUM, seatKeys: [seatKey({ name: "AvaMarie" })], capacity: 1 }, "0019");
    check("…a typed name's seat is still that exact name's: with no space at all it is another name", other.held === false && other.by === "invite" && other.agrees, other);
    // An invitation sent to the email alone names nobody, whatever spaces
    // stand in its name: any player of the family may take it.
    await reset([{ id: I_OPEN, email: MUM, player_name: "\u00a0\u3000\ufeff" }]);
    const anyone = await claim({ email: MUM, seatKeys: ["n:ben reyes"], capacity: 1 }, "0019");
    check("an invitation whose name is spaces alone names nobody, as an empty one does", anyone.held === true && anyone.agrees, anyone);
    // A paid player is one seat: the paid invitation and the paid sign-up
    // row carry the one name, one with the other space in it.
    for (const [why, onSeat, typed] of spacedTwoWays) {
      await reset();
      await db.exec(
        `insert into public.cohort_invites (id, cohort_id, email, status, expires_at, player_name, payment_method)
           values (${lit(uuid(120))}, ${lit(C)}, ${lit(OTHER)}, 'paid', '2099-01-01T00:00:00Z', ${lit(onSeat)}, 'etransfer');
         insert into public.enrollments (cohort_id, contact_email, participant_name, status) values (${lit(C)}, ${lit(OTHER)}, ${lit(typed)}, 'paid');`
      );
      const next = await claim({ email: MUM, seatKeys: ["n:ben reyes"], capacity: 2 }, "0019");
      check(`a paid player with ${why} in the name is one seat, not two: the next family gets the other`, next.held === true, next);
      const full = await claim({ email: GRAN, seatKeys: ["n:zed"], capacity: 2 }, "0019");
      check("…and the group is then full", full.held === false && full.by === "payment", full);
    }
    const [may] = await rows<{ anon: boolean; authed: boolean; server: boolean }>(
      `select has_function_privilege('anon', 'public.name_plain_spaces(text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.name_plain_spaces(text)', 'execute') as authed,
              has_function_privilege('service_role', 'public.name_plain_spaces(text)', 'execute') as server`
    );
    check("only the server may call it", may.anon === false && may.authed === false && may.server === true, may);
  }

  console.log("\nThe database and the code, on the same rows");
  {
    // A sweep of small groups: every mix of invitations for one family and
    // every claim that family, a relative and another family can make, each
    // after another claim has left its hold. Seeded, so a failure repeats.
    let seed = 129;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const pick = <T,>(list: readonly T[]) => list[rand(list.length)];
    const seedsFor = (): Seed[] => {
      const all: Seed[] = [
        avaInvited,
        { id: I_AVA_2, email: MUM, participant_id: AVA },
        { id: I_CAL, email: MUM, participant_id: CAL },
        { id: I_OPEN, email: MUM },
        { id: I_TYPED, email: MUM, player_name: "Dee Reyes" },
        { id: uuid(106), email: OTHER, player_name: "Zed" },
      ];
      return all.filter(() => rand(2) === 0);
    };
    const keys = [AVA_KEY, "n:ava reyes", "n:ava m. reyes", "n:ava reyess", `p:${CAL}`, "n:cal reyes", "n:cal r", "n:eva reyes", "n:ben reyes", "n:dee reyes", "n:dee r. reyes", "n:zed"];
    const claimFor = (): Claim => {
      const email = pick([MUM, MUM, GRAN, OTHER]);
      const count = 1 + rand(2);
      const seatKeys = [...new Set(Array.from({ length: count }, () => pick(keys)))];
      return {
        email,
        seatKeys,
        capacity: 1 + rand(4),
        kind: pick(["card", "etransfer"] as const),
        ...(rand(3) === 0 ? { inviteIds: [pick([I_AVA, I_CAL, I_OPEN])] } : {}),
      };
    };
    let disagreed: unknown = null;
    let held = 0;
    let refused = 0;
    for (let round = 0; round < 250 && !disagreed; round++) {
      await reset(seedsFor());
      for (let step = 0; step < 3 && !disagreed; step++) {
        const c = claimFor();
        const answer = await claim(c, "0019");
        if (answer.held) held++;
        else refused++;
        if (!answer.agrees) disagreed = { round, step, c, answer };
      }
    }
    check("750 claims on 250 small groups: the two give the same answer every time", disagreed === null, disagreed);
    check("…and the sweep saw both answers often", held > 100 && refused > 100, { held, refused });
  }

  console.log("\nWiring");
  {
    check("npm test runs this file", npmTestRuns("src/scripts/test-seat-claim-by-child-sql.ts"));
  }

  await db.close();
  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll seat-claim-by-child SQL checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
