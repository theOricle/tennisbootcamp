// Run from project root: npx tsx src/scripts/test-admin-shell.ts
//
// Pins backlog #96, point 4: the admin pages carry neither the floating
// "Join a bootcamp" bar nor the footer's newsletter line. Both already read
// the one list of pages that are not public (PRIVATE_AREA_PREFIXES,
// src/lib/mainAction.ts); this holds them to it for the admin home and for
// a cohort's own page, and changes no component.
// Exits non-zero on any failure.

import "./stub-server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { FooterNewsletter } from "../components/layout/FooterNewsletter";
import {
  JOIN_BAR_HIDDEN_PREFIXES,
  PRIVATE_AREA_PREFIXES,
  headerJoinAllowedOn,
  isPrivateAreaPath,
  joinBarAllowedOn,
} from "../lib/mainAction";
import { NEWSLETTER_ANCHOR } from "../content/site";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8").replace(/\r\n/g, "\n");
const footerLine = (pathname: string | null) =>
  renderToStaticMarkup(
    createElement(PathnameContext.Provider, { value: pathname }, createElement(FooterNewsletter, { id: NEWSLETTER_ANCHOR, className: "line" }))
  );

/** The admin home, the cohort list, one cohort's page, and the forms each can take. */
const ADMIN = ["/admin", "/admin/", "/admin/cohorts", "/admin/cohorts/", "/admin/cohorts/bootcamps-winter-a-2027-01-10", "/admin/cohorts/abc?tab=invites", "/admin/players"];
/** Public pages, and paths that only look like the admin. */
const PUBLIC = ["/", "/about", "/locations", "/assessment", "/administration", "/admins", "/programs-admin"];

console.log("The admin pages: no floating Join a bootcamp bar, no newsletter line");
check("the admin is on the list of pages that are not public", (PRIVATE_AREA_PREFIXES as readonly string[]).includes("/admin"));
check("…and the bar's hidden list carries it", (JOIN_BAR_HIDDEN_PREFIXES as readonly string[]).includes("/admin"));
for (const path of ADMIN) {
  check(`${path}: the floating bar may not show`, !joinBarAllowedOn(path));
  check(`${path}: the footer renders no newsletter line, no email field and no anchor`, footerLine(path) === "", footerLine(path).slice(0, 80));
  check(`${path}: read as a page that is not public, so the header's button hides too`, isPrivateAreaPath(path) && !headerJoinAllowedOn(path));
}
for (const path of PUBLIC) {
  check(`${path}: a public page keeps the bar and the line`, joinBarAllowedOn(path) && footerLine(path).includes('type="email"') && !isPrivateAreaPath(path));
}
{
  const bar = read("src/components/layout/MobileJoinBar.tsx");
  check("the bar reads that rule for the page it is on, and draws nothing when it says no", bar.includes("const allowed = joinBarAllowedOn(pathname);") && bar.includes("if (!allowed || signedIn) return null;"));
  const line = read("src/components/layout/FooterNewsletter.tsx");
  check("the footer's line reads the path alone", line.includes("if (isPrivateAreaPath(pathname)) return null;"));
}

console.log(failed === 0 ? "\nAll admin-shell checks passed." : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
