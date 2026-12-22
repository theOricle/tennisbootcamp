// The tier line (audit H6, M36; design specs §3.3; five tiers since
// 2026-10-13) — the one line used everywhere a rank or a span is shown.
//
// `rail`: five tier groups of thirteen pips that step up in height and
// colour, Beginner to High Performance — the game-rank meter. The first four
// groups hold two pips each; High Performance holds five (5.0–7.0), and the
// groups are sized by their pip count, so every pip is the same width. It
// shows a player's position (lit up to the current pip, a caret above it), a
// provisional estimate (the likely tier outlined), a span (lit inside the
// band), a set of tiers (one per group of a program), a span or a set with
// a named marker, or nothing (ghost). It never scrolls: every pip stays at
// least 14px wide at 272px.
//
// `ladder`: the five emblems on a connected line, horizontal (five columns)
// or vertical (High Performance on top, DOM order Beginner-first), with node
// states for a level, a span or a set, and blurbs when asked. Never a
// horizontal scroller — any md+ surface narrower than 480px uses `vertical`
// or the rail.
//
// Colour never carries the rank alone: the tier name is in text beside every
// rail, or in the line's accessible name.

import {
  LEVEL_MAX,
  LEVEL_MIN,
  TIERS,
  TIER_COUNT,
  TIER_COUNT_WORD,
  TIER_LADDER_SPAN,
  LEVEL_STEPS,
  formatLevelNumber,
  levelNumber,
  tierForLevel,
  tierIdsInRange,
  tierProgress,
  tierRangeForLevels,
  type Tier,
  type TierId,
} from "@/lib/tiers";
import { PIP_UNLIT, TIER_PIP, TIER_PIP_OUTLINE } from "@/lib/tierStyle";
import { TierEmblem } from "./badges";
import type { EmblemState } from "./emblemGeometry";

export type TierLineSpan = {
  min?: number | string | null;
  max?: number | string | null;
};

export type TierLineProps = {
  variant: "rail" | "ladder";
  /** The player's level: "you are here". */
  level?: number | string | null;
  /** The level is a quiz estimate, not a coach-set level. */
  provisional?: boolean;
  /** A cohort's or program's level band. */
  span?: TierLineSpan | null;
  /**
   * The tiers a program's groups are built for, one per group (owner,
   * 2026-10-13: one level tag per group). Lit as a set, not a range: a
   * program with Beginner, Novice and High Performance groups lights those
   * three and leaves Intermediate and Advanced unlit.
   */
  tiers?: readonly TierId[] | null;
  /** A named player marker on a span or set rail ("You", "Maya"). */
  marker?: { level: number; label: string } | null;
  /** Rail: pip heights. */
  size?: "xs" | "sm" | "md";
  /** Ladder: `responsive` is vertical below md, horizontal at md and up. */
  orientation?: "horizontal" | "vertical" | "responsive";
  /** Ladder: smaller emblems and cells. */
  density?: "default" | "compact";
  /** Ladder: each tier's one-line blurb. */
  showBlurbs?: boolean;
  /** Rail: text labels. `all` collapses to `ends` below md. */
  labels?: "none" | "ends" | "all";
  className?: string;
};

type Mode = "position" | "span" | "set" | "ghost";

function resolveMode(props: TierLineProps): Mode {
  if (levelNumber(props.level) !== null) return "position";
  if (props.span && tierRangeForLevels(props.span.min, props.span.max)) return "span";
  if (props.tiers && props.tiers.length > 0) return "set";
  return "ghost";
}

/** The tier ids of a set, de-duplicated and ascending. */
function setIds(tiers: readonly TierId[] | null | undefined): TierId[] {
  return [...new Set(tiers ?? [])].filter((id) => TIERS.some((t) => t.id === id)).sort((a, b) => a - b);
}

