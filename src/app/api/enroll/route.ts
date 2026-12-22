import { NextRequest, NextResponse, after } from "next/server";
import { google } from "googleapis";
import {
  currentUser,
  resolveSubmissionParticipant,
  settleGuestSubmission,
  type ParticipantInput,
} from "@/lib/household";
import { enrollHolderName, guestPlayer } from "@/lib/guestAccount";
import { listParticipantsForAccount, playerIsMinor } from "@/lib/players";
import {
  blockLocationFor,
  consentKept,
  guardianKept,
  programTitleFor,
  signupFacts,
} from "@/lib/enrollServerFacts";
import { getCohortById } from "@/lib/cohortsDb";
import { gateRefusal, requestedParticipantIds, resolveEnrollGate } from "@/lib/enrollGate";
import { enrollmentSheetRow } from "@/lib/sheetText";
import {
  BOT_REFUSAL_ERROR,
  REQUEST_TOO_LARGE,
  bodyTooLarge,
  checkBot,
  logBotDrop,
} from "@/lib/botCheck";
import { tooManyPlayers, unreadablePlayers } from "@/lib/participantInput";
import { FIELD_MESSAGES, namesRefusal, signupTypedNames } from "@/lib/formValidation";
import { SUBMISSION_LIMIT_ERROR } from "@/lib/submissionLimits";
import { checkSubmissionLimit } from "@/lib/submissionLimitsDb";
import { issueRowToken } from "@/lib/enrollRowToken";

const TAB = "enrollments";

// Columns 1–16 are frozen (never reorder, rename, or remove).
// Column 17 (assessment_credit) was appended in Phase 3.
// Columns 18–21 were appended 2026-09-08 for household accounts (backlog #11).
// `participant_name` is NOT repeated in that block — it is already column 5 on
// this tab, and a duplicate column in a sheet Sina reads by eye helps nobody.
const HEADERS = [
  "timestamp",
  "cohort_id",
  "program",
  "location",
  "participant_name",
  "participant_dob",
  "is_minor",
  "contact_email",
  "contact_phone",
  "guardian_name",
  "guardian_email",
  "guardian_phone",
  "consent_signed_name",
  "consent_agreed_at",
  "waiver_version",
  "status",
  // ── appended (Phase 3) ──
  "assessment_credit",
  // ── appended (household accounts) ──
  "account_email",
  "account_name",
  "participant_relationship",
  "participant_id",
];

/** A–U: the 16 frozen columns, the credit column, and the household block. */
const APPEND_RANGE = "A:U";

// No under-18 flag: whatever a request says about one is never read (backlog
// #83). Under 18 comes from the player's record and the date of birth.
type EnrollParticipant = {
  name?: unknown;
  dob?: unknown;
  participantId?: unknown;
  relationship?: unknown;
};

