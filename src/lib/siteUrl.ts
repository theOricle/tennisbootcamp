// Canonical site origin for metadataBase, robots.txt and the sitemap.
//
// Reads NEXT_PUBLIC_SITE_URL so the switch to https://tennisbootcamp.ca is a
// Vercel env change with no code change. The vercel.app origin stays the
// fallback until the custom domain is attached.
const FALLBACK_SITE_URL = "https://tennisbootcamp-seven.vercel.app";

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || FALLBACK_SITE_URL).replace(
  /\/+$/,
  ""
);

/**
 * The address a payment returns to: this deployment's own, from the server's
 * settings and nothing else. Never the request's Origin or Host header and
 * never a field of its body, so a crafted request cannot point Stripe's
 * "back to the site" link at another host. Live, and anywhere else, the
 * site's address (NEXT_PUBLIC_SITE_URL, else the fallback). On a Vercel
 * preview, the branch's address (VERCEL_BRANCH_URL, which Vercel sets): it
 * is the one a tester opens, so the cookies of the session that started the
 * payment are there when Stripe sends them back. With none set, that
 * build's own host (VERCEL_URL). Only this return address changes on a
 * preview; SITE_URL, the canonical address, never does.
 */
export function ownOrigin(
  env: { siteUrl?: string; vercelEnv?: string; vercelUrl?: string; vercelBranchUrl?: string } = {
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL,
    vercelEnv: process.env.VERCEL_ENV,
    vercelUrl: process.env.VERCEL_URL,
    vercelBranchUrl: process.env.VERCEL_BRANCH_URL,
  }
): string {
  if (env.vercelEnv === "preview") {
    for (const value of [env.vercelBranchUrl, env.vercelUrl]) {
      const host = (value ?? "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
      if (/^[a-z0-9.-]+$/i.test(host)) return `https://${host}`;
    }
  }
  return (env.siteUrl?.trim() || FALLBACK_SITE_URL).replace(/\/+$/, "");
}

/**
 * An address without its host: the path, query and all. A step that sends
 * the browser straight on with no payment page in between (a test run with
 * no Stripe key, a free assessment) answers this, so the person stays on the
 * host they are on, and still nothing is read from the request.
 */
export function pathOnly(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url.startsWith("/") && !url.startsWith("//") ? url : "/";
  }
}
