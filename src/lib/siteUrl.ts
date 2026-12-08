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
 * site's address (NEXT_PUBLIC_SITE_URL, else the fallback); on a Vercel
 * preview, that preview's own host (VERCEL_URL, which Vercel sets), so a
 * test checkout there comes back to the build that started it.
 */
export function ownOrigin(
  env: { siteUrl?: string; vercelEnv?: string; vercelUrl?: string } = {
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL,
    vercelEnv: process.env.VERCEL_ENV,
    vercelUrl: process.env.VERCEL_URL,
  }
): string {
  const preview = (env.vercelUrl ?? "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (env.vercelEnv === "preview" && /^[a-z0-9.-]+$/i.test(preview)) return `https://${preview}`;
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
