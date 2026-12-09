"use client";

import { startTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { buttonClass } from "@/components/ui/Button";
import { useErrorReport } from "@/lib/browserErrorReport";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  // One report to the error log each time this screen shows (backlog #117).
  useErrorReport(error, "page");
  // "Try again" asks the server for the page again, then clears the error,
  // in one transition (backlog #103). reset() alone redraws the page from
  // what the browser already holds, so a server read that failed (Supabase
  // or the Sheet timing out) stayed failed until a reload.
  const tryAgain = () => {
    startTransition(() => {
      router.refresh();
      reset();
    });
  };

  return (
    <main className="flex min-h-[70vh] flex-col items-center justify-center px-6 bg-[#061427] text-white">
      <div className="max-w-md w-full text-center">
        <p className="text-sm font-semibold uppercase tracking-widest text-[#B4E655]">
          Error
        </p>
        <h1 className="mt-3 text-2xl font-semibold text-white">
          Something went wrong
        </h1>
        {/* The human fallback, as on every failure (audit L12, voice.md). */}
        <p className="mt-3 text-sm text-white/70">
          We hit an unexpected error. Try again, or head back home. If it keeps
          happening, email{" "}
          <a
            href="mailto:info@tennisbootcamp.ca"
            className="text-[#B4E655] underline-offset-2 hover:underline"
          >
            info@tennisbootcamp.ca
          </a>
          .
        </p>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <button type="button" onClick={tryAgain} className={buttonClass("primary")}>
            Try again
          </button>
          <Link href="/" className={buttonClass("secondary")}>
            Back to Home
          </Link>
        </div>
      </div>
    </main>
  );
}
