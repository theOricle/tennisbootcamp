import type { AgeBand } from "@/lib/ageBand";
import type { PlateId } from "@/lib/plates/specs";
import type { TierId } from "@/lib/tiers";

// The eyebrow above a program's title, so it never repeats the title. Every
// scheduled group is a group bootcamp (owner, 2026-11-16).
export type ProgramType = "Group bootcamp" | "One-to-one coaching" | "Group Lessons";

/**
 * A class day. The planned lineup sets none (owner, 2026-11-30: the days and
 * times are not decided); a block the coach builds may run on any day
 * (src/types/cohort.ts SessionSlot), and its card carries that day
 * (src/lib/groupBlocks.ts).
 */
export type ClassDay = "Monday" | "Tuesday" | "Wednesday" | "Thursday" | "Friday" | "Saturday" | "Sunday";

/**
 * A group's state this season. "forming" is a group taking players (its chip
 * reads "Open to join" since the joining flow, owner 2026-10-12; D11 named it
 * "Groups forming"); "invite-only" is the owner's invite chip (D11); "full"
 * is a group with no room; "arranged" is a program with no fixed class,
 * booked with the player (private lessons).
 */
export type GroupStatus = "forming" | "invite-only" | "full" | "arranged";

/**
 * How a player joins a group (joining flow, owner 2026-10-12). "open": anyone
 * whose age and level fit can reserve a spot, and the coach confirms the
 * level on court in week one. "approval": the 2-minute quiz, then our
 * coaches approve the place (High Performance); no assessment is required.
 */
export type GroupJoining = "open" | "approval";

/**
 * One group a player can be placed in (owner, 2026-10-12; one level per
 * group and level-led titles, 2026-10-13): an age range, one level tag, a
 * price and a status. Groups are the unit the catalog filters, the program
 * pages list and the quiz points at; a program's timetable and level span
 * are derived from its groups, so the lineup lives in one editable list in
 * src/content/programs.ts. A planned group carries no place, day or time
 * (owner, 2026-11-30: only a group the coach opens shows a place and times):
 * the card of a block the coach opens carries its own.
 */
export type ProgramGroup = {
  /** Stable id; also the card's anchor on the program page (#high-performance). */
  id: string;
  /** The program the group belongs to (Program.slug). */
  programSlug: string;
  /**
   * The club the group trains at (TrainingLocation.id in
   * src/content/locations.ts), or null while none is set. A planned group
   * has none (owner, 2026-11-30); a block's card carries the club its
   * location note names (locationForCohort), and the /programs location
   * filter reads it.
   */
  locationId: string | null;
  /**
   * The card title, level first (owner, 2026-10-13): "Beginner Junior
   * Bootcamp", "High Performance Youth Bootcamp", "Intermediate Adult
   * Bootcamp"; "One-to-one coaching" for private lessons. Never the day or
   * time, which is a detail row.
   */
  name: string;
  /** Youngest age the group takes, or null for any age. */
  ageMin: number | null;
  /** Oldest age the group takes, or null for no upper bound ("16 and up"). */
  ageMax: number | null;
  /**
   * The one level the group is built for (owner, 2026-10-13: "just one tag
   * for each program"), as a tier id; null for a group built for any level
   * (private lessons). The numeric band behind it (3.0–3.5 for Intermediate,
   * 5.0–7.0 for High Performance) is derived through groupLevelRange() for
   * fit checks, never stored twice.
   */
  level: TierId | null;
  /**
   * The class day: null while none is set (every planned group, owner
   * 2026-11-30) and for a group whose time is arranged with the player
   * (status "arranged"). A block's card carries its first class day.
   */
  day: ClassDay | null;
  /** 24-hour start and end ("12:00", "13:00"); null while unset, and when arranged. */
  start: string | null;
  end: string | null;
  /** The price in one line, from the constants in programs.ts only. */
  price: string;
  status: GroupStatus;
  /** Open to join, or by approval (High Performance). */
  joining: GroupJoining;
  /** One plain line on who the group is for, when the name alone is not enough. */
  note?: string;
};

/**
 * A program's photograph (owner, 2026-10-12: real people playing, in place
 * of the Court Plates on cards). Free-licence stock for now, swapped for
 * consented session photos later; public/images/programs/CREDITS.md names
 * the source of each file. 16:10, at most 1600px wide and 250 KB.
 */
