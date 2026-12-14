// The error screens' report to the error log (backlog #117). Same origin
// only: the browser never talks to Sentry, so no third-party script and
// nothing new for a content security policy. POST only, at most 2 KB, with
// only digest, path, name, message and screen; everything else is dropped
// and the rest scrubbed, every link included, before it leaves. With no
// SENTRY_DSN, or from anywhere but our own pages, it answers 204 and does
// nothing. The rules live in src/lib/errorReport.ts.

import { handleBrowserReport, methodNotAllowed } from "@/lib/errorReport";

export function POST(request: Request): Promise<Response> {
  return handleBrowserReport(request);
}

export function GET(): Response {
  return methodNotAllowed();
}

export function HEAD(): Response {
  return methodNotAllowed();
}

export function PUT(): Response {
  return methodNotAllowed();
}

export function PATCH(): Response {
  return methodNotAllowed();
}

export function DELETE(): Response {
  return methodNotAllowed();
}

export function OPTIONS(): Response {
  return methodNotAllowed();
}
