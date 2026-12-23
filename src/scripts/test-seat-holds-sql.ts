// Run from project root: npx tsx src/scripts/test-seat-holds-sql.ts
//
// Runs the migrations' own SQL on a real Postgres inside this process
// (PGlite: Postgres compiled to WebAssembly, a devDependency; no server, no
// network, nothing outside this process), so `npm test` and CI run the
// database function itself and not only its TypeScript twin (backlog #108):
//
//   0014  claim_seat_holds: two payers at the last seat, invitations capped
//         at the free seats, an invitee paying under another email, expiry,
//         the paid seats counted from the database's own records, one $20
//         reserved once and kept by a renewed hold, a card hold tied to its
//         invitation inside the claim. Every case is also put to the twin
//         (planSeatClaim, src/lib/seatHolds.ts) and the two must agree.
//   0008  run again, it links nobody's row.
//   0011 and 0015  the limits table takes the two new kinds of row only once
//         0015 has run, and a payment flag is written once.
//
// What this cannot show: two claims at the same instant. PGlite is one
// connection, so the claims here run one after the other; the lock that
// orders them (pg_advisory_xact_lock) is taken, and is Postgres's own.
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { npmTestRuns } from "./run-tests.mjs";
import { PGlite } from "@electric-sql/pglite";
import { planSeatClaim, type OpenInvitation, type SeatClaim, type SeatHold } from "../lib/seatHolds";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const migration = (name: string) => read(`supabase/migrations/${name}`);

/** What the migrations build on: the roles Supabase provides and the tables 0001 to 0007 made, cut to the columns read here. */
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

const lit = (value: string | null) => (value === null ? "null" : `'${value.replace(/'/g, "''")}'`);
const textArray = (values: readonly string[]) => `array[${values.map(lit).join(", ")}]::text[]`;
const uuidArray = (values: readonly (string | null)[] | null) =>
  values === null ? "null::uuid[]" : `array[${values.map(lit).join(", ")}]::uuid[]`;

const C1 = "c-winter";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const X = uuid(901);

