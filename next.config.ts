import type { NextConfig } from "next";
import { LEGACY_TIER_SLUGS } from "./src/lib/tiers";
import { LEGACY_PROGRAM_REDIRECTS } from "./src/lib/programRedirects";

/** Sent on every route (backlog #30): full URL to our own origin, origin only
 * to anyone else, nothing over a downgrade — so an invite link's token never
 * reaches a third party through the Referer header. */
export const REFERRER_POLICY = "strict-origin-when-cross-origin";

/**
 * HTTPS only, for two years, on this host and every subdomain (backlog #83).
 * No preload: that list is a one-way door, and it is the owner's to choose.
 * The host already sends "max-age=63072000" on its own for the custom
 * domain; this adds includeSubDomains.
 */
export const HSTS = "max-age=63072000; includeSubDomains";

/** What the policy is built from: all read at build time, none typed in. */
export type CspInput = {
  /** NEXT_PUBLIC_SUPABASE_URL: the browser signs in and reads its own rows there. */
  supabaseUrl?: string | null;
  /** NEXT_PUBLIC_GA_ID: with none, no analytics script loads, so no analytics host is allowed. */
  gaId?: string | null;
  /** `next dev`: React's dev tools need eval and the reload socket. Never in a build. */
  dev?: boolean;
  /** A Vercel preview deployment: Vercel adds its comments toolbar to the page there, and only there. */
  vercelPreview?: boolean;
};

