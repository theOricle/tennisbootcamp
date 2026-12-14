// Who sends the site's emails to players. Canada's anti-spam law (CASL)
// requires them to identify the sender and how to reach them.
// The repo is public, so the mailing address is never committed: it comes from
// the server env var BUSINESS_MAILING_ADDRESS (set in Vercel). While it is
// unset the sender line leaves the address out. The phone number is the same:
// BUSINESS_PHONE, a server setting, never typed here. The written agreement
// (src/lib/agreementTerms.ts) names the supplier with both, and is not sent
// while either is unset.

export const BUSINESS_NAME = "Tennis Bootcamp";
export const OWNER_NAME = "Sina Kassaian";
export const CONTACT_EMAIL = "info@tennisbootcamp.ca";
/** Read at call time, so the tests can set and unset it. */
export function mailingAddress(): string {
  return (process.env.BUSINESS_MAILING_ADDRESS ?? "").trim();
}
/** The supplier's phone number, from the server setting. Read at call time. */
export function businessPhone(): string {
  return (process.env.BUSINESS_PHONE ?? "").trim();
}
