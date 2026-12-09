"use client";

import { useEffect } from "react";
import { captureFirstTouch } from "@/lib/firstTouchBrowser";
import { forgetQuizFlag } from "@/lib/useQuizStatus";

/**
 * Records where a visitor came from on the first page load (backlog #26):
 * a tagged URL or an external referrer goes into localStorage once, for 90
 * days, and the quiz sends it with the answers. Client-side navigations keep
 * the same landing, so a mount effect is enough. Renders nothing, sends
 * nothing, and never touches GA.
 *
 * It is the one island the root layout mounts on every page, the legal pages
 * included (they draw no header or footer), so it also clears the retired
 * quiz flag there (backlog #73); the quiz hook does the same wherever a
 * quiz-aware button mounts first, and the clean-up runs once per page load.
 */
export function FirstTouchCapture() {
  useEffect(() => {
    captureFirstTouch();
    forgetQuizFlag();
  }, []);
  return null;
}