/** "Beginner, Novice and High Performance". */
function listNames(ids: readonly TierId[]): string {
  const names = ids.map((id) => TIERS[id - 1].name);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** "Five tiers, Beginner to High Performance." */
const LADDER_SENTENCE = `${capitalize(TIER_COUNT_WORD)} tiers, ${TIER_LADDER_SPAN}.`;

/** The index of a level on the thirteen-step grid, clamped. */
function stepIndex(level: number): number {
  const clamped = Math.min(LEVEL_MAX, Math.max(LEVEL_MIN, level));
  return Math.round((clamped - LEVEL_MIN) * 2);
}

const LIME = "bg-[#B4E655]";
const CONNECTOR_OFF = "bg-white/15";

// ─── Rail ─────────────────────────────────────────────────────────────────────

/** Pip height per tier group and size, as complete class literals. */
const RAIL_HEIGHT: Record<"xs" | "sm" | "md", Record<TierId, string>> = {
  xs: { 1: "h-[3px]", 2: "h-[3px]", 3: "h-[3px]", 4: "h-[3px]", 5: "h-[3px]" },
  sm: { 1: "h-[4px]", 2: "h-[6px]", 3: "h-[8px]", 4: "h-[10px]", 5: "h-[12px]" },
  md: { 1: "h-[6px]", 2: "h-[9px]", 3: "h-[12px]", 4: "h-[15px]", 5: "h-[18px]" },
};

/**
 * Each group's share of the rail is its pip count (two per tier, five for
 * High Performance), so every pip is the same width. Complete literals.
 */
const RAIL_GROUP_FLEX: Record<TierId, string> = {
  1: "flex-[2]",
  2: "flex-[2]",
  3: "flex-[2]",
  4: "flex-[2]",
  5: "flex-[5]",
};

function Caret({ dashed }: { dashed: boolean }) {
  return (
    <svg
      viewBox="0 0 8 5"
      width={8}
      height={5}
      aria-hidden="true"
      className="absolute -top-[8px] left-1/2 -translate-x-1/2"
    >
      {dashed ? (
        <path d="M0.8 0.6 H7.2 L4 4.2 Z" fill="none" stroke="#FFFFFF" strokeWidth={0.9} strokeDasharray="1.6 1.1" />
      ) : (
        <path d="M0 0 H8 L4 5 Z" fill="#FFFFFF" />
      )}
    </svg>
  );
}

function Rail(props: TierLineProps) {
  const { size = "sm", labels = "none", provisional = false, marker = null, className = "" } = props;
  const mode = resolveMode(props);
  const level = levelNumber(props.level);
  const tier = tierForLevel(level);
  const progress = tierProgress(level);
  const range = mode === "span" && props.span ? tierRangeForLevels(props.span.min, props.span.max) : null;
  const spanMin = range ? levelNumber(props.span?.min ?? props.span?.max) : null;
  const spanMax = range ? levelNumber(props.span?.max ?? props.span?.min) : null;
  const lo = spanMin !== null && spanMax !== null ? Math.min(spanMin, spanMax) : null;
  const hi = spanMin !== null && spanMax !== null ? Math.max(spanMin, spanMax) : null;
  const set = mode === "set" ? setIds(props.tiers) : [];

  const current = mode === "position" && level !== null ? stepIndex(level) : -1;
  // A marker sits on a span (inside or outside its band) or on a set (one of
  // its tiers or not: the signed-in panel, backlog #123).
  const marked = (mode === "span" || mode === "set") && marker !== null;
  const markerIndex = marked && marker ? stepIndex(marker.level) : -1;
  const markerTier = marked && marker ? tierForLevel(marker.level) : null;
  const markerInRange =
    markerTier !== null && range !== null && markerTier.id >= range.min.id && markerTier.id <= range.max.id;
  const markerInSet = markerTier !== null && set.includes(markerTier.id);

  // Room above the pips for a caret, and for a marker's label.
  const headroom = markerIndex >= 0 ? "pt-7" : current >= 0 ? "pt-2.5" : "";

  function pipClass(t: Tier, index: number): string {
    if (mode === "position" && tier) {
      if (provisional) return t.id === tier.id ? TIER_PIP_OUTLINE[t.id] : PIP_UNLIT;
      if (index < current) return `${TIER_PIP[t.id]} forced-colors:bg-[color:Highlight]`;
      if (index === current) return `${TIER_PIP[t.id]} ring-[1.5px] ring-white forced-colors:bg-[color:Highlight]`;
      return PIP_UNLIT;
    }
    if (mode === "span" && lo !== null && hi !== null) {
      const step = LEVEL_STEPS[index];
      return step >= lo && step <= hi ? `${TIER_PIP[t.id]} forced-colors:bg-[color:Highlight]` : PIP_UNLIT;
    }
    if (mode === "set") {
      return set.includes(t.id) ? `${TIER_PIP[t.id]} forced-colors:bg-[color:Highlight]` : PIP_UNLIT;
    }
    return PIP_UNLIT;
  }

  // The marker's sentence goes into the track's accessible name: children of
  // role="img" are presentational, so an sr-only span inside it is never read.
  const markerWho = marker && markerTier ? `${marker.label === "You" ? "Your tier" : `${marker.label}'s tier`}, ${markerTier.name},` : null;
  const markerSentence =
    mode === "span" && markerWho
      ? `${markerWho} ${markerInRange ? "is in this range." : "is outside this range."}`
      : mode === "set" && markerWho
        ? `${markerWho} ${markerInSet ? "is one of them." : "is not one of them."}`
        : null;

  // Accessible name for the track; the pips themselves are hidden.
  let a11y: Record<string, string | number>;
  if (mode === "position" && tier && progress) {
    a11y = provisional
      ? {
          role: "img",
          "aria-label": `Likely ${tier.name}, provisional. Tier ${tier.id} of ${TIER_COUNT}.`,
        }
      : {
          role: "meter",
          "aria-label": "Tier",
          "aria-valuemin": 1,
          "aria-valuemax": TIER_COUNT,
          "aria-valuenow": tier.id,
          "aria-valuetext": `${tier.name}, level ${formatLevelNumber(level)}, tier ${tier.id} of ${TIER_COUNT}. ${progress.caption}`,
        };
  } else if (mode === "span" && range && lo !== null && hi !== null) {
    const who = range.min.id === range.max.id ? range.min.name : `${range.min.name} to ${range.max.name}`;
    a11y = {
      role: "img",
      "aria-label": `Built for ${who}, levels ${lo.toFixed(1)} to ${hi.toFixed(1)}${
        markerSentence ? `. ${markerSentence}` : ""
      }`,
    };
  } else if (mode === "set") {
    a11y = { role: "img", "aria-label": `Built for ${listNames(set)}${markerSentence ? `. ${markerSentence}` : ""}` };
  } else {
    a11y = { role: "img", "aria-label": `Unranked. ${LADDER_SENTENCE}` };
  }

  // Which names light up under the groups.
  function nameLit(t: Tier): boolean {
    if (mode === "position" && tier) return provisional ? t.id === tier.id : t.id <= tier.id;
    if (mode === "span" && range) return t.id >= range.min.id && t.id <= range.max.id;
    if (mode === "set") return set.includes(t.id);
    return false;
  }

  const ends = (() => {
    if (mode === "position" && tier && progress) {
      const left = provisional
        ? `Likely ${tier.name}`
        : `${tier.name} · Level ${formatLevelNumber(level)}`;
      // Inside the top tier the right end names the top of the ladder and
      // where it is, so a 5.5 still reads as a climb to 7.0.
      const right = progress.next
        ? `${progress.next.name} ${progress.nextLevel?.toFixed(1)}`
        : progress.atTop
          ? "Top of the ladder"
          : `Top of the ladder · ${LEVEL_MAX.toFixed(1)}`;
      return { left, right };
    }
    if (mode === "span" && range && lo !== null && hi !== null) {
      if (range.min.id === range.max.id) {
        return { left: `${range.min.name} · ${lo.toFixed(1)}–${hi.toFixed(1)}`, right: "" };
      }
      return { left: `${range.min.name} ${lo.toFixed(1)}`, right: `${range.max.name} ${hi.toFixed(1)}` };
    }
    if (mode === "set") {
      return { left: listNames(set), right: "" };
    }
    return { left: TIERS[0].name, right: TIERS[TIERS.length - 1].name };
  })();

  // An unranked rail has nothing to emphasise: both ends read the same.
  const endsRow = (
    <div className="mt-1.5 flex items-baseline justify-between gap-3 text-xs">
      <span className={mode === "ghost" ? "text-white/60" : "font-semibold text-white"}>{ends.left}</span>
      {ends.right && <span className="text-white/60">{ends.right}</span>}
    </div>
  );

  return (
    <div className={`min-w-0 ${className}`.trim()}>
      <div {...a11y} className={`relative ${headroom}`}>
        <div
          aria-hidden="true"
          className="flex items-end gap-1.5 forced-colors:border forced-colors:border-[color:CanvasText]"
        >
          {TIERS.map((t) => {
            const indices = LEVEL_STEPS.map((_, i) => i).filter(
              (i) => tierForLevel(LEVEL_STEPS[i])?.id === t.id
            );
            return (
              <div key={t.id} className={`flex ${RAIL_GROUP_FLEX[t.id]} items-end gap-[2px]`}>
                {indices.map((i) => (
                  <div
                    key={i}
                    className={`relative flex-1 rounded-[1px] ${RAIL_HEIGHT[size][t.id]} ${pipClass(t, i)}`}
                  >
                    {i === current && <Caret dashed={provisional} />}
                    {i === markerIndex && marker && (
                      <>
                        <Caret dashed={false} />
                        <span className="absolute -top-[26px] left-1/2 -translate-x-1/2 whitespace-nowrap text-xs font-semibold text-white">
                          {marker.label}
                        </span>
                      </>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
      {labels === "ends" && endsRow}
      {labels === "all" && (
        <>
          <div className="md:hidden">{endsRow}</div>
          {/* The names share the groups' widths, so each sits under its pips. */}
          <div className="mt-1.5 hidden gap-1.5 text-center text-xs md:flex">
            {TIERS.map((t) => (
              <span
                key={t.id}
                className={`${RAIL_GROUP_FLEX[t.id]} ${nameLit(t) ? "font-semibold text-white" : "text-white/55"}`}
              >
                {t.name}
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ─── Ladder ───────────────────────────────────────────────────────────────────

type NodeInfo = {
  tier: Tier;
  state: EmblemState;
  current: boolean;
  /** Reached, or inside the span: the connector towards the next node is lime when both are. */
  lit: boolean;
  suffix: string;
};

function ladderNodes(props: TierLineProps): NodeInfo[] {
  const mode = resolveMode(props);
  const level = levelNumber(props.level);
  const currentTier = mode === "position" ? tierForLevel(level) : null;
  const inSpan =
    mode === "span" && props.span
      ? tierIdsInRange(props.span.min, props.span.max)
      : mode === "set"
        ? setIds(props.tiers)
        : [];
  return TIERS.map((tier) => {
    if (mode === "position" && currentTier) {
      if (tier.id < currentTier.id) return { tier, state: "earned", current: false, lit: true, suffix: " (reached)" };
      if (tier.id === currentTier.id) {
        return props.provisional
          ? { tier, state: "provisional", current: true, lit: true, suffix: " (likely tier, provisional)" }
          : { tier, state: "earned", current: true, lit: true, suffix: " (your tier)" };
      }
      return { tier, state: "future", current: false, lit: false, suffix: "" };
    }
    if (mode === "span" || mode === "set") {
      const inside = inSpan.includes(tier.id);
      return inside
        ? { tier, state: "earned", current: false, lit: true, suffix: " (in this program)" }
        : { tier, state: "future", current: false, lit: false, suffix: "" };
    }
    return { tier, state: "earned", current: false, lit: true, suffix: "" };
  });
}

/** Node sizes as complete class literals: base + (id − 1) × 2, current +8. */
const NODE_DEFAULT: Record<TierId, string> = {
  1: "h-[32px] w-[32px]", 2: "h-[34px] w-[34px]", 3: "h-[36px] w-[36px]", 4: "h-[38px] w-[38px]",
  5: "h-[40px] w-[40px]",
};
const NODE_DEFAULT_CURRENT: Record<TierId, string> = {
  1: "h-[40px] w-[40px]", 2: "h-[42px] w-[42px]", 3: "h-[44px] w-[44px]", 4: "h-[46px] w-[46px]",
  5: "h-[48px] w-[48px]",
};
const NODE_COMPACT: Record<TierId, string> = {
  1: "h-[28px] w-[28px] md:h-[40px] md:w-[40px]", 2: "h-[30px] w-[30px] md:h-[42px] md:w-[42px]",
  3: "h-[32px] w-[32px] md:h-[44px] md:w-[44px]", 4: "h-[34px] w-[34px] md:h-[46px] md:w-[46px]",
  5: "h-[36px] w-[36px] md:h-[48px] md:w-[48px]",
};
const NODE_COMPACT_CURRENT: Record<TierId, string> = {
  1: "h-[36px] w-[36px] md:h-[48px] md:w-[48px]", 2: "h-[38px] w-[38px] md:h-[50px] md:w-[50px]",
  3: "h-[40px] w-[40px] md:h-[52px] md:w-[52px]", 4: "h-[42px] w-[42px] md:h-[54px] md:w-[54px]",
  5: "h-[44px] w-[44px] md:h-[56px] md:w-[56px]",
};

// Where a long plain name may break in a narrow ladder column (a soft hyphen
// shows only when the word has to break). Browsers' own hyphenation is not
// available everywhere, so the break points are written here; a name that no
// longer matches its entry falls back to the plain name. "High Performance"
// gets no soft hyphen: a browser fills the first line greedily and would
// print "High Perfor-" over "mance", so it breaks at its space instead
// ("High" over "Performance"), which fits every horizontal ladder column.
const SOFT_HYPHEN = "\u00AD";
const LADDER_BREAKS: Partial<Record<TierId, string>> = {
  1: `Begin${SOFT_HYPHEN}ner`,
  3: `Inter${SOFT_HYPHEN}mediate`,
  4: `Ad${SOFT_HYPHEN}vanced`,
};

function ladderName(tier: Tier): string {
  const broken = LADDER_BREAKS[tier.id];
  return broken && broken.split(SOFT_HYPHEN).join("") === tier.name ? broken : tier.name;
}

const LADDER_LABEL = `The ${TIER_COUNT_WORD} tiers, ${TIERS[0].name} (lowest) to ${TIERS[TIERS.length - 1].name} (highest)`;

function HorizontalLadder({
  nodes,
  compact,
  showBlurbs,
  level,
  className,
}: {
  nodes: NodeInfo[];
  compact: boolean;
  showBlurbs: boolean;
  level: number | null;
  className: string;
}) {
  const cell = compact ? "h-10 md:h-12" : "h-14";
  return (
    <ol aria-label={LADDER_LABEL} className={`grid grid-cols-5 gap-x-1 ${className}`.trim()}>
      {nodes.map((n, i) => {
        const prev = nodes[i - 1];
        const next = nodes[i + 1];
        const leftOn = prev ? prev.lit && n.lit : false;
        const rightOn = next ? next.lit && n.lit : false;
        const sizeClass = compact
          ? (n.current ? NODE_COMPACT_CURRENT : NODE_COMPACT)[n.tier.id]
          : (n.current ? NODE_DEFAULT_CURRENT : NODE_DEFAULT)[n.tier.id];
        return (
          <li
            key={n.tier.id}
            aria-current={n.current ? "step" : undefined}
            className="flex min-w-0 flex-col items-center text-center"
          >
            {/* Each half reaches 2px past its cell, so the two meet in the middle of the 4px column gap. */}
            <div className={`relative flex w-full items-center justify-center ${cell}`}>
              {prev && (
                <span
                  aria-hidden="true"
                  className={`absolute -left-0.5 right-1/2 top-1/2 h-0.5 -translate-y-1/2 ${leftOn ? LIME : CONNECTOR_OFF}`}
                />
              )}
              {next && (
                <span
                  aria-hidden="true"
                  className={`absolute left-1/2 -right-0.5 top-1/2 h-0.5 -translate-y-1/2 ${rightOn ? LIME : CONNECTOR_OFF}`}
                />
              )}
              <span className={`relative block shrink-0 ${sizeClass}`}>
                <TierEmblem tier={n.tier.id} state={n.state} fluid decorative />
              </span>
            </div>
            {/* A name wider than its column breaks at its soft hyphen
                ("Inter-mediate") rather than running into its neighbours;
                compact ladders keep 12px at every width. */}
            <span className={`mt-1.5 max-w-full text-xs font-semibold leading-tight text-white ${compact ? "" : "sm:text-sm"}`.trim()}>
              {ladderName(n.tier)}
              <span className="sr-only">{n.suffix}</span>
            </span>
            {n.current && level !== null && n.state !== "provisional" ? (
              <span className="mt-0.5 text-xs font-medium tabular-nums text-[#B4E655]">
                Level {formatLevelNumber(level)}
              </span>
            ) : (
              <span className="mt-0.5 text-xs tabular-nums text-white/60">{n.tier.band}</span>
            )}
            {showBlurbs && (
              <span className="mt-1.5 text-pretty text-xs leading-snug text-white/60">{n.tier.blurb}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function VerticalLadder({
  nodes,
  compact,
  showBlurbs,
  level,
  className,
}: {
  nodes: NodeInfo[];
  compact: boolean;
  showBlurbs: boolean;
  level: number | null;
  className: string;
}) {
  const size = compact ? 32 : 40;
  return (
    <ol aria-label={LADDER_LABEL} className={`flex flex-col-reverse ${className}`.trim()}>
      {nodes.map((n, i) => {
        const prev = nodes[i - 1];
        const next = nodes[i + 1];
        // Visually the next tier sits above this row, the previous below.
        const upOn = next ? next.lit && n.lit : false;
        const downOn = prev ? prev.lit && n.lit : false;
        const px = n.current ? size + 8 : size;
        return (
          <li
            key={n.tier.id}
            aria-current={n.current ? "step" : undefined}
            className="grid min-h-[52px] grid-cols-[48px_1fr] items-center gap-4 py-2"
          >
            {/* The emblem column stretches through the row's py-2, so the connectors meet across rows. */}
            <div className="relative -my-2 flex self-stretch items-center justify-center">
              {next && (
                <span
                  aria-hidden="true"
                  className={`absolute bottom-1/2 left-1/2 top-0 w-0.5 -translate-x-1/2 ${upOn ? LIME : CONNECTOR_OFF}`}
                />
              )}
              {prev && (
                <span
                  aria-hidden="true"
                  className={`absolute bottom-0 left-1/2 top-1/2 w-0.5 -translate-x-1/2 ${downOn ? LIME : CONNECTOR_OFF}`}
                />
              )}
              <TierEmblem tier={n.tier.id} state={n.state} size={px} decorative className="relative shrink-0" />
            </div>
            <div className="min-w-0">
              <p className="text-base font-semibold leading-snug text-white">
                {n.tier.name}
                <span className="sr-only">{n.suffix}</span>
                <span aria-hidden="true" className="text-white/60"> · </span>
                {n.current && level !== null && n.state !== "provisional" ? (
                  <span className="text-sm font-medium tabular-nums text-[#B4E655]">
                    Level {formatLevelNumber(level)}
                  </span>
                ) : (
                  <span className="text-sm font-normal tabular-nums text-white/60">{n.tier.band}</span>
                )}
              </p>
              {showBlurbs && <p className="mt-0.5 text-sm text-white/70">{n.tier.blurb}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Ladder(props: TierLineProps) {
  const { orientation = "horizontal", density = "default", showBlurbs = false, className = "" } = props;
  const nodes = ladderNodes(props);
  const compact = density === "compact";
  const level = resolveMode(props) === "position" ? levelNumber(props.level) : null;
  if (orientation === "horizontal") {
    return <HorizontalLadder nodes={nodes} compact={compact} showBlurbs={showBlurbs} level={level} className={className} />;
  }
  if (orientation === "vertical") {
    return <VerticalLadder nodes={nodes} compact={compact} showBlurbs={showBlurbs} level={level} className={className} />;
  }
  return (
    <>
      <VerticalLadder nodes={nodes} compact={compact} showBlurbs={showBlurbs} level={level} className={`md:hidden ${className}`} />
      <HorizontalLadder nodes={nodes} compact={compact} showBlurbs={showBlurbs} level={level} className={`hidden md:grid ${className}`} />
    </>
  );
}

export function TierLine(props: TierLineProps) {
  return props.variant === "ladder" ? <Ladder {...props} /> : <Rail {...props} />;
}
