// Weekly availability template — shared parse/serialize helpers.
//
// Stored shape (profiles.availability, assessment_bookings.availability):
//   {"days":{"mon":["eve"],"wed":["mor","eve"],"sat":["aft"]},"v":1}
// Day keys mon…sun; bands mor / aft / eve, defined by the hours in BAND_HOURS
// below (the one place those hours live — intake, request-a-time and the
// dashboard all display from it).
// Bands, not hours: phone-friendly to fill, coarse enough to cluster on later.
// `v` allows a future hour-grid upgrade.

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const BANDS = ["mor", "aft", "eve"] as const;

export type Day = (typeof DAYS)[number];
export type Band = (typeof BANDS)[number];

/**
 * The hour definition behind each band. This is the standard every surface
 * shows next to the grid; change it here and intake, request-a-time and the
 * dashboard all follow. `label` is display only, in 12-hour times like the
 * rest of the site (backlog #105): nothing stored, sent to the Sheet or
 * matched on reads it. The stored value is the band key ("mor", "aft",
 * "eve"), and `start` and `end` stay 24-hour for the matching code.
 */
export const BAND_HOURS: Record<Band, { start: string; end: string; label: string }> = {
  mor: { start: "08:00", end: "12:00", label: "8am–12pm" },
  aft: { start: "12:00", end: "16:00", label: "12–4pm" },
  eve: { start: "16:00", end: "20:00", label: "4–8pm" },
};

/**
 * The quiz's line over its availability grid. The class days and times are
 * not set (owner, 2026-11-30), so it says so and names none; the step's own
 * lead already asks for every slot that works. It read "Classes run on
 * Saturdays and Sundays, so those come first." over a grid that started on
 * Saturday. (The fall line under the hours, "Outdoor evenings end at dark in
 * the fall.", left every grid with it.)
 */
export const QUIZ_AVAILABILITY_HINT = "Class days and times aren't set yet.";

/** Where a profile's availability last came from (profiles.availability_source). */
export const AVAILABILITY_SOURCES = ["intake", "request", "assessment", "dashboard"] as const;
export type AvailabilitySource = (typeof AVAILABILITY_SOURCES)[number];

export const AVAILABILITY_SOURCE_LABELS: Record<AvailabilitySource, string> = {
  intake: "from the 2-minute quiz",
  request: "from an assessment request",
  assessment: "set by the coach",
  dashboard: "confirmed by the player",
};

export function isAvailabilitySource(x: unknown): x is AvailabilitySource {
  return typeof x === "string" && (AVAILABILITY_SOURCES as readonly string[]).includes(x);
}

export type Availability = {
  days: Partial<Record<Day, Band[]>>;
  v: 1;
};

export const DAY_LABELS: Record<Day, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

export const BAND_LABELS: Record<Band, string> = {
  mor: "Morning",
  aft: "Afternoon",
  eve: "Evening",
};

function isDay(x: string): x is Day {
  return (DAYS as readonly string[]).includes(x);
}
function isBand(x: string): x is Band {
  return (BANDS as readonly string[]).includes(x);
}

/** Build a normalized Availability object from a loose day→bands map. */
export function serializeAvailability(
  days: Partial<Record<Day, Band[]>>
): Availability {
  const clean: Partial<Record<Day, Band[]>> = {};
  for (const day of DAYS) {
    const bands = days[day];
    if (!bands || bands.length === 0) continue;
    const ordered = BANDS.filter((b) => bands.includes(b));
    if (ordered.length > 0) clean[day] = ordered;
  }
  return { days: clean, v: 1 };
}

/** Parse anything (a stored object, a JSON string, null) into a safe Availability. */
export function parseAvailability(input: unknown): Availability {
  let raw: unknown = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { days: {}, v: 1 };
    }
  }
  if (!raw || typeof raw !== "object") return { days: {}, v: 1 };
  const daysIn = (raw as { days?: unknown }).days;
  if (!daysIn || typeof daysIn !== "object") return { days: {}, v: 1 };

  const days: Partial<Record<Day, Band[]>> = {};
  for (const [key, value] of Object.entries(daysIn as Record<string, unknown>)) {
    if (!isDay(key) || !Array.isArray(value)) continue;
    const bands = value.filter(
      (b): b is Band => typeof b === "string" && isBand(b)
    );
    if (bands.length > 0) days[key] = BANDS.filter((b) => bands.includes(b));
  }
  return { days, v: 1 };
}

/** True when at least one day/band is selected. */
export function hasAnyAvailability(input: unknown): boolean {
  const { days } = parseAvailability(input);
  return DAYS.some((d) => (days[d]?.length ?? 0) > 0);
}

/** Compact human-readable chips, e.g. ["Mon eve", "Wed mor/eve"]. */
export function availabilityChips(input: unknown): string[] {
  const { days } = parseAvailability(input);
  return DAYS.filter((d) => days[d]?.length).map(
    (d) => `${DAY_LABELS[d]} ${(days[d] as Band[]).join("/")}`
  );
}

/**
 * Compact, self-identifying string for the intake Google Sheet (col 16).
 * Format: `v1:mon:eve;wed:mor,eve;sat:aft` — the `v1:` prefix keeps it
 * unambiguous next to the legacy comma-joined slot list and parseable later.
 * Returns "" when nothing is selected (keeps the row shape identical to before).
 */
export function availabilityToCompactString(input: unknown): string {
  const { days } = parseAvailability(input);
  const parts = DAYS.filter((d) => days[d]?.length).map(
    (d) => `${d}:${(days[d] as Band[]).join(",")}`
  );
  return parts.length ? `v1:${parts.join(";")}` : "";
}

/**
 * Derive the legacy intake availability slots from the grid so the existing
 * rule-based recommendation engine keeps working unchanged.
 * Legacy slots: weekday-evening, weekday-daytime, weekend-morning, weekend-afternoon.
 */
export function availabilityToLegacySlots(input: unknown): string[] {
  const { days } = parseAvailability(input);
  const slots = new Set<string>();
  const weekdays: Day[] = ["mon", "tue", "wed", "thu", "fri"];
  const weekend: Day[] = ["sat", "sun"];

  for (const d of weekdays) {
    const bands = days[d];
    if (!bands) continue;
    if (bands.includes("eve")) slots.add("weekday-evening");
    if (bands.includes("mor") || bands.includes("aft")) slots.add("weekday-daytime");
  }
  for (const d of weekend) {
    const bands = days[d];
    if (!bands) continue;
    if (bands.includes("mor")) slots.add("weekend-morning");
    if (bands.includes("aft") || bands.includes("eve")) slots.add("weekend-afternoon");
  }
  return [...slots];
}