/** A URL's origin ("https://abc.supabase.co"), or null when it is not an http(s) URL. */
function originOf(url: string | null | undefined): string | null {
  try {
    const parsed = new URL((url ?? "").trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/**
 * The Content-Security-Policy, as directive → sources (backlog #83). No
 * nonce: a nonce makes every page render per request, and the public pages
 * stay static. So scripts and styles allow inline ('unsafe-inline'): Next
 * writes its own inline scripts into every page, the analytics start-up is
 * inline, and React writes style attributes. What the policy does hold:
 * where a script may be loaded from, where the page may send data, what may
 * frame it, where a form may post, and no plugins or <base> tricks.
 *
 *   default-src      'self': anything not named below (media, workers, the
 *                    manifest, frames) comes from the site only.
 *   script-src       the site, Next's inline scripts, and the analytics
 *                    library's host when analytics is on.
 *   style-src        the site's stylesheet and inline styles.
 *   img-src          the site (next/image, the tier emblems, the share
 *                    cards), data: (the sign-in code's QR picture, image
 *                    placeholders) and blob:; the analytics hosts' pixel.
 *   font-src         the site: next/font serves Geist from our own origin.
 *   connect-src      the site's own API, the Supabase project, and the
 *                    analytics endpoints. Card checkout is a page
 *                    navigation to Stripe, never a fetch, so Stripe is not
 *                    here; the WebGL court draws with no request at all.
 *   object-src       'none': no plugins.
 *   base-uri         'self': no <base> pointing links elsewhere.
 *   form-action      'self': no form posts to another site. Card checkout
 *                    and the assessment payment move to Stripe with
 *                    window.location, which this does not govern, and no
 *                    form on the site posts to a route that redirects away.
 *   frame-ancestors  'none': nobody frames the site (X-Frame-Options says
 *                    the same to older browsers).
 */
export function contentSecurityPolicyDirectives(input: CspInput = {}): Record<string, string[]> {
  const supabase = originOf(input.supabaseUrl);
  const analytics = Boolean(input.gaId && input.gaId.trim());
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      ...(input.dev ? ["'unsafe-eval'"] : []),
      ...(analytics ? ["https://www.googletagmanager.com"] : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": [
      "'self'",
      "data:",
      "blob:",
      ...(analytics ? ["https://*.google-analytics.com", "https://*.googletagmanager.com"] : []),
    ],
    "font-src": ["'self'"],
    "connect-src": [
      "'self'",
      ...(supabase ? [supabase] : []),
      ...(analytics
        ? ["https://*.google-analytics.com", "https://*.analytics.google.com", "https://*.googletagmanager.com"]
        : []),
      ...(input.dev ? ["ws:"] : []),
    ],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  if (input.vercelPreview) {
    // Vercel's preview toolbar (comments on a preview deployment), from
    // Vercel's own list of what it loads. Never on the live site.
    directives["script-src"].push("https://vercel.live");
    directives["style-src"].push("https://vercel.live");
    directives["img-src"].push("https://vercel.live", "https://vercel.com");
    directives["font-src"].push("https://vercel.live", "https://assets.vercel.com");
    directives["connect-src"].push("https://vercel.live", "wss://ws-us3.pusher.com");
    directives["frame-src"] = ["https://vercel.live"];
  }
  return directives;
}

/** The policy as the header's one line. */
export function contentSecurityPolicy(input: CspInput = {}): string {
  return Object.entries(contentSecurityPolicyDirectives(input))
    .map(([directive, sources]) => `${directive} ${sources.join(" ")}`)
    .join("; ");
}

/** The policy this build sends, enforced (not report-only), from the build's own settings. */
export const CONTENT_SECURITY_POLICY = contentSecurityPolicy({
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  gaId: process.env.NEXT_PUBLIC_GA_ID,
  dev: process.env.NODE_ENV === "development",
  vercelPreview: process.env.VERCEL_ENV === "preview",
});

/**
 * Platform hygiene (audit L26): no page may be framed (clickjacking), no
 * response is MIME-sniffed, and the browser features the site never uses are
 * switched off. Stripe Checkout is a redirect, never an iframe, so framing
 * is denied outright.
 * Since backlog #83 the browser is also told to use HTTPS only (HSTS) and
 * what the pages may load and where they may send data (the policy above).
 */
export const SECURITY_HEADERS: readonly { key: string; value: string }[] = [
  { key: "Referrer-Policy", value: REFERRER_POLICY },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  { key: "Strict-Transport-Security", value: HSTS },
  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
];

/**
 * The tier names became plain words on 2026-10-12 (Love → Beginner …), and
 * the ladder became five tiers on 2026-10-13 (Elite, Pro and World Class
 * folded into High Performance); the emblem PNG routes moved with their
 * slugs each time. Emails already sent still point at the old paths, so each
 * old slug redirects permanently to its live one (src/lib/tiers.ts
 * LEGACY_TIER_SLUGS).
 */
export const TIER_EMBLEM_REDIRECTS = Object.entries(LEGACY_TIER_SLUGS).map(([from, to]) => ({
  source: `/tier-emblem/${from}`,
  destination: `/tier-emblem/${to}`,
  permanent: true,
}));

/**
 * Program pages that left the catalog on 2026-10-12 (owner): High
 * Performance is a group inside Youth Bootcamps, so its old page lands on
 * that group's card; Kids' Summer Camp lands on /programs
 * (src/lib/programRedirects.ts).
 */
export const PROGRAM_REDIRECTS = LEGACY_PROGRAM_REDIRECTS.map(({ from, to }) => ({
  source: `/programs/${from}`,
  destination: to,
  permanent: true,
}));

/** A month: next/image keeps an optimized image this long (audit L24). */
export const IMAGE_CACHE_TTL_SECONDS = 60 * 60 * 24 * 31;

const nextConfig: NextConfig = {
  // No "X-Powered-By: Next.js" banner (audit L26).
  poweredByHeader: false,
  // next dev writes no AGENTS.md: agents here follow CLAUDE.md, not Next's agent rules or upgrade reminders.
  agentRules: false,
  // Also turns off Next's own advisory check in dev and build; CI's npm audit covers high and critical.
  experimental: { agentUpgrade: false },
  images: {
    // AVIF first, then WebP (audit L24).
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: IMAGE_CACHE_TTL_SECONDS,
  },
  async redirects() {
    return [...TIER_EMBLEM_REDIRECTS, ...PROGRAM_REDIRECTS];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [...SECURITY_HEADERS],
      },
    ];
  },
};

export default nextConfig;