async function main() {
  const db = new PGlite();
  await db.exec(BEFORE);
  const rows = async <T extends Row = Row>(sql: string): Promise<T[]> => (await db.query<T>(sql)).rows;

  console.log("0014 runs, and runs again, on a real Postgres");
  {
    await db.exec(migration("0014_seat_holds.sql"));
    await db.exec(migration("0014_seat_holds.sql"));
    const verify = migration("0014_seat_holds.sql").split("-- verify:")[1].replace(/^--.*$/gm, "");
    const [v] = await rows(verify);
    check("its verify block reads as the file says it should", v.table_exists === true && v.rls_on === true && Number(v.policies) === 0 && v.live_seat_index === true && v.live_credit_index === true && v.player_name_column === true && v.claim_function === true && v.claim_security_definer === true && v.anon_can_claim === false && v.authenticated_can_claim === false && v.service_role_can_claim === true && Number(v.holds_now) === 0, v);
  }

  /** Empty the tables and seed one group's invitations and paid records. */
  async function reset(seed: { invites?: Row[]; enrollments?: Row[]; participants?: Row[] } = {}) {
    await db.exec("delete from public.seat_holds; delete from public.cohort_invites; delete from public.enrollments; delete from public.participants; delete from public.cohorts;");
    await db.exec(`insert into public.cohorts (id) values (${lit(C1)}), ('c-other');`);
    for (const p of seed.participants ?? []) {
      await db.exec(`insert into public.participants (id, full_name) values (${lit(String(p.id))}, ${lit(String(p.full_name))});`);
    }
    for (const i of seed.invites ?? []) {
      await db.exec(
        `insert into public.cohort_invites (id, cohort_id, email, status, participant_id, invited_at, expires_at, player_name, payment_method)
         values (${lit(String(i.id))}, ${lit(String(i.cohort_id ?? C1))}, ${lit(String(i.email))}, ${lit(String(i.status ?? "invited"))},
                 ${lit((i.participant_id as string | null) ?? null)}, ${lit(String(i.invited_at))}, ${lit(String(i.expires_at ?? "2099-01-01T00:00:00Z"))},
                 ${lit((i.player_name as string | null) ?? null)}, ${lit((i.payment_method as string | null) ?? null)});`
      );
    }
    for (const e of seed.enrollments ?? []) {
      await db.exec(
        `insert into public.enrollments (cohort_id, contact_email, participant_name, status)
         values (${lit(String(e.cohort_id ?? C1))}, ${lit(String(e.contact_email))}, ${lit((e.participant_name as string | null) ?? null)}, ${lit(String(e.status ?? "paid"))});`
      );
    }
  }

  type Claim = {
    cohortId?: string;
    email: string;
    kind?: "card" | "etransfer";
    seatKeys: string[];
    credits?: (string | null)[];
    capacity: number;
    paid?: number;
    minutes?: number;
    inviteIds?: string[];
  };
  let serial = 5000;

  /**
   * One claim, put to the database function and to its TypeScript twin on
   * the same rows. Answers the database's answer, and whether the two agree.
   */
  async function claim(c: Claim): Promise<Answer & { agrees: boolean }> {
    const cohortId = c.cohortId ?? C1;
    const expires = new Date(Date.now() + (c.minutes ?? 35) * 60 * 1000);
    const holdsBefore = (await rows<Row>("select * from public.seat_holds")).map(asHold);
    const invites = (await rows<Row>(`select * from public.cohort_invites where cohort_id = ${lit(cohortId)}`)).map(asInvite);
    // The paid seats as the function settles on them: read from it below.
    const [{ answer }] = await rows<{ answer: Answer }>(
      `select public.claim_seat_holds(${lit(cohortId)}, ${lit(c.email)}, ${lit(c.kind ?? "card")}, ${textArray(c.seatKeys)},
              ${c.credits ? uuidArray(c.credits) : "null::uuid[]"}, ${c.capacity}, ${c.paid ?? 0},
              ${lit(expires.toISOString())}::timestamptz, ${c.inviteIds ? uuidArray(c.inviteIds) : "null::uuid[]"}) as answer`
    );
    const twinClaim: SeatClaim = {
      cohortId,
      email: c.email,
      kind: c.kind ?? "card",
      seatKeys: c.seatKeys,
      creditBookingIds: c.credits,
      capacityMax: c.capacity,
      paidSeats: Math.max(c.paid ?? 0, await paidOnRecord(cohortId)),
      expiresAt: expires,
      inviteIds: c.inviteIds,
    };
    const twin = planSeatClaim(holdsBefore, twinClaim, new Date(), () => uuid(++serial), invites);
    const agrees =
      twin.held === answer.held &&
      (twin.held
        ? JSON.stringify(twin.seats.map((s) => [s.key, s.creditBookingId])) === JSON.stringify((answer.seats ?? []).map((s) => [s.key, s.credit]))
        : twin.by === answer.by);
    return { ...answer, agrees };
  }

  /** The group's paid seats as 0014's own query counts them, read by asking for nothing. */
  async function paidOnRecord(cohortId: string): Promise<number> {
    // Binary search on capacity is overkill: the function answers "held" for
    // one new seat exactly when paid + others + invited + 1 <= capacity, so
    // with no holds and no invitations the smallest capacity that holds is
    // paid + 1. Run inside a transaction that is rolled back.
    const holds = Number((await rows<{ n: number }>(`select count(*)::int as n from public.seat_holds where cohort_id = ${lit(cohortId)} and status = 'held'`))[0].n);
    const open = Number((await rows<{ n: number }>(`select count(*)::int as n from public.cohort_invites where cohort_id = ${lit(cohortId)} and status = 'invited'`))[0].n);
    if (holds > 0 || open > 0) return paidTwin(cohortId);
    for (let capacity = 1; capacity <= 40; capacity++) {
      await db.exec("begin");
      const [{ answer }] = await rows<{ answer: Answer }>(
        `select public.claim_seat_holds(${lit(cohortId)}, 'probe@example.com', 'card', array['n:probe']::text[], null::uuid[], ${capacity}, 0, now() + interval '5 minutes', null::uuid[]) as answer`
      );
      await db.exec("rollback");
      if (answer.held) return capacity - 1;
    }
    return 40;
  }
  /** The same count by the rule's TypeScript side, for cases with holds or invitations in the way. */
  async function paidTwin(cohortId: string): Promise<number> {
    const { paidInviteOf, paidSeatCount } = await import("../lib/paidSeats");
    const inv = await rows<Row>(
      `select i.email, i.status, i.payment_method, i.player_name, coalesce(p.full_name, i.player_name) as name from public.cohort_invites i left join public.participants p on p.id = i.participant_id where i.cohort_id = ${lit(cohortId)}`
    );
    const en = await rows<Row>(`select contact_email, participant_name, status from public.enrollments where cohort_id = ${lit(cohortId)}`);
    return paidSeatCount(
      inv.map((i) => paidInviteOf(i as { email: string; status: string; payment_method: string | null; player_name: string | null }, (i.name as string | null) ?? null)),
      en.map((e) => ({ contact_email: (e.contact_email as string | null) ?? null, participant_name: (e.participant_name as string | null) ?? null, status: String(e.status) }))
    );
  }

  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(String(v)).toISOString());
  function asHold(r: Row): SeatHold {
    return {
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
    };
  }
  function asInvite(r: Row): OpenInvitation {
    return {
      id: String(r.id),
      cohort_id: String(r.cohort_id),
      email: String(r.email),
      status: String(r.status),
      expires_at: iso(r.expires_at) as string,
      invited_at: iso(r.invited_at),
      participant_id: (r.participant_id as string | null) ?? null,
    };
  }
  const live = async (cohortId = C1) => rows<Row>(`select * from public.seat_holds where cohort_id = ${lit(cohortId)} and status = 'held' order by created_at`);

  console.log("\nTwo payers at the last seat");
  {
    await reset();
    // Capacity 6, five paid by the caller's count: one seat left.
    const a = await claim({ email: "a@example.com", seatKeys: ["n:maya chen"], capacity: 6, paid: 5 });
    const b = await claim({ email: "b@example.com", seatKeys: ["n:leo park"], capacity: 6, paid: 5 });
    check("the first gets the hold", a.held === true && (a.seats ?? []).length === 1, a);
    check("the second is refused, by someone paying", b.held === false && b.by === "payment", b);
    check("one hold exists", (await live()).length === 1);
    const again = await claim({ email: "a@example.com", seatKeys: ["n:maya chen"], capacity: 6, paid: 5 });
    check("the holder's own retry renews the one hold", again.held === true && (await live()).length === 1 && again.seats?.[0].id === a.seats?.[0].id);
    const two = await claim({ email: "c@example.com", seatKeys: ["n:sam lee", "n:kim lee"], capacity: 6, paid: 4 });
    check("a payment for two players takes both seats or neither", two.held === false && (await live()).length === 1, two);
    check("an empty claim holds nothing", (await claim({ email: "d@example.com", seatKeys: [], capacity: 6 })).held === false);
    check("the twin agrees on every answer", [a, b, again, two].every((x) => x.agrees));
  }

  console.log("\nExpiry");
  {
    await reset();
    const a = await claim({ email: "a@example.com", seatKeys: ["n:maya chen"], capacity: 1 });
    await db.exec("update public.seat_holds set expires_at = now() - interval '1 minute'");
    const b = await claim({ email: "b@example.com", seatKeys: ["n:leo park"], capacity: 1 });
    check("a hold whose time ran out frees the seat for the next person", a.held && b.held, [a, b]);
    const [old] = await rows(`select status from public.seat_holds where email = 'a@example.com'`);
    check("…and the old hold reads released", old.status === "released");
    await db.exec("update public.seat_holds set status = 'paid', paid_at = now() where email = 'b@example.com'");
    const c = await claim({ email: "c@example.com", seatKeys: ["n:sam lee"], capacity: 1 });
    check("a hold paid a moment ago still counts, so a payment landing right now is not missed", c.held === false && c.by === "payment", c);
    await db.exec("update public.seat_holds set paid_at = now() - interval '2 minutes' where email = 'b@example.com'");
    const d = await claim({ email: "c@example.com", seatKeys: ["n:sam lee"], capacity: 1 });
    check("…and after a minute the paid rows carry the count, not the hold", d.held === true, d);
    check("the twin agrees", [a, b, c, d].every((x) => x.agrees));
  }

  console.log("\n0016: every paid sign-up row is a paid seat");
  {
    const twinRows = [
      { contact_email: "twins@example.com", participant_name: "Alex Kim", status: "paid" },
      { contact_email: "twins@example.com", participant_name: "alex  kim", status: "paid" },
    ];
    await reset({ enrollments: twinRows });
    check("before 0016, the function counts two same-named children's paid rows as one seat, as it did", (await paidOnRecord(C1)) === 1, await paidOnRecord(C1));
    const before = await claim({ email: "new@example.com", seatKeys: ["n:new"], capacity: 2, paid: 2 });
    check("…and still refuses a full group on the caller's count, which takes every paid row", before.held === false && before.by === "payment", before);
    await db.exec("delete from public.seat_holds;");

    await db.exec(migration("0016_paid_rows_each_a_seat.sql"));
    await db.exec(migration("0016_paid_rows_each_a_seat.sql"));
    const verify = migration("0016_paid_rows_each_a_seat.sql").split("-- verify:")[1].replace(/^--.*$/gm, "");
    const [v] = await rows(verify);
    check("0016 runs, and runs again, and its verify block reads as the file says it should", v.claim_function === true && v.counts_each_paid_row === true && v.claim_security_definer === true && v.anon_can_claim === false && v.authenticated_can_claim === false && v.service_role_can_claim === true, v);
    check("after 0016 the two children are two paid seats", (await paidOnRecord(C1)) === 2, await paidOnRecord(C1));
    const full = await claim({ email: "new@example.com", seatKeys: ["n:new"], capacity: 2, paid: 0 });
    check("…so a group of two is full on the database's own count", full.held === false && full.by === "payment", full);
    const room = await claim({ email: "new@example.com", seatKeys: ["n:new"], capacity: 3, paid: 0 });
    check("…and a third seat is there in a group of three", room.held === true, room);
    check("the twin agrees", full.agrees && room.agrees);
    const [{ n: holdsTable }] = await rows<{ n: number }>("select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name = 'seat_holds'");
    check("0016 left the tables as they were", Number(holdsTable) === 1);
  }

  console.log("\nThe paid seats come from the database's own records");
  {
    await reset({
      enrollments: [
        { contact_email: "p1@example.com", participant_name: "Ivy Stone", status: "paid" },
        { contact_email: "P1@example.com ", participant_name: "ivy  stone", status: "paid" },
        { contact_email: "p2@example.com", participant_name: "Noa Reed", status: "paid" },
        { contact_email: "p3@example.com", participant_name: "Test Player", status: "test_paid" },
        { contact_email: "p4@example.com", participant_name: "Other Group", status: "paid", cohort_id: "c-other" },
      ],
      invites: [{ id: uuid(1), email: "p5@example.com", status: "paid", invited_at: "2026-11-01T10:00:00Z", player_name: "Ana Reyes" }],
    });
    check("each paid row no invite names is a seat (two in one name are two), a test payment is none, another group's is not counted", (await paidOnRecord(C1)) === 4, await paidOnRecord(C1));
    const full = await claim({ email: "new@example.com", seatKeys: ["n:new"], capacity: 4, paid: 0 });
    check("the caller's count of zero does not open a full group", full.held === false && full.by === "payment", full);
    const room = await claim({ email: "new@example.com", seatKeys: ["n:new"], capacity: 5, paid: 0 });
    check("…and one more seat does", room.held === true);
    check("the twin agrees", full.agrees && room.agrees);
  }

  console.log("\nTwo same-named children under one email are two paid seats");
  {
    const twins = [
      { id: uuid(41), email: "parent@example.com", status: "paid", invited_at: "2026-11-01T10:00:00Z", player_name: "Alex Kim" },
      { id: uuid(42), email: "parent@example.com", status: "paid", invited_at: "2026-11-01T10:00:01Z", player_name: "alex  kim" },
    ];
    await reset({ invites: twins });
    check("two paid invites that name one player count 2 (they counted 1)", (await paidOnRecord(C1)) === 2, await paidOnRecord(C1));
    await reset({ invites: twins, enrollments: [{ contact_email: "parent@example.com", participant_name: "Alex Kim" }, { contact_email: "parent@example.com", participant_name: "Alex Kim" }] });
    check("…with their two paid sign-up rows too", (await paidOnRecord(C1)) === 2);
    await reset({ invites: [twins[0]], enrollments: [{ contact_email: "parent@example.com", participant_name: "Alex Kim" }, { contact_email: "parent@example.com", participant_name: "ALEX KIM" }] });
    check("one paid invite and a sign-up saved twice is still one seat", (await paidOnRecord(C1)) === 1);
    await reset({ invites: twins });
    const full = await claim({ email: "new@example.com", seatKeys: ["n:new"], capacity: 2 });
    check("so a group of two with both paid takes nobody else, and the twin agrees", full.held === false && full.agrees, full);
    check("the function's count is the rule's count", (await paidOnRecord(C1)) === (await paidTwin(C1)));
  }

  console.log("\nAn invite that names nobody, marked paid, beside a sibling's card-paid row");
  {
    const bare = { id: uuid(51), email: "parent@example.com", status: "paid", invited_at: "2026-11-01T10:00:00Z", player_name: null };
    const sibling = { contact_email: "parent@example.com", participant_name: "Mia Reyes" };
    await reset({ invites: [{ ...bare, payment_method: "etransfer" }], enrollments: [sibling] });
    check("marked paid by e-transfer with no sign-up, it is a seat of its own: 2 are paid (they counted 1)", (await paidOnRecord(C1)) === 2, await paidOnRecord(C1));
    await reset({ invites: [{ ...bare, payment_method: "card" }], enrollments: [sibling] });
    check("paid by card, the paid row is its own sign-up: 1", (await paidOnRecord(C1)) === 1);
    await reset({ invites: [{ ...bare, payment_method: "etransfer" }] });
    check("on its own it is one seat", (await paidOnRecord(C1)) === 1);
    await reset({ invites: [{ ...bare, payment_method: "etransfer" }], enrollments: [sibling] });
    check("the function's count is the rule's count", (await paidOnRecord(C1)) === (await paidTwin(C1)) && (await paidTwin(C1)) === 2);
  }

  console.log("\nInvitations hold spots, capped at the free seats");
  {
    const invites = [
      { id: uuid(11), email: "one@example.com", invited_at: "2026-11-01T10:00:00Z" },
      { id: uuid(12), email: "two@example.com", invited_at: "2026-11-01T11:00:00Z" },
      { id: uuid(13), email: "three@example.com", invited_at: "2026-11-01T12:00:00Z" },
    ];
    await reset({ invites });
    const walkIn = await claim({ email: "walkin@example.com", seatKeys: ["n:walk in"], capacity: 2 });
    check("a walk-in is refused while invited players hold every seat, and told it is an invitation", walkIn.held === false && walkIn.by === "invite", walkIn);
    // Three invitations for two seats: the third holds nothing, so it can
    // never lock the first two out.
    const one = await claim({ email: "one@example.com", seatKeys: ["n:player one"], capacity: 2, inviteIds: [uuid(11)] });
    const two = await claim({ email: "two@example.com", seatKeys: ["n:player two"], capacity: 2, inviteIds: [uuid(12)] });
    check("the two earliest invited players both get their seats", one.held && two.held, [one, two]);
    const three = await claim({ email: "three@example.com", seatKeys: ["n:player three"], capacity: 2, inviteIds: [uuid(13)] });
    check("the invitation sent beyond the free seats gets none", three.held === false, three);
    check("the twin agrees", [walkIn, one, two, three].every((x) => x.agrees));

    await reset({ invites: [{ ...invites[0], expires_at: "2020-01-01T00:00:00Z" }] });
    const lapsed = await claim({ email: "walkin@example.com", seatKeys: ["n:walk in"], capacity: 1 });
    check("an invitation past its time holds nothing", lapsed.held === true && lapsed.agrees);
    await reset({ invites: [invites[0], { id: uuid(14), email: "one@example.com", invited_at: "2026-11-02T10:00:00Z" }] });
    const reinvited = await claim({ email: "walkin@example.com", seatKeys: ["n:walk in"], capacity: 2 });
    check("a second invitation to the same email and player is the same spot", reinvited.held === true && reinvited.agrees, reinvited);
  }

  console.log("\nAn invited player who pays under another email");
  {
    const invite = { id: uuid(21), email: "invited@example.com", invited_at: "2026-11-01T10:00:00Z" };
    await reset({ invites: [invite] });
    const stranger = await claim({ email: "typed@example.com", seatKeys: ["n:maya chen"], capacity: 1 });
    check("without the invitation's link, another email is refused by the held spot", stranger.held === false && stranger.by === "invite", stranger);
    const invitee = await claim({ email: "typed@example.com", seatKeys: ["n:maya chen"], capacity: 1, inviteIds: [uuid(21)] });
    check("with the link they hold, the invited player is never refused by their own invitation", invitee.held === true, invitee);
    check("the twin agrees", stranger.agrees && invitee.agrees);
  }

  console.log("\nA hold is tied to its invitation inside the claim");
  {
    const invites = [
      { id: uuid(31), email: "one@example.com", invited_at: "2026-11-01T10:00:00Z" },
      { id: uuid(32), email: "two@example.com", invited_at: "2026-11-01T11:00:00Z" },
    ];
    await reset({ invites });
    // The first invited family pays by card, with their link, under another
    // email. Nothing is written after the claim.
    const one = await claim({ email: "typed@example.com", seatKeys: ["n:player one", "n:sibling"], capacity: 3, inviteIds: [uuid(31)] });
    const holds = await live();
    check("the first player's hold names the invitation as it is taken", one.held === true && holds[0].invite_id === uuid(31), holds);
    check("…and only the first player's: the link is one player's", holds[1].invite_id === null);
    // The next invited player pays by their own email alone, straight after.
    const two = await claim({ email: "two@example.com", seatKeys: ["n:player two"], capacity: 3 });
    check("the next invited player is not refused (the first spot was counted twice until a second write landed)", two.held === true, two);
    const full = await claim({ email: "walkin@example.com", seatKeys: ["n:walk in"], capacity: 3 });
    check("…and the group is then full: three seats, three holds, nothing counted twice or missed", full.held === false && (await live()).length === 3, full);
    const renewed = await claim({ email: "typed@example.com", seatKeys: ["n:player one", "n:sibling"], capacity: 3 });
    check("a renewal that names no link keeps the tie", renewed.held === true && (await live())[0].invite_id === uuid(31));
    check("the twin agrees", [one, two, full, renewed].every((x) => x.agrees));
  }

  console.log("\nOne $20 is reserved once");
  {
    await reset();
    const first = await claim({ email: "parent@example.com", seatKeys: ["p:a"], credits: [X], capacity: 6 });
    const second = await claim({ cohortId: "c-other", email: "parent@example.com", seatKeys: ["p:a"], credits: [X], capacity: 6 });
    check("the first open payment reserves the $20", first.seats?.[0].credit === X);
    check("a second open payment holds its seat without it", second.held === true && second.seats?.[0].credit === null, second);
    // Backlog #108: a renewal that names no $20 keeps the one reserved.
    const renewed = await claim({ email: "parent@example.com", kind: "etransfer", seatKeys: ["p:a"], capacity: 6 });
    const [kept] = await live();
    check("a renewal that names no $20 keeps the one the hold had reserved", renewed.held === true && kept.credit_booking_id === X, kept);
    const third = await claim({ cohortId: "c-other", email: "parent@example.com", seatKeys: ["p:a"], credits: [X], capacity: 6 });
    check("…so another open payment still cannot take it", third.seats?.[0].credit === null);
    const violation = await db.exec(`update public.seat_holds set credit_booking_id = ${lit(X)} where cohort_id = 'c-other'`).then(() => null, (err: { code?: string }) => err.code ?? "error");
    check("the table itself refuses a second live hold on one $20", violation === "23505", violation);
    await db.exec(`update public.seat_holds set expires_at = now() - interval '1 minute' where cohort_id = ${lit(C1)}`);
    const freed = await claim({ cohortId: "c-other", email: "parent@example.com", seatKeys: ["p:a"], credits: [X], capacity: 6 });
    check("a $20 whose hold ran out is free again", freed.seats?.[0].credit === X, freed);
    check("the twin agrees", [first, second, renewed, third, freed].every((x) => x.agrees));
  }

  console.log("\n0008 run again links nobody's row");
  {
    await db.exec("delete from public.enrollments;");
    await db.exec(`insert into public.enrollments (cohort_id, contact_email, participant_name, status, user_id) values (${lit(C1)}, 'guest@example.com', 'Guest Player', 'pending', null), (${lit(C1)}, 'owner@example.com', 'Owned Player', 'paid', ${lit(uuid(77))});`);
    // This database has no auth schema at all: the file reads no account.
    await db.exec(migration("0008_link_enrollments_to_accounts.sql"));
    await db.exec(migration("0008_link_enrollments_to_accounts.sql"));
    const after = await rows("select contact_email, user_id from public.enrollments order by contact_email");
    check("a guest's unowned row stays unowned, and an owned row keeps its owner", after[0].user_id === null && after[1].user_id === uuid(77), after);
  }

  console.log("\n0011 and 0015: the limits table and the payment flags");
  {
    await db.exec(migration("0011_submission_limits.sql"));
    const hash = "a".repeat(64);
    const insertScope = (scope: string) =>
      db.exec(`insert into public.submission_limits (scope, key_hash) values (${lit(scope)}, ${lit(hash)})`).then(() => "ok", (err: { code?: string }) => err.code ?? "error");
    check("before 0015 the table refuses the two new kinds of row, as the code expects", (await insertScope("sign_in_link")) === "23514" && (await insertScope("etransfer_player")) === "23514");
    check("…and takes an e-transfer try as it always did", (await insertScope("etransfer")) === "ok");
    await db.exec(migration("0015_payment_flags.sql"));
    await db.exec(migration("0015_payment_flags.sql"));
    check("after 0015 it takes both", (await insertScope("sign_in_link")) === "ok" && (await insertScope("etransfer_player")) === "ok");
    check("…still refuses a kind nobody defined", (await insertScope("anything")) === "23514");
    check("…and the row counted before 0015 is still there", Number((await rows("select count(*)::int as n from public.submission_limits where scope = 'etransfer'"))[0].n) === 1);

    const flag = (ref: string) =>
      db.exec(`insert into public.payment_flags (kind, ref, cohort_id, email, player_name, detail, stripe_session_id) values ('double_payment', ${lit(ref)}, ${lit(C1)}, 'parent@example.com', 'Leo Reyes', 'etransfer_then_card', 'cs_live_1')`).then(() => "ok", (err: { code?: string }) => err.code ?? "error");
    check("a payment flag is written once: the second write of the same event is refused", (await flag("cs_live_1|leo reyes")) === "ok" && (await flag("cs_live_1|leo reyes")) === "23505");
    check("another player on the same payment is its own flag", (await flag("cs_live_1|mia reyes")) === "ok");
    const verify = migration("0015_payment_flags.sql").split("-- verify:")[1].replace(/^--.*$/gm, "");
    const [v] = await rows(verify);
    check("0015's verify block reads as the file says it should", v.table_exists === true && v.rls_on === true && Number(v.policies) === 1 && v.deny_rule === true && v.once_index === true && v.visitor_read === false && v.visitor_write === false && v.account_read === false && v.account_write === false && v.server_read === true && v.server_write === true && v.server_update === true && Number(v.flags_now) === 2 && v.sign_in_link_counted === true, v);
  }

  console.log("\nWiring");
  {
    const pkg = JSON.parse(read("package.json")) as { scripts: { test: string }; devDependencies: Record<string, string>; dependencies: Record<string, string> };
    check("npm test runs this file", npmTestRuns("src/scripts/test-seat-holds-sql.ts"));
    check("the database is a devDependency, never shipped with the site", Boolean(pkg.devDependencies["@electric-sql/pglite"]) && !pkg.dependencies["@electric-sql/pglite"]);
  }

  await db.close();
  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll seat-hold SQL checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