export async function POST(req: NextRequest) {
  try {
    // The size cap the other public forms have (safety review): one request
    // appends one Sheet row for each player it names, so a body with no cap
    // and no limit on its players could append thousands on one counted try.
    const raw = await req.text();
    if (bodyTooLarge(raw, req.headers.get("content-length"))) {
      return NextResponse.json({ error: REQUEST_TOO_LARGE }, { status: 400 });
    }
    const body = JSON.parse(raw);

    // Bot protection (backlog #84, the same check as the other public forms).
    // A tripped check writes nothing and answers a plain refusal the wizard
    // shows (safety review): a success-shaped answer here walked a real
    // person, wrongly flagged, on to "Your spot is held" with no row saved.
    const verdict = checkBot(body);
    if (verdict.bot) {
      logBotDrop("enroll", verdict.reason);
      return NextResponse.json({ error: BOT_REFUSAL_ERROR }, { status: 400 });
    }
    // No more players than one household holds, the most the wizard can send.
    if (tooManyPlayers(body.participants)) {
      return NextResponse.json({ error: REQUEST_TOO_LARGE }, { status: 400 });
    }
    // A players list with an entry that is no player (`[null]`): a plain 400
    // here, before anything reads it.
    if (unreadablePlayers(body.participants)) {
      return NextResponse.json({ error: FIELD_MESSAGES.playerNameMissing }, { status: 400 });
    }
    // A web address typed as a name (backlog #83): refused before any row.
    const nameRefused = namesRefusal(signupTypedNames(body));
    if (nameRefused) {
      return NextResponse.json({ error: nameRefused }, { status: 400 });
    }

    // Backlog #38: the enroll page's gate, before any row is appended, so a
    // private cohort never collects stray pending rows from a bare POST.
    const cohortId = typeof body.cohortId === "string" ? body.cohortId : "";
    const inviteToken = typeof body.inviteToken === "string" ? body.inviteToken : null;
    // Audit M27: the level of each player the rows are for, not the holder's.
    // A legacy single-player body names its one participant, or nobody.
    const cohort = await getCohortById(cohortId);
    const gate = await resolveEnrollGate(cohort, inviteToken, {
      payable: true,
      participantIds: Array.isArray(body.participants)
        ? requestedParticipantIds(body.participants)
        : requestedParticipantIds(body.participantId ? [{ participantId: body.participantId }] : []),
    });
    const refused = gateRefusal(gate);
    if (refused) {
      return NextResponse.json({ error: refused.error }, { status: refused.status });
    }

    // Repeated submissions (backlog #84): counted once the gate admits the
    // try (a refused one costs the family nothing), before any row.
    const limitEmail = typeof body?.contactEmail === "string" ? body.contactEmail : null;
    const ticket = await checkSubmissionLimit(req, "enroll", limitEmail);
    if (!ticket.allowed) {
      return NextResponse.json({ error: SUBMISSION_LIMIT_ERROR }, { status: 429 });
    }

    // One row per player (backlog #11). A legacy body with a single
    // participantName still produces exactly one row, unchanged.
    const incoming: EnrollParticipant[] = Array.isArray(body.participants)
      ? (body.participants as EnrollParticipant[])
      : [
          {
            name: body.participantName,
            dob: body.participantDob,
            participantId: body.participantId,
          },
        ];

    const signedIn = await currentUser();
    const holderEmail = signedIn?.email || String(body.contactEmail ?? "").trim();
    const holderName = enrollHolderName(body);

    // Who each row is for, before anything is written: a signed-in account's
    // own player, or the typed block.
    const people: (Awaited<ReturnType<typeof resolveSubmissionParticipant>> | null)[] = [];
    for (const p of incoming) {
      people.push(
        await resolveSubmissionParticipant({
          signedInUserId: signedIn?.id ?? null,
          participantId: p.participantId,
          participant: { name: p.name, relationship: p.relationship } as ParticipantInput,
          holderName,
          holderEmail,
          holderPhone: body.contactPhone ? String(body.contactPhone) : null,
          defaultName: String(p.name ?? body.participantName ?? "").trim(),
        }).catch(() => null)
      );
    }

    // Backlog #83, #16: the server's own reading of the sign-up, before any
    // row. Under 18 is the player's age band on file and the date of birth,
    // never the request's flag; and the sign-up page's age check runs again
    // here (the same function), so a request sent past the page is stopped
    // with the line the page shows. That refusal gives the try back.
    const onFile = new Map(
      (signedIn ? await listParticipantsForAccount(signedIn.id).catch(() => []) : []).map((r) => [r.id, r])
    );
    const facts = signupFacts({
      cohort,
      signedIn: Boolean(signedIn),
      players: incoming.map((p, i) => {
        const record = onFile.get(people[i]?.participantId ?? "");
        return {
          name: people[i]?.participantName || (typeof p.name === "string" ? p.name : null),
          dob: typeof (p.dob ?? body.participantDob) === "string" ? String(p.dob ?? body.participantDob) : null,
          onFile: record ? { ageBand: record.age_band ?? null, isMinor: playerIsMinor(record) } : null,
        };
      }),
      guardianName: body.guardianName,
    });
    if (facts.refusal) {
      await ticket.release();
      return NextResponse.json({ error: facts.refusal.error }, { status: facts.refusal.status });
    }
    // The guardian's details are kept only when the sign-up needs a guardian.
    const guardian = guardianKept(facts.needsGuardian, body);
    // The rest of the row is the server's own too: where the block trains,
    // the agreement's version and the time it was agreed to. Only whether
    // the family ticked the box is read from the request (consentKept).
    const consent = consentKept(body);
    // No agreement without the family's tick (backlog #2b): a request that
    // records no consent is refused with the page's own line, before any
    // row. The page always sends the tick once its agreement step is done,
    // so it is never refused here. The try is given back.
    if (!consent.consentAgreedAt) {
      await ticket.release();
      return NextResponse.json({ error: FIELD_MESSAGES.consentMissing }, { status: 400 });
    }

    const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
    const clientEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

    if (!spreadsheetId || !clientEmail || !rawKey) {
      return NextResponse.json(
        { error: "Google Sheets environment variables are not configured." },
        { status: 500 }
      );
    }

    const privateKey = rawKey
      .replace(/\\n/g, "\n")
      .replace(/\r/g, "")
      .trim();

    if (!privateKey.includes("-----BEGIN")) {
      throw new Error("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY does not appear to be a valid PEM key.");
    }

    const auth = new google.auth.JWT({
      email: clientEmail,
      key: privateKey,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });

    const sheets = google.sheets({ version: "v4", auth });

    // Ensure header row exists and is complete
    const headerRes = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${TAB}!1:1`,
    });
    const existing = headerRes.data.values?.[0] ?? [];
    const complete = HEADERS.every((h, i) => existing[i] === h);
    if (!complete) {
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${TAB}!A1`,
        valueInputOption: "RAW",
        requestBody: { values: [HEADERS] },
      });
    }

    const timestamp = new Date().toISOString();
    const rows: unknown[][] = [];
    const resolved: {
      name: string;
      participantId: string | null;
      isMinor: boolean;
    }[] = [];

    for (const [i, p] of incoming.entries()) {
      const who = people[i];

      const playerName =
        who?.participantName || String(p.name ?? body.participantName ?? "");
      // The server's own flag (see signupFacts above), never the request's.
      const isMinor = facts.minors[i] === true;

      // Every value the request typed is written formula-safe (backlog
      // #33, #84); the columns and their order are unchanged.
      rows.push(
        enrollmentSheetRow({
          timestamp,
          cohortId: body.cohortId,
          // The block's own program, from its row (backlog #83): the
          // request's `program` is never read.
          program: programTitleFor(cohort),
          location: blockLocationFor(cohort),
          playerName,
          dob: p.dob ?? body.participantDob,
          isMinor,
          contactEmail: body.contactEmail,
          contactPhone: body.contactPhone,
          guardianName: guardian.guardianName,
          guardianEmail: guardian.guardianEmail,
          guardianPhone: guardian.guardianPhone,
          consentSignedName: body.consentSignedName,
          consentAgreedAt: consent.consentAgreedAt,
          waiverVersion: consent.waiverVersion,
          accountEmail: who?.accountEmail ?? body.contactEmail,
          accountName: who?.accountName ?? holderName,
          relationship: who?.relationship,
          participantId: who?.participantId,
        })
      );
      resolved.push({
        name: playerName,
        participantId: who?.participantId ?? null,
        isMinor,
      });
    }

    const appendRes = await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${TAB}!${APPEND_RANGE}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: rows },
    });

    // Signed out (backlog #84): the rows above are the typed blocks, owned by
    // nobody. After the response, a brand-new address booking someone other
    // than the holder gets its account and those players, as before; an
    // address that already has an account is left exactly as it is, and the
    // answer never says which.
    if (!signedIn && holderEmail) {
      const players = incoming.map((p, i) =>
        guestPlayer(
          { name: p.name, relationship: p.relationship, isMinor: facts.minors[i] === true } as ParticipantInput,
          { name: holderName, defaultName: String(p.name ?? body.participantName ?? "").trim() }
        )
      );
      const holderPhone = body.contactPhone ? String(body.contactPhone) : null;
      after(() =>
        settleGuestSubmission({ email: holderEmail, holderName, holderPhone, players })
      );
    }

    // Parse the appended row numbers from the updated range
    // (e.g. "enrollments!A5:U6" → [5, 6]).
    const updatedRange = appendRes.data.updates?.updatedRange ?? "";
    const bounds = updatedRange.match(/!\D+(\d+):\D+(\d+)$/);
    const first = bounds ? parseInt(bounds[1], 10) : null;
    const last = bounds ? parseInt(bounds[2], 10) : first;
    const rowNumbers: number[] = [];
    if (first != null && last != null) {
      for (let n = first; n <= last; n++) rowNumbers.push(n);
    }

    return NextResponse.json({
      ok: true,
      // Kept for callers that only ever enrolled one person.
      rowNumber: rowNumbers[0] ?? null,
      rowNumbers,
      // Proof for /api/checkout that these rows were saved by this browser
      // (backlog #108): signed out, a card checkout takes a row only with
      // it. Short-lived, and good for this cohort, email and rows only.
      rowToken: issueRowToken({
        secret: process.env.SUPABASE_SERVICE_ROLE_KEY,
        cohortId,
        email: typeof body.contactEmail === "string" ? body.contactEmail : null,
        rowNumbers,
        now: Date.now(),
      }),
      participants: resolved.map((r, i) => ({
        ...r,
        rowNumber: rowNumbers[i] ?? null,
      })),
    });
  } catch (err) {
    console.error("Enroll API error:", err);
    return NextResponse.json({ error: "Failed to save enrollment." }, { status: 500 });
  }
}