export type ProgramPhoto = {
  src: string;
  width: number;
  height: number;
  /** What the photo shows, in words. Never the program name, never "photo of". */
  alt: string;
  /**
   * Where the program page's crop holds the photo, as a Tailwind
   * object-position class ("object-[68%_50%]"; backlog #76). On a phone the
   * hero is wider than the photo, so the second number picks the rows that
   * stay; from md it is taller, as tall as the text beside it, so the first
   * picks the columns. Set per photo so the player, racket and feet included,
   * stays whole in both, also beside the taller price box a signed-in holder
   * sees. A new photo needs new numbers, checked at 390, 768, 1024 and 1440,
   * signed out and signed in.
   */
  crop: string;
  /**
   * Two people who stand apart, a coach and a player: from lg the program
   * page gives the photo a wider column, where the usual one would cut one
   * of them off (backlog #76).
   */
  pair?: true;
};

/** One weekly class in a program's weekend timetable, derived from its groups. */
export type TimetableSlot = {
  day: ClassDay;
  time: string;
  /** The group's name as the recommender and the structured data read it. */
  group: string;
  /** The group's one level (a tier id), or null for any level. Always set for a derived slot. */
  level?: TierId | null;
};

export type Program = {
  id: string;
  slug: string;
  title: string;
  description: string;
  /**
   * The search-result description for /programs/{slug}: hand-written, at most
   * 155 characters, geography plus how to start (audit M10). Never a slice of
   * longDescription, which cut words in half.
   */
  metaDescription?: string;
  longDescription: string;
  type: ProgramType;
  comingSoon?: boolean;
  ctaText: string;
  ctaHref: string;

  /** The program's photograph, on its card and its page. Listed programs always carry one. */
  photo?: ProgramPhoto;

  /**
   * The program's Court Plate (design specs §4): a code-drawn court diagram,
   * now the secondary art — the dashboard strip, the admin marks and the OG
   * card — since photos took the cards and the page hero (owner, 2026-10-12).
   * A new program starts as "court".
   */
  plate: PlateId;
  /** The plate's accessible name where it is the only art; elsewhere it is decorative. */
  plateAlt: string;
  /** The plate's one-line caption, where a surface shows one. */
  plateCaption?: string;

  /**
   * The age bands the program takes (audit M37), youngest first, for the
   * band-level rules (the quiz recommender, the dashboard fit). All three
   * bands mean "Any age". Exact ages live on the groups: Adult Bootcamps is
   * `["adult"]` here while its groups take players from 16, because a band
   * cannot say "16 and up" and a 14-year-old must never be offered an adult
   * group on the band alone. `ageGroup` is derived from this.
   */
  ageBands: AgeBand[];
  /**
   * The numeric span the program's groups together cover, 1.0–7.0 in half
   * steps: the union of the groups' tier bands, for fit checks (the dashboard
   * suggestions, the viewer panel). Cards and pages show the groups' level
   * tags, never this span. Unset renders nothing, never a guess.
   */
  levelMin?: number;
  levelMax?: number;
  /** One plain line on levels, lifted from the program's own copy. */
  levelNote?: string;
  /** The price in one line, built from the constants in programs.ts only. */
  priceSummary?: string;
  /** This season's status chip (owner default D11, "Groups forming"); comingSoon always wins. */
  enrollmentStatus?: "forming" | "invite-only";

  schedule?: string;
  priceCents?: number;
  currency?: "CAD" | "USD";
  ageGroup?: string;
  includes?: string[];

  /**
   * The weekly classes, one per group with a set day and time, derived from
   * the groups (backlog #20). Empty while the lineup sets none (owner,
   * 2026-11-30); unset for a program with no fixed class.
   */
  timetable?: TimetableSlot[];
  /** The price with its mechanic, spelled out (ops/briefs/voice.md rule 2). */
  priceLine?: string;
  /** One line pointing a visitor to a related program. */
  related?: { text: string; label: string; href: string };
  /**
   * Retired from public listings (programs page, sitemap, admin picker,
   * recommender), but still resolvable by id so old cohort and enrollment
   * rows keep rendering their title.
   */
  unlisted?: boolean;
};
