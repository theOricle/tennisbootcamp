# Design System — Tennis Bootcamp

Concrete tokens and patterns. Apply these before inventing new styles.

## Color tokens

| Role | Value / Class |
|---|---|
| Page background | `#061427` (deep navy) |
| Lime primary — CTAs, accents | `#B4E655` |
| Lime secondary — gradient stops | `#8CC63F` |
| Body text on dark | `rgba(255,255,255,0.92)` / `text-white/90` |
| Muted body | `text-white/70` |
| Subtle / labels / captions | `text-white/60` (the floor, see below) |
| Disabled | `disabled:text-white/30` (disabled states only) |
| Card background | `bg-white/[0.03]` (`Card`; inputs and chips keep `bg-white/5`) |
| Card border | `border-white/10` |
| Lime tint chip | `bg-[#B4E655]/10 text-[#B4E655]` |
| Neutral chip (age, forming, invite only, full) | `border border-white/15 bg-white/5 text-white/85` |
| Coming Soon chip | `border border-dashed border-white/25 bg-[#061427] text-white/85` (never the warn yellow) |
| Info chip (make-up session, completed) | `bg-sky-400/15 text-sky-200` |
| Yellow warn chip (a real warning, e.g. "2 spots left") | `bg-yellow-400/10 border-yellow-400/30 text-yellow-200` |
| Error text | `text-red-400` |
| Control border (inputs, selects, unselected cells) | `border-white/35` (about 3.1:1 on the navy) |
| Selected text | lime with navy letters: `selection:bg-[#B4E655] selection:text-[#061427]`, once, on `<body>` |
| Page gradient overlay | `tb-gradient` (lime and navy glow, fades out at the bottom; `globals.css`) |

### Contrast floor (audit M23)

- Text that is not disabled is `text-white/55` or brighter; at 12px (`text-xs`) and below it is `text-white/60` or brighter. In practice: `/60` for labels, captions and hints, `/70` for muted body.
- Placeholders are `placeholder:text-white/50` or brighter: placeholder text is text, at 4.5:1 or more (white/50 is 5.1:1 on the footer line's `bg-white/5` field and 5.3:1 on the navy; white/45 was 4.37:1 and 4.48:1; backlog #115). The shared `INPUT_CLASS` (`src/components/ui/Input.tsx`, below), the newsletter's two email fields, whose placeholder is the only words a sighted visitor reads in them (their label is for screen readers), and every field with a class of its own (the admin forms, the dashboard's availability note, the program-interest form; backlog #118) are at `/50`. A placeholder never carries information the label does not (a format example is fine; the requirement goes in the label or hint).
- The only exceptions are disabled states (written as `disabled:` variants), decorative glyphs that are `aria-hidden`, and the tier graphics and email templates, which have their own rules.
- Controls keep a 3:1 boundary (WCAG 1.4.11): inputs, selects and unselected toggle cells use `border-white/35`.
- `npm test` (`test-forms-a11y.ts`) fails on `text-white/20`–`/50`, a placeholder below `/50` or `text-[10px]`/`text-[11px]` anywhere under `src`, outside `disabled:` variants and the tier components; `test-forms-a11y.ts` holds the shared input class at `/50` and `test-live-check-fixes.ts` the newsletter's email fields.

## Tier tokens (audit H6, owner D1; five tiers, owner 2026-10-13)

The level system has one colour ramp, slate → light slate → lime → lime → gold, held as `Tier.color` in `src/lib/tiers.ts` and read everywhere else from there. Tier colours live only in graphics (emblems, pips, connectors, the RankCard's top rule); tier names are white text. Gold is a token used nowhere but tier graphics. `npm test` (`test-tiers.ts`) asserts every colour is at least 4.5:1 on the navy and on a card, that navy on gold is at least 4.5:1, and that the five are distinct. The stored level never moved: the first four tiers hold one whole level each, High Performance holds 5.0–7.0.

| id | Tier | Levels | `color` | Hue family |
|---|---|---|---|---|
| 1 | Beginner | 1.0–1.5 | `#7D8CA3` slate | chalk |
| 2 | Novice | 2.0–2.5 | `#AEBBCD` light slate | chalk |
| 3 | Intermediate | 3.0–3.5 | `#8CC63F` (lime secondary) | lime |
| 4 | Advanced | 4.0–4.5 | `#B4E655` (lime primary) | lime |
| 5 | High Performance | 5.0–7.0 | `#E3C46F` gold | gold |

- Unlit pip: `bg-white/[0.10]`. Future-state emblem ink: `#6A727D` (flat white/40 on navy). Field tints: lime `#1E312D`, gold `#E3C46F`. Graphics only, never text.
- Class literals live in `src/lib/tierStyle.ts` (`TIER_PIP`, `TIER_PIP_OUTLINE`, `TIER_RULE`, `TIER_FRAME`, `tierStyle()`); every class is a complete literal so the JIT keeps it, and the test checks each hex against `TIERS[id].color`.
- No-gold fallback (if D1 is ever reversed): High Performance takes a solid light-slate (`#AEBBCD`) field with a navy motif and gold appears nowhere.
- Retired slugs (`love` … `grand-slam`, `elite`, `pro`, `world-class`) redirect to their live tier's emblem PNG (`LEGACY_TIER_SLUGS`, `next.config.ts`).

### Emblem frames

The motif inside each emblem is the one its rung always carried (High Performance keeps the trophy with laurel, the top of the ladder); the **frame** escalates, so the rank reads without colour (every adjacent pair differs in at least one feature; pinned by the test).

| Tier | Outer ring | Studs | Inner ring | Corners | Bevel | Field | Motif ink |
|---|---|---|---|---|---|---|---|
| 1 Beginner | 2 | – | faint white .12 | plain hex | – | navy | tier colour |
| 2 Novice | 2.5 | ✓ | faint | plain | – | navy | tier colour |
| 3 Intermediate | 2.5 | ✓ | faint | plain | – | lime tint | tier colour |
| 4 Advanced | 2.5 | ✓ | 1.5 in tier colour | plain | – | lime tint | tier colour |
| 5 High Performance | 3 | – | navy hairline .35 | notched | 1.5 | solid gold | navy |

- States: `earned` (the table), `future` (all ink `#6A727D`, outer ring only), `provisional` (dashed ring in the tier colour, motif at .6), `ghost` (dashed grey hexagon, no motif).
- Sizes: 20px minimum. 20–27px is the **mark** (outer shape only, stroke 5, no motif) and always sits beside the tier name in text. Standard sizes: 20 (chips), 28/40 (compact ladder), 32–44 (ladder), 56 (quiz result), 64/80 (RankCard), 128 (email PNG). The 16px chip glyph is retired.
- One primitive per job: `TierEmblem` (one tier), `TierLine` (`rail` and `ladder`; `level`, `span`, or `tiers` for a program's set of group levels), `RankCard` (a player's rank), `TierChip` / `TierRangeBadges` (inline tier text for players and cohorts) and `LevelTag` (a group's one level, or "All levels"; `plain` drops the chip and keeps the 20px mark and the name, for the group card's top row and the levels strip). No surface draws its own tier UI, and the line is never a horizontal scroller.
- `LevelsStrip` (`src/components/sections/LevelsStrip.tsx`; owner, 2026-11-17) is the five levels as one slim strip, the same component under the home page's program cards and under the filters on `/programs`: "Five levels. Each group trains at one." (the count from `TIER_COUNT_WORD`), the five `LevelTag plain` tags low to high (wrapping on phones, one row joined by hairlines from md), and one link, "How levels work →", to `/assessment#ladder`. It replaced the larger home band and the legend card in the `/programs` header. The tags name tiers, never groups.
- The rail's five groups are sized by their pip count (two each, five for High Performance), so every half step is the same width; inside High Performance the position mode still steps 5.0 → 7.0, and the right-hand label reads "Top of the ladder · 7.0" until the player is there.
- Words banned in tier UI: "unlock", "level up", "rank up", "next level", "journey", "Requires {tier}". Programs say who they are for; tiers above a player read as future, never locked.
- Text in tier UI follows the floor: white/55 minimum, white/60 at `text-xs`, nothing below 12px.

## Spacing

- **One Container rule** (audit H2): `Container` (`src/components/layout/Container.tsx`) is `mx-auto w-full max-w-6xl px-6`, and it is the only thing that sets a page's horizontal padding and max-width. The header, the footer, a breadcrumb and the page content all use it, so they share one left edge.
  - Pages apply it. Section components (`ProgramsGrid`, `LevelsStrip`, `HowJoiningWorks`, `WhereAndWho`, `GoodToKnow`, `JoinClosing`, `LessonsClosing`, `EventsList`, `EmailCapture`, `ProgramInterestForm`) never set `px-*`, `mx-auto` or `max-w-*xl` on themselves, and a page never cancels a gutter with `-mx-6`.
  - Full-bleed bands (the hero, the home page's band of three points, a page's `tb-gradient` header band, the `/programs` band that the catalog draws) paint their background edge to edge and put a `Container` inside.
  - A narrower reading measure goes on the text block (`max-w-2xl`), never on the container.
- Vertical rhythm: `py-12 md:py-16` for a page's content block (`PageStack` = Container + that rhythm + `space-y-16 md:space-y-20` between sections). The home page's sections sit closer, 40px apart on phones and 72px from md (`space-y-10 md:space-y-[72px]`).
- Card padding: `p-6` (compact) or `p-8` (primary cards)
- No horizontal scroll at 360, 390, 768, 1024 or 1440 (`scrollWidth === clientWidth`). Check a preview with `BASE_URL=<url> npm run check:overflow`. Every text flex child that can shrink gets `min-w-0`.

## Typography

Use the `Heading` primitive (`src/components/ui/Heading.tsx`, audit L1): the tag sets the outline, the size sets the look. All semibold with tight tracking; the home hero H1 is the one exception.

| Element | Classes |
|---|---|
| `h1` (`size="page"`) | `text-3xl font-semibold tracking-tight md:text-4xl` |
| `h2` (`size="section"`) | `text-2xl font-semibold tracking-tight md:text-3xl` |
| `h3` (`size="card"`) | `text-lg font-semibold tracking-tight` |
| Body (main) | `text-base text-white/75` |
| Body (smaller surfaces) | `text-sm text-white/70` |
| Form labels | `text-sm text-white/70` |
| Captions / micro | `text-xs text-white/50` |

Headings wrap balanced (backlog #80): `<body>` sets `text-balance` on every `h1`, `h2` and `h3`, so a heading on two lines or more splits them about evenly, and a long one doesn't leave one word alone at its end. A short title still can ("Where Athletes / Evolve!"): its words allow no better split. Balancing turns wrapping on, so a heading never carries `truncate` or `whitespace-nowrap`; a length inside one ("Book your 20-minute assessment") sits in a `whitespace-nowrap` span, or the balance splits it at its hyphen. "2-minute" never breaks after its hyphen in a button: the quiz's buttons (`TrackedButton track="quiz"`) and the side line's link keep their words on one line, and no heading says it.

## Component patterns

### Buttons
Use `Button` (a link) or `buttonClass(variant)` (a native `<button>`) from `src/components/ui/Button.tsx`. Every button is 44px tall or more.
```
Primary (lime) — the main button, "Join a bootcamp", and an open block's own "Enroll" on its group card (owner, 2026-11-19: its sign-up page and payment sit behind it; on a program booked by arrangement, "Ask about lessons"). The quiz is never a lime button:
  min-h-[44px] rounded-full bg-[#B4E655] px-6 py-3 text-sm font-semibold text-[#061427]
  hover:brightness-110 transition          (the one primary hover, audit M12)

Secondary (outline) — Book Your Assessment, Browse Programs, a by-approval block's "Ask to join", a full block's "Notify me" and the "Notify me" of a group with no open block, newsletter and notify submits:
  min-h-[44px] rounded-full border border-white/25 px-6 py-3 text-sm font-semibold text-white/80
  hover:border-white/45 hover:text-white transition

Ghost:
  text-sm font-semibold text-white/60 hover:text-white transition
```
CTA weights (brand.md; owner, 2026-11-16; the label "Join a bootcamp", owner 2026-11-17, read once from `JOIN_CTA_LABEL` in `src/lib/mainAction.ts`): "Join a bootcamp" is the lime primary on every public page, to `/programs`; on `/programs` the header's scrolls to the group list, and on a program page the panel's (drawn from md where the page has group cards) and the closing's scroll to the page's own. The quiz is its side line, a lime text link with its exact label: "Not sure which group? Take the 2-minute quiz". The two are one component, `MainAction` (with `QuizSideLine` for the line alone, and `QuizSideText` for its words inside another line: on a phone, the one over a program page's cards), in `src/components/ui/MainAction.tsx`; a signed-in account with quiz answers on file reads "Your quiz answers are in." and "Open your dashboard", and everyone signed out reads the new visitor's line, whatever their browser once sent (owner, 2026-11-18). "Book Your Assessment" and "Browse Programs" are outline secondaries; the newsletter is tertiary and never lime. On phones a sticky bottom bar (`MobileJoinBar`) carries the main button once the page's own has scrolled out, and never shows on `/programs` or below it; mark any in-page main button with `data-main-cta` so the bar hides while it is on screen. Pages not rebuilt yet (About, the assessment pages) keep their own buttons until they are.

### Icons
Small pictograms are inline SVG components in `src/components/ui/icons.tsx` (the map pin is `PinIcon` in `src/components/locations/LocationLine.tsx`, the one pin on the site): `stroke="currentColor"`, `aria-hidden`, `focusable="false"`, sized and coloured by class. The line weight is 2; the racket, bolt, rotate, point-play and stairs icons take a `strokeWidth` (the home band draws its three, the racket, the bolt and the stairs, at 1.8, the racket's strings and handle following in proportion; the joining steps draw theirs at 1.7). Decoration only: an icon never carries meaning the words beside it do not. No icon font and no package; a shape taken from the Lucide set says so in a comment, with its ISC licence.

### Cards
Use `Card` / `CARD_CLASS` (`src/components/ui/Card.tsx`, audit L1). No shadows on cards.
```
Standard:
  rounded-2xl border border-white/10 bg-white/[0.03] p-6
  hover (when the whole card is a link): border-white/25

Primary (wizard chrome) — rounded-3xl, the one surface with that radius:
  rounded-3xl border border-white/10 bg-white/5 p-6 md:p-8

Lime-tinted highlight:
  rounded-2xl border border-[#B4E655]/20 bg-[#B4E655]/5 p-5
```

### Form inputs
Use `INPUT_CLASS`, `LABEL_CLASS` and `HINT_CLASS` from `src/components/ui/Input.tsx` (audit L1, M19, M23):
```
rounded-2xl border border-white/35 bg-white/5 px-4 py-3
text-base text-white placeholder:text-white/50 hover:border-white/50
aria-[invalid=true]:border-red-400
focus:outline-none focus-visible:ring-2 focus-visible:ring-[#B4E655]/50
focus-visible:ring-offset-2 focus-visible:ring-offset-[#061427]
md:text-sm
```
Note: use `text-base` on mobile to prevent iOS auto-zoom; `md:text-sm` for desktop.

A dropdown on a public page is `Select` (`src/components/ui/Select.tsx`, backlog #80): the text field's own box, so the two match side by side, with the arrow drawn 16px from the edge and an answer too long for the box ending in an ellipsis. The quiz, the booking form, the sign-up page's player fields and the filters on `/programs` all draw it; `tight` is for two that share a phone's row (`/programs`). The account's player editor and the admin pages keep the browser's own arrow.

### Forms: validation and announcements (audit M18, M19)
- Every field has a real `<label htmlFor>`. A group of fields about one player is a `<fieldset>` with a `<legend>` naming them; a Remove button names who it removes ("Remove Player 2").
- The primary button stays enabled. Pressing it checks the form: each problem shows under its field (`FieldError`, wired with `fieldA11y(id, { error })` for `aria-invalid` and `aria-describedby`), focus moves to the first problem, and a wizard lists what is missing under its button. A filled field is also checked when it loses focus; nothing turns red while a person types.
- In a form that checks itself a required field carries `aria-required="true"` in place of the native `required`: a browser calls an empty one invalid before anyone has touched it. The quiz and the booking form do (backlog #80); the sign-in pages, the sign-up page's own fields and the newsletter and interest forms still carry the native one. `aria-invalid` comes only with a problem the page shows.
- The words come from `src/lib/formValidation.ts`: what is wrong and the one way out. A submit failure is a `FormAlert` (`role="alert"`) and always ends with info@tennisbootcamp.ca (`withHumanFallback`).
- Loading, saved and copied states are announced through `LiveStatus` (`role="status"`); a success that replaces the form takes focus.
- A multi-step wizard moves focus to the new step's `h1` (`tabIndex={-1}`, `useFocusOnChange`), and its progress bar is a `role="progressbar"`.
- A radio choice that is not a native radio (the booking slot picker) is `role="radiogroup"`/`role="radio"` with `aria-checked`, arrow keys and a ✓ as well as colour.

### Standalone links
Use `TextLink` or `TEXT_LINK_MUTED` / `TEXT_LINK_LIME` (`src/components/ui/TextLink.tsx`, audit L4): `inline-flex min-h-[44px] items-center` with the focus ring. Links inside running text stay inline. A link that keeps its line's look, a title with its arrow (the program titles on `/programs` and `/locations`) or the quiz side line's (and the Private Lessons closing's email link and the two links inside a sentence on `/login`, which wear it), takes `PADDED_INLINE_LINK` (`src/components/ui/MainAction.tsx`) instead: 13px of inline padding above and below makes the tap area 44px or more and moves nothing around it, and its focus ring hugs the words.

### Focus states (all interactive elements)
`FOCUS_RING` from `src/components/ui/focus.ts` (audit L7):
```
focus:outline-none
focus-visible:ring-2 focus-visible:ring-[#B4E655]/50
focus-visible:ring-offset-2 focus-visible:ring-offset-[#061427]
```
Never `focus:outline-none` without the ring, a read-only field included.

The sticky header never covers a focused control (backlog #80): `<html>` carries `scroll-pt-20`, which keeps 80px clear under a header 73px at its tallest, so tabbing backwards stops below it. An anchor still asks for `scroll-mt-24` and no other margin: the root counts it as the 16px left over, and an in-page link lands 96px from the top.

### Section accent rule (profile style)
```
border-l-2 border-[#B4E655] pl-4
```

### Chips / badges
```
inline-flex min-h-6 items-center rounded-full px-2.5 py-1 text-xs font-medium
(apply color tokens from table above; 12px is the floor, never text-[10px] or text-[11px])
```

### Coming-soon / alert blocks
```
rounded-2xl border border-[#B4E655]/20 bg-[#B4E655]/5 px-6 py-6
```

### Page header band
```
<div className="tb-gradient"><Container className="py-14 md:py-16">…</Container></div>
```
`tb-gradient` is a lime-and-navy glow painted on `::before` and mask-faded to transparent at the bottom, so the band never ends in a hard seam (audit L2).

### Motion
- Every looping or decorative animation is `motion-safe:` (`motion-safe:animate-bounce`); `globals.css` also stops animation and transition for `prefers-reduced-motion: reduce`.
- The hero particle wave loads after the page is idle, pauses off screen and in hidden tabs, and draws one still frame under reduced motion.

## Program photography (owner, 2026-10-12)

Program cards and the program page hero show **people playing**, not court diagrams (owner, 2026-10-12; supersedes D13 on those surfaces). One photograph per program, held as `Program.photo` (`src`, `width`, `height`, `alt`, and for the hero its `crop` and, where two people stand apart, `pair`) in `src/content/programs.ts`.

- **Source.** Free-licence stock for now (Unsplash License only, never an Unsplash+ or premium result), swapped for Sina's own consented session photos later. `public/images/programs/CREDITS.md` names the photographer and the photo page of every file; `npm test` (`test-program-groups.ts`) fails on a file that is missing from it.
- **Subject.** Matched to the audience: young players for Youth Bootcamps, adults for Adult Bootcamps, a coach with a player for Private Lessons. No logos, venue signage or identifiable brands. Nobody in a photo is presented as our student or coach, and the site never says they are.
- **File.** A 16:10 crop, at most 1600px wide and 250 KB, WebP, made with `sharp` from `node_modules`. Served through `next/image` with `sizes` set (`PHOTO_SIZES` on the card; `(min-width: 1024px) 900px, (min-width: 768px) 560px, 100vw` on the hero, wider than its column since the tall frame there crops the sides, with `priority`).
- **In the program page's hero** (backlog #76): on a phone a shallow 2:1 band above the title. From md the photo has no height of its own: it fills the rows beside it, so it ends level with the text and no empty block sits under it. From lg those rows are the title block and the price box; on a tablet the title block alone, with the box across under both, since a photo as tall as both would be too narrow there to hold the player whole. `crop` keeps the head, the racket and the feet in frame in both shapes (its second figure counts on a phone, its first from md). Check it at 390, 768, 1024 and 1440, signed out and signed in: a holder's box is taller, so the photo shows less of its width. `pair` gives two people who stand apart a wider column from lg (46%, not 38%); beside a holder's box the Private Lessons frame holds the coach.
- **Alt text.** A real description of the scene ("A young player in a cap steps into a forehand on an outdoor hard court."), never the program name and never "photo of". The card keeps it (the photo is content, not decoration); the stretched title link stays the card's one link.
- **Over the photo:** only the status chip, on an opaque navy disc in the top-right corner. No gradient scrim, no title, no scale on hover.
- **Group cards carry no photo.** The program's photograph identifies the program; a group is the decision data under it.

## Court Plates (program art)

The **Court Plates** (owner D13, 2026-10-09; audit H1) are the site's secondary program art since 2026-10-12: one court diagram per program, drawn in code as inline SVG from `src/lib/plates/`, on the enroll summary, the admin marks and previews, and the OG card; the dashboard draws none (backlog #105). Cards and the program page hero show photographs (above). No text in a plate, never a person or a venue; sharp at any DPR, about 6–10 KB, deterministic, and no image request.

- **One court, one camera.** Every plate draws the same court from the same fixed broadcast camera (`src/lib/plates/geometry.ts`); programs differ only by what happens on it (`src/lib/plates/specs.ts`). Youth: cross-court reps into a target zone. Adult Bootcamps: three flights from one spot, flatter and deeper as the level rises. The High Performance and Kids' Camp plates stay in the registry (the retired High Performance entry still points at its plate for old cohort rows). Anything new starts as `plate: "court"`.
- **Grammar.** Exactly one lime signature trace per plate, travelling left to right; support traces white @0.70; ghost @0.28; echoes lime @0.30/0.55; a dashed ground shadow under every trace; a bounce mark r 0.24 m and, on the signature only, a target ring r 0.75 m; a kick after the bounce; a ground zone lime @0.10; dotted footwork; player markers as a ground ring, a hairline and a contact dot, never a figure. Coming soon = long-dashed traces and outline-only bounces.
- **Honest physics, tested.** Every flight clears the net cord by at least 0.3 m and bounces inside the doubles court, in every cohort variant (`npm test`, `test-plates.ts`). At most 4 traces, 1 zone and 2 markers.
- **Tokens** (`src/lib/plates/tokens.ts`): bg `#061427`, run-off `#081A30`, court `#0B2342`, lines white @0.55, net cord white @0.70, signature `#B4E655`. Lime and white only; **tier colours never appear in a plate**.
- **Frames**, all `preserveAspectRatio="xMidYMid slice"`: `master` (`0 0 1600 1000`, 16:10, the admin gallery), `band` (`0 100 1600 800`, 2:1, the admin gallery), `strip` (`-100 215 1800 600`, 3:1, the enroll summary, admin and the OG card). Containers set an aspect ratio, never a fixed height: `relative overflow-hidden bg-[#061427]` + `aspect-[16/10]` / `aspect-[2/1]` / `aspect-[3/1]`; corners come from the container.
- **Stroke widths** are screen pixels with `vector-effect="non-scaling-stroke"`: `compact` (≤480px wide) court 1 / net 1.25 / signature 2 / support 1.5; `hero` (detail page) 1.25 / 1.5 / 2.75 / 1.75. The OG card uses `fixed` (hero × viewBox units per pixel, no vector-effect, because Satori ignores it).
- **Cohort variants** (`src/lib/plates/variant.ts`): the side of the court is hashed from the cohort id (`v` mirrors, `u` never); the cohort's level band profiles the signature flight; `artFocusForCohort` lights the Adult class the cohort trains in. Age is never encoded in the art.
- **Components:** `ProgramPlate` (the plate; decorative unless given a `label`, then `role="img"`), `PlateMark` (a 40–64px plan-view thumbnail, always decorative), `AgeBandChips` (age as a three-step glyph plus the exact `AGE_BAND_LABELS` text, neutral white).
- **Motion:** the one-shot reveal (`animate`) is kept for any surface that shows a plate as its hero, `motion-safe:` only. Traces wipe left to right over 900ms (the signature 140ms behind), shadows fade in, bounce marks and the ring pop; keyframes `plate-wipe`, `plate-pop` and `plate-fade` live in `tailwind.config.js` and fill backwards, so the finished plate is static. No surface scales a plate.
- **Sign-off gallery:** `/admin/art` (admin-gated, noindex) shows every plate in every frame, the coming-soon state, the Adult focus, the Youth profile, both sides, the marks and the age chips.

### No text or data baked into images

Art never carries data. No program name, number, tier span, price or date goes inside an image or a plate: level, age and price are rendered as HTML text and components *below* the art, so the words can change without the picture (audit H1). The Figma tiles with their titles baked in are deleted. A future owner photo (consented, real sessions only) lives in an "On court" strip on detail pages, never on a card, and never with text over it.

## Home page (owner, 2026-11-17)

Top to bottom, one idea a section:

- **Hero** (`Hero`): the tag "Group bootcamps · Toronto", the locked headline and paragraph, the main action, the player, the arrow. Its layers are unchanged (the particle wave, the glow, the scrim, the wordmark on computers). No price, no group size and no promise in the hero.
- **The three points** (`BootcampPoints`, words in `src/content/bootcamp.ts`; owner, 2026-11-17; the first two, owner 2026-11-19; the third, owner 2026-11-18): what a bootcamp is, in a thin full-bleed band with a hairline above and below (`border-y border-white/10`), straight under the hero and outside it. A real list of three, each a lime icon (`aria-hidden`; a racket, a bolt, a flight of five stairs, drawn at a 1.8 stroke on the same 24-unit grid, the racket's strings and handle in proportion to it) and one phrase with a bold lead: "**Tennis** technique, tactics and focus", "**Fitness** for power and stamina", "**Five levels** to climb" (the count from `TIER_COUNT_WORD`). On a phone: three rows of one line each, the icon 24px, the lead white 600 and the rest `text-white/75` at 15px (14px below 330px wide), 12px between rows, 18px above and below. From md: three equal columns with a hairline between them (`md:border-l`, 32px of padding after it), the icon 32px, the lead on its own line at 22px (20px between md and lg, a step set for the earlier "Tennis and fitness" and kept; tracking -0.02em) over the rest at 16px (14px between md and lg, where the columns are narrowest), 26px above and below; every phrase stays on one line at every width. No heading (the section is named for assistive tech, "What a bootcamp is"), no price, no group size, no link and no button.
- **"Our Programs"** (`ProgramsGrid`): the heading, the three programs as compact cards straight under it (no line between: the site states no general class length or classes a week), and the five levels as a strip under them (`LevelsStrip`).
- **"How joining works"** (`HowJoiningWorks`): an ordered list of three steps, each an icon in a 44px lime-tint ring (`border-[#B4E655]/40 bg-[#B4E655]/[0.08]`), a hairline joining the rings (down the left on phones, across the top from md): "Pick a group", "Pay online" ("By e-transfer.", no amount), "Start on court". No link in it.
- **Where and who** (`WhereAndWho`): two columns from md on hairlines, no boxes. "Where we train" (pin): "Toronto" over "Each group shows its location once our coaches choose it.", with no club and no map link (owner, 2026-11-30: a place only from a block the coach opens). "Coaching" (person): the coach's name and title, "About us →".
- **Closing** (`JoinClosing`): its line and the main action, side by side from md. No box, no fill. The line wraps balanced (`text-balance`), so a phone never leaves one word alone on its second line. The line is "Groups are open to join." while a block is open to join, and "Dates for new cohorts are coming." while none is (backlog #115; never "next cohort" or "coming soon", which About's own test reads as a move-up promise and as placeholder text): the page reads that on the server where it reads its groups and their seats (`anyBlockOpenToJoin`, the rule the `/programs` lead reads too; on a program page, its own cards) and passes it in, so the closing never fetches. A full block is not open to join; seats that could not be read leave a block open, as its card then reads "Open to join".

The events section still renders only with a real event, before the closing. The newsletter is the line at the top of the footer.

**No price of any kind on the home page** (owner, 2026-11-17): not on the compact cards, not in the steps, not in the page's search line. `npm test` (`test-joining-flow.ts`) renders the page and fails on a dollar sign.

### The Tennis and Fitness graphic (About)

`BootcampClass` (words in `src/content/bootcamp.ts`): until 2026-11-17 the band under the home page's hero, now on About, inside "How a cohort works", under that section's paragraph and list, across the section's column. It stands in for the paragraph that said how a class runs. Two blocks side by side from md, stacked on phones, a decorative rotate glyph between them: Tennis, the lime block (`#B4E655`, navy words, navy tiles with lime glyphs: Technique, Footwork, Tactics, Focus), and Fitness, the court-navy block (`#0B2342`, a white/16 hairline, the lime tag "Built for tennis", lime tiles with navy glyphs: Power (a bolt), Stamina (a charged battery), Stability (two equal weights level on a pivot) and Cardio (a heart with a pulse), owner 2026-11-19, one set at the site's stroke of 2 on the 24-unit grid). Under the blocks, two lines with lime icons: "Rotate between the two all class", "Finish with point play". Real headings and lists; every word is text.

- It is part of a page section, not a band: no heading of its own (the names are `h3`s under the section's `h2`), no hairlines, no `Container`, and no group-size line (About states the size once, in its list).
- Its scale is the page's: the blocks are `rounded-2xl` like the page's cards; the two names are bold at 28px on phones and 32px from md, with no lg step (the one place a heading is bold), so they never out-shout the page title (30px, 36px from md); the tiles are 52px with 28px glyphs.
- Shown once on the page, and on no other page.

## Program cards and group cards (audit H7, design specs §5; owner 2026-10-12; the simpler site, owner 2026-11-17)

Every program card is one component, `ProgramCard` (`src/components/sections/ProgramCard.tsx`), rendered through `ProgramCardList`, in two densities: the **spec sheet** (calm labelled rows on hairlines; no page draws it since the dashboard's "Suggested for you" became one row per program, backlog #105) and the **compact card** (the home page, which draws no card of its own). Every group listing is `ProgramGroupCard` (`src/components/sections/ProgramGroupCard.tsx`): the program pages and the `/programs` catalog.

### Program card

- **Compact (home):** the photograph (`Program.photo`, its real alt; a 116px column on the left on phones, 16:10 on top from md), the title as an `h3`, one line of who and when derived from the groups (`programWhoWhenLine()`: "Ages 7–17 · Days and times to be announced", "16 and up · Days and times to be announced", "Any age · By arrangement"; the days, "Ages 7–17 · Saturdays", only once the lineup sets them), and the decorative line "See groups →" ("See details →" for a program with no fixed class). No price (owner, 2026-11-17: none on the home page, "Rates on request" included), no description, no rows, no levels block, no chip. Three across from md. The whole card is the title's one link, to the program's page.
- **Spec sheet anatomy, top to bottom:** the photograph (`Program.photo`, 16:10, `next/image`, its real alt) with the status chip in its top-right corner (`programStatus()`: "Next cohort Oct 18" lime, "Groups forming" / "Invite only" neutral; a program with no timetable shows no chip, its eyebrow and When row already reading "By arrangement"; on an opaque navy disc, `right-3 top-3`; the only overlay allowed) · the eyebrow on a line of its own (`programEyebrow()`: "Juniors and teens · Days and times to be announced", "Any age · By arrangement"; "Juniors and teens · Saturdays" once a timetable has the days), so three titles in a grid sit level · the title as an `h3` · a two-line description · a real `<dl>` with **Ages** (`programAgeLabel()` from the groups: "7–17", "16 and up", "Any age"), **When** (one line per group, `formatGroupStart()` and the group's level-led name: "Sat 12:00 · Beginner Junior Bootcamp"; the schedule line for a program with no fixed class), **Price** (`priceSummary`, the whole price from the constants, stacked through `priceParts()`: the cohort total in white, "for six weeks" under it in white/60, no separator; never a per-session figure) and **Next** (the public cohort's schedule, only when a page passes one; its four parts wrap whole) · the **Levels** block (`LevelTags`: one `LevelTag` per distinct group level in ladder order, or "All levels"; the program's own `levelNote`; no span, band or rail) · the CTA line.
- **One link, one tab stop.** The title's `Link` is stretched over the card with `after:absolute after:inset-0`; the article is `relative` and nothing between the two is positioned (the photo column is `relative` for its chip, but it is the body's sibling, never an ancestor of the link); the focus ring sits on the article (`has-[a:focus-visible]:ring-2`). The CTA line is `aria-hidden`, and no other element in the card is interactive.
- **Spec sheet layout.** Stacked on phones; from md the card lies on its side (photo left in a `2fr/3fr` grid, `object-cover` filling the column), and at lg the three-column grid stacks it again, so a tablet never shows a 2 + 1 orphan.
- **Nothing on hover.** Border white/10 → white/25 and the arrow nudges 4px, `motion-safe:`. No scale, no zoom, no shadow, and no information appears on hover.
- **Dashboard fit:** `suggestProgramsFor()` (`src/lib/programCatalog.ts`) keeps programs that fit at least one player's age band and level; the dashboard shows each as one row, not a card: the program's name, its who-and-when line ending "Fits Maya" / "Fits you", and "See details" (The dashboard, below).
- **Levels block (owner, 2026-10-13):** the spec sheet shows one `LevelTag` per distinct group level in ladder order (`programLevelTags()`: Youth Bootcamps reads Beginner · Novice · High Performance; Private Lessons reads "All levels"), then the program's plain line. No span text, no band, no rail. The program page's "Levels in this program" names the same tags and lights them on the ladder (`TierLine tiers={…}`).

### Group card

- **One card per open block (owner, 2026-11-19 and 2026-11-20; `groupCards()`, `src/lib/groupBlocks.ts`):** every block a visitor may see (public, inviting or confirmed, not yet started) is a group card. From the block the card takes its dates, its class days and times, its location, its price and length, and its seats left; from the planned lineup only the program, the level tag, the level-led title and the ages. A block matches a planned group by program and level (the tier its band starts in), never by day or time, through the one rule the sign-up page and both payment routes read too (`cohortMatchesGroup`, `src/lib/programCatalog.ts`), so a card and its sign-up page always name the same group, its ages and its approval step; one that matches none still shows, titled from its own program and level ("Intermediate Youth Bootcamp") with its program's ages, in the program's run by level. Two open blocks of one group are two cards, the earliest first; the first keeps the group's id as its anchor, the next ones add "-2", "-3". A planned group with no open block keeps its own card.
- **Anatomy (owner, 2026-10-13: one level tag, level-led title; the short card, owner 2026-11-17; the dates, owner 2026-11-20):** top row, the one `LevelTag plain` on the left (the tier's 20px mark and name, or "All levels"; never a span, a band or a rail) and the status chip on the right · the group's level-led name as the title ("Beginner Junior Bootcamp", "High Performance Youth Bootcamp", "Intermediate Adult Bootcamp") · four plain lines, each with a 15px icon and no label: who (a person; `groupWhoLabel()`: "Ages 7–10", "Ages 16 and up", in white/90; the line says "Ages" itself, since its icon is not read aloud), the dates (a calendar; the block's first class to its last in the short style, "Jan 11 – Feb 15", the year only when the block runs into a new year, "Dec 5, 2026 – Jan 13, 2027", each date kept whole and the dash riding the first, in white at medium weight, the strongest of the four lines so two blocks of one group read as two options; "Dates coming soon" in white/60 for a group with no open block), the class days and times (a clock; `formatClassDays()`: "Sundays 4–5pm", "Sundays and Wednesdays 4–5pm", "Sundays 4–5pm, Wednesdays 6–7pm", each day's part wrapping whole and a time range never breaking at its dash; a group with no open block, "Days and times to be announced" in white/60, since the planned lineup sets no day or time, owner 2026-11-30), where (the pin; the block's place, `placeName()`: the club its location note names, the note as typed, wrapping where it must, or "Location to be announced" in white/60, as a group with no open block reads; never a default club) · the foot on a hairline, pinned to the bottom so sibling cards line up: the price once, stacked (the whole price, owner 2026-11-17: the block's own total at 18px semibold in white over its own length at 13px in white/60, with its class count, once a week or twice, in the same words ("for 6 classes over six weeks", "for 12 classes over six weeks"), owner 2026-11-20, so two cards' prices compare at a glance; for a group with no open block, from the constants with its class count (`GROUP_PRICE`); through `priceParts()`; never a per-session figure), and one button. No eyebrow, no labelled rows, no note, no Week 1 or Join row, no photo: the rules are said once on the page, under "Good to know".
- **States** (`groupStatus()` and `groupAction()`, `src/lib/programCatalog.ts`): **Open to join** (the neutral chip with a solid lime dot) and a lime "Enroll" · **{n} spots left** (the warn chip; "1 spot left") and a lime "Enroll" · **Full** (the neutral chip) and an outline "Notify me" · **By approval** (the neutral chip with a hollow white ring) and an outline "Ask to join". "Invite only" keeps its neutral chip and reads "Ask to join". **A group with no open block** (the owner's decision, 2026-11-20): "Dates coming soon" on the dates line and an outline "Notify me"; no "Open to join" chip and no seat count, while By approval, Invite only and Full keep theirs. A group with no fixed class shows no chip.
- **Seats:** "Full" and "{n} spots left" come from the seat count the enroll page uses (`src/lib/seatCount.ts`), read once per page render for the open blocks, by the block's id (`src/lib/groupSeats.ts`), on `/programs`, the program pages, the quiz's already-taken screen and the dashboard. The count shows at `LOW_SEATS_THRESHOLD` (3) or fewer, the enroll page's own threshold. A group marked `full` reads Full whatever the count; a failed or missing read reads "Open to join", never an error. Display only.
- **One interactive element:** the button, a plain link named for assistive tech with its group and its block's dates ("Enroll in the Beginner Adult Bootcamp, Jan 10 – Feb 14"), so two blocks of one group sound apart, with no second description. "Notify me" is named for what it does ("Notify me when a new cohort opens") and puts the focus in the newsletter form's email field (`NotifyLink`: the footer's line, or the `#cohorts` form on a program page with no open block; the plain jump without scripts). "Enroll" (owner, 2026-11-20; it read "Join" before) and "Ask to join" open the block's sign-up page, `/enroll/{cohortId}`, the same for everyone signed in or not; a by-approval block's page shows its approval step. "Notify me" goes to the footer's newsletter line (`#notify`), or to the page's own form where the page has one. The article carries the card's unique id and `scroll-mt-24`, so `/programs/youth-programs#high-performance` lands on the card.
- **Layout:** one column on phones, three across from md. In the narrow three-across cards of a tablet (md to lg) the tag and the chip stack, the row keeping the chip's room (52px) on a card with no chip so sibling titles stay level, and the button takes its own row under the price; from lg they sit side by side. The lime and the outline button share one height (46px).
- **Signed in** (owner, 2026-11-19): the quiz's already-taken screen (`AlreadyTakenPanel`, `src/components/quiz/AlreadyTakenPanel.tsx`) and the dashboard list the open blocks as the same cards (`OpenGroupsList`, `src/components/sections/OpenGroups.tsx`) under "Groups with dates", two across from sm, never a by-approval block (`signedInOpenCards`). Both list only the household's blocks (`accountOpenCards`: ages that take one of its players, never the level; on the dashboard, none it is in). The quiz's screen widens to `max-w-4xl` while it lists them, drops its own card so no card sits inside a card, says the two paths in one line and steps "Open your dashboard" back to an outline; with none listed it keeps its card and one plain line, then "Browse Programs" (no arrow since backlog #105). The dashboard draws every button an outline (`quiet`) under the next step, its one primary; with none listed, the line and "Browse Programs" with no box, and no section at all while "Open at your level" lists a group. The line is the one that is true (`OpenGroupsList`): "No group has dates yet." when no block is open at all, "No group with dates is open to you right now." when blocks are open but none is for them, or, on the quiz's screen, when every one for them is full (backlog #118: it then reads as with none listed). The dashboard's "Suggested for you" shows only while no group with dates is listed, one row per program. The quiz reads the blocks from its server layout (`src/app/intake/layout.tsx`), the dashboard from the cohorts it already reads.
- **What a page says about its cards** (fix round): on a program page the heading ("Three groups", and "Three groups on Saturdays" once every card has its day; the groups the cards show, counted once each: two blocks of one group are one group with two date options), the panel's price sentence (every card's, with dates or without, short and with its class count: "$210 for 6 classes" when they all cost the same, "from $210 for 6 classes" when they differ), the panel's schedule line (each day's classes in the cards' own time style, "Sundays 4–5pm, 5–6pm and 6–7pm", once every card has its days and times; "Days and times to be announced" while none has, the length alone while only some have; the Course markup's description repeats it) and "Next cohort starts" (the earliest first class shown), and the level tags read the cards the page shows; on `/programs` each program's line does too. With open blocks the cards carry every date, time, price and seat, so no list of cohort cards repeats them under the groups; with none, the newsletter form stands alone under the `#cohorts` anchor, where "Notify me" leads, with no heading or paragraph of its own over it (a signed-in holder reads "You're on our list: …" there), and the closing says that dates are coming (backlog #76).
- **A group with no fixed class** (private lessons) is one row, `ArrangedGroupRow`: its name, "By arrangement · Rates on request", and an outline "Ask about lessons", which opens an email to info@tennisbootcamp.ca with the subject "Private lessons", the address under it as plain text (13px, white/60) for a visitor with no mail app (backlog #103; it opened the quiz for the program until then). Its own page has one button to that email, the panel's lime "Ask about lessons", with the address under it the same way (the paragraph above the panel names no address), and closes on its own ask, `LessonsClosing`: "Tell us what you want to work on." with "Email info@tennisbootcamp.ca" under it at every width (beside it, a lone link at a computer's far right read as a footnote), the address a lime text link in the quiz side line's look (`SIDE_LINE_LINK`) to the same email, for everyone (a signed-in holder's panel has no "Ask about lessons"), with no second button and nothing about group bootcamps (backlog #115).
- **No photo on a group card;** the program's photograph identifies the program.

### The catalog (`/programs`)

- **Header band** (`tb-gradient`, drawn by `ProgramCatalog` so the filters sit inside it): the `h1` "Our Programs" and one lead ("Every group is a bootcamp: tennis and fitness in every class, in six-week cohorts. Pick your group and enroll.", the cohort length from the constant; no class length and no classes a week; while no block is open to join anywhere (none open, or every one full; `anyBlockOpenToJoin`, the closing's rule, backlog #115) its second line reads "Dates for the next cohort are coming. Choose Notify me to join our email list, where our coaches announce new dates.", in words for any screen, since every card's button then reads "Notify me"), both passed in by the page. No lime button in the band: the main button is the header's, and each group has its own.
- **Three labelled dropdowns** in one row from md (the location on a row of its own on phones): **Location** first (owner, 2026-10-12: "People need to choose location first"), drawn only once an open block names a club (owner, 2026-11-30): "All locations", chosen by default, then each club the open blocks name, from `src/content/locations.ts` ("Newtonbrook Tennis Club · North York"). With none named it is not drawn, never a choice with nothing behind it, and Age and Level sit side by side at every size. A chosen club lists the groups its blocks carry and private lessons, which take every location. Then **Player's age** (Any age · the three bands · the exact ages 7–17) and **Level** (Any level · the five tier names, no number bands). Under them the five levels as a strip (`LevelsStrip`), then the quiz side line. The rules are pure in `src/lib/programFilters.ts`: an age range matches a group when the ranges overlap; a tier matches a group's one level tag exactly (a group built for any level takes every tier).
- `ProgramCatalog` (`src/components/sections/ProgramCatalog.tsx`, client) lists every group at the chosen location (every group, with none chosen) under its program's heading row: the program's title as an `h2` that links to its page, and one derived line (`programHeadingLine()`: "Ages 7–17" and "Ages 16 and up" while the cards have no days, "Saturdays · ages 7–17" once every card has its day, "Any age · any level"). Then its groups as cards, or the one row for private lessons. No photo and no description in the list; both stay on the program's page. The groups sit under the `groups` anchor the main button scrolls to.
- **Closest fit:** for every program whose groups fit the age and location but none of which carries the chosen level, its nearest-level groups follow (`closestGroups()`, decided per program, so a 16-and-up adult group that matches a teen exactly never hides the youth program's nearest group) with one honest line ("The nearest levels to {Level} for {age}.", then week-one placement and the move-or-refund promise), so a filter is never a dead end. A program's reach is capped at the shortest distance any tagged group in the list has to the level (one tier when something matches exactly), so a 16- or 17-year-old filtering at Beginner, whose only youth group is High Performance four tiers up, sees the exact adult match and no Closest fit at all.
- The filter lives in the URL (`?location=newtonbrook&age=14&level=intermediate`, keys in that order; `?location=` only while a club is chosen, and a link to a club no open block names lists every group) so a list can be shared and the quiz result links to one (`quizCatalogHref()`). The selects read it through `useSearchParams` inside a Suspense boundary whose fallback is the unfiltered catalog (so the static page and a crawler see every group) and write it with `window.history.replaceState`, so a change never fetches.
- A results line (`role="status"`, `aria-live="polite"`, visually hidden: "7 groups", "3 groups for age 14 at Intermediate") announces each change to a screen reader. A section with no matching group disappears; private lessons, which takes every age and level, stays. When no group with a fixed class matches and none is near, a dashed box says what is true and what happens next: "No group matches that age and level." then the quiz link and "our coaches place you.", and one "Clear filters" text button (it keeps the location).
- **Good to know** (`GoodToKnow`, `src/components/sections/GoodToKnow.tsx`) follows the groups, and follows the groups on every program page with fixed classes: the `h2` on the left and the list on the right from md (`1fr / 1.7fr`), four rows, each under its own hairline and none after the last, so one line parts the section from the next (backlog #76), each with a 22px lime icon, an `h3`, one short paragraph and, where it has one, a lime text link: "Week one, on court" (the right-group promise) · "The High Performance Youth Bootcamp is by approval" (only where that group is listed; the group named in full, never the tier; who it is for, then what asking to join is) · "Want certainty first?" (the $20 mechanic, "Book Your Assessment →") · "Cancellations and make-ups" (one sentence from the policies, `CANCELLATION_LINE` in `src/content/policies.ts`: the days to cancel for any reason, read from `COOLING_OFF_DAYS`, then a class we cancel, made up first and a credit only when the make-up window can't hold it; "Program Policies →"). Two links, both text links.
- **Tokens:** card surface `rounded-2xl border border-white/10 bg-white/[0.03]`; eyebrow `text-xs font-semibold uppercase tracking-[0.12em] text-[#B4E655]`; spec label (`dt`) the same in `text-white/60`; spec value (`dd`) `text-sm text-white/90 tabular-nums`; hairline `border-t border-white/10`; dropdowns as in Form inputs (`Select`, `tight`); chips as in the colour table. Never on a card: "Book Your Assessment", an exclamation mark, "experience", "journey", a second button, or a hover-only strip.
- **Pinned by `npm test`** (`test-program-catalog.ts`, `test-program-groups.ts`, `test-five-levels.ts`, `test-joining-flow.ts`): the lineup, the helpers, the filter rules and URL (exact tag match, Closest fit), one interactive element per card and its four states, the seat rules, the level tags, the quiz's group lines, the redirects and the photographs.

### The program page (`/programs/{slug}`; backlog #76)

- **On a phone the groups come first:** the breadcrumb, the photo, the label, the title, its one sentence, the age and level chips, then the groups: their heading, one line ("Pick a group by age and level.", or "Pick a group by level." where every group takes the same ages, then the quiz side line's words) and the cards. The first card's level tag and title are on a 390×844 screen. What the cards and "Good to know" say again is not drawn above them: the paragraph and a visitor's price box show from md. A signed-in holder's panel (which of their players fit, "Update availability") is under the cards there, in the same box, so it never pushes them down as it loads. It says there is nothing else to do only to a family whose players are all placed or have taken the quiz.
- **Private Lessons** has no cards, so it keeps its paragraph and its price box on a phone, with its one ask, "Ask about lessons", inside the first screen and a half.
- **From md** the photo is on the left and the text on the right: the title block with the paragraph (two sentences at most, `text-base`, `max-w-md`, about 65 characters a line), then the price box with the main button, the quiz and the assessment. The line over the cards leaves the quiz to the box.
- **A place** shows under the chips only once every card has one (each place once, a club with its map link), as the schedule line names days; until then each card says its own, or "Location to be announced".
- **One order.** The order in the markup is the order seen at every width. The one part that moves, a holder's panel, is drawn twice, each copy `display: none` at the other's width, so a screen reader and the Tab key meet it once.
- **Body text** is 16px on a phone (`text-base md:text-sm` where a computer reads 14px), with `text-pretty` so no last line holds one word; the price line wraps balanced (`text-balance`), since the Private Lessons one otherwise ends on two words alone. A line with a line height of its own names it again from `md` (`leading-relaxed md:text-sm md:leading-relaxed`), since a named size resets it. The cards, chips and links keep their own sizes.
- **Pinned by `npm test`** (`test-groups-first.ts`): the order at both widths, the one panel, the two sentences, the place line, the one hairline, the cancellation sentence, the one email form and the 16px.

### Footer

`Footer` (`src/components/layout/Footer.tsx`; owner, 2026-11-17). On top, the one newsletter line the public pages share: "Be first to know when a new cohort opens.", the email field and the outline "Notify me" button on one row (`EmailCapture variant="line"`, its own `source`, the same bot check), with the id `notify` for a "Notify me" button to point at. Never two newsletter forms on one page: a page that renders its own (`EmailCapture`'s band, marked `data-page-newsletter`: a program with no public cohort, Events, Video Lessons) hides the line through a `:has()` variant. Not under the quiz or the booking form, which ask for an email themselves (`isEmailFormPath`, `src/lib/mainAction.ts`; backlog #80); the sign-in pages keep it. A full group's "Notify me" on the quiz's already-taken screen opens the one on `/programs`. Then the columns: the logo and tagline · Site (Programs, Locations, About, Assessment) · Policies · Contact. Then the copyright and the credit line. Every row is a 44px target. The header carries Programs and About only; Locations and Assessment live here.

## Locations (owner, 2026-10-12; the place only from a block the coach opens, owner 2026-11-30)

The clubs are data (`src/content/locations.ts`: id, name, area, and a Google Maps search link; no street address, hours or court counts). No group names one by default: the planned lineup carries none (`ProgramGroup.locationId` is null), and a block's place comes from its location note (`placeForCohort()`: the club the note names, the note as typed, or none yet, "Location to be announced"). One set of pieces in `src/components/locations/`, never redrawn per page:

- `LocationLine`: the pin (lime, 16px), the name in white semibold, " · " and the area in white/70, and on pages the inline "Open in Google Maps ↗" link (program page hero). `LocationBlock`: the same stacked for a narrow column, the map link a standalone 44px link (no page draws it since the dashboard's "Where we train" card left, backlog #105). `MapLink`: the link itself, `target="_blank" rel="noopener noreferrer"`, its accessible name naming the club and the new tab. `PlaceLine`: a block's place on the program page's line under its chips, one line per place its cards name: a club as `LocationLine` with the map link, a note as typed in white semibold, or "Location to be announced" in white/70 (the program page draws none until every card has a place, since its cards say their own, backlog #76).
- On `/programs` the location is the catalog's first dropdown once an open block names a club (above). On the home page it is the "Where we train" column of `WhereAndWho`: "Toronto" over "Each group shows its location once our coaches choose it.", with no club and no map link, on hairlines with no box.
- `/locations` ("Our Locations", linked from the footer): a header band, then one card per place in a `5fr/7fr` grid: each club an open block names (its name, area, map link and club-membership line), each place typed in a note (as typed), then "Location to be announced" with "Toronto" under it; each card with a secondary "Browse Programs" (a club's opens the catalog at that club) and its list, "What runs here" at a place and "Groups with no location yet" on the card with none, each program a link with its groups and times on hairlines (a 44px target on a phone, `PADDED_INLINE_LINK`); then the closing (`JoinClosing`).
- The enroll summary opens with a **Location** box above the plate: a club's name, area and map link, its club-membership line (`membershipNoteFor()`) under it; a note as typed; or "To be announced" and "We'll confirm it before your first class."; the confirmation's detail list starts with Location.
- Structured data: the Organization's `areaServed` is the city; a `Place` (name, and a `PostalAddress` of locality, province and country only; `placeJsonLd()`, `src/lib/structuredData.ts`) only on a program's `CourseInstance`, one per club its open blocks train at.

## Anti-patterns — do NOT use

- Glassmorphism (heavy `backdrop-blur` on cards)
- SaaS-style multi-stop or rainbow gradients
- Floating drop-shadows on dark cards
- Generic stock photo overlays
- Text drop shadows
- Neon glows or "tech startup" curved tags
- Gradients for their own sake (use flat lime + navy)

## Brand voice in UI copy

- Write as a world-class coach speaking directly to a motivated player
- Confident, athletic, premium — not salesy, casual, or exclamation-heavy
- Refer to `ops/briefs/brand.md` for full voice guidelines before writing any public-facing copy

## The dashboard (backlog #105)

`src/app/dashboard/DashboardView.tsx`; lists in `src/lib/dashboardCalm.ts`; pinned by `test-dashboard-one-look.ts`.

- **Order:** the welcome (`Heading` h1, "Edit profile" beside it, no card) · the next step (the page's one `Card` with a lime button, and only when there is something to do) · "Coming up" · one card per group · "Groups with dates" (`OpenGroupsList`, the /programs cards, drawn quiet; left out while "Open at your level" lists a group) · "Open at your level" (private blocks only, each titled by its group card's name) · the players · "Suggested for you", one row per program, only when no group with dates is listed.
- **Section pattern:** under the next step each section is heading left, content right from `lg` (`lg:grid-cols-[minmax(0,1fr)_minmax(0,2.3fr)]`), the "Good to know" pattern on /programs; stacked below `lg`.
- **Rules:** no capital label over a heading; every heading on the `Heading` scale; one card style and never a card inside a card; rows sit on hairlines (`divide-y divide-white/10`); no shadow, no side stripe; no court plate and no age chips on a group card; no arrow typed after a link's words; one lime button at most; one time style, the cards' own ("7–8pm", "6pm"); every date and time range the page draws kept whole on a phone (`keepWhole`: no-break spaces inside a date and a word joiner after a range's dash, so a line breaks before them, never at "Nov" / "14" or "7–" / "8pm").
- **A player** is one row: the tier emblem (44px), the name, the level as one line, the week as one line with "Edit times", which opens the same `AvailabilityEditor` grid (closed by default).
- **Loading and error** (`DashboardStates.tsx`) keep the page's shape: a skeleton of the welcome, the card and two sections; the error as a heading, one line with info@tennisbootcamp.ca and an outline "Refresh".
- **Footer:** the newsletter line is not drawn on a signed-in page (`isPrivateAreaPath`, `src/lib/mainAction.ts`); the availability legend reads 12-hour times, display only.
