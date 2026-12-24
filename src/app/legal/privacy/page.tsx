import type { Metadata } from "next";
import { errorLogOn } from "@/lib/errorReport";
import { PrivacyBackButton } from "./PrivacyBackButton";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "What Tennis Bootcamp collects, why, who processes it for us, and how to see, correct or delete your information.",
  alternates: { canonical: "/legal/privacy" },
};

const EFFECTIVE_DATE = "December 24, 2026";

function Email() {
  return (
    <a href="mailto:info@tennisbootcamp.ca" className="text-[#B4E655] hover:underline">
      info@tennisbootcamp.ca
    </a>
  );
}

/**
 * Who processes it, and what for. `whenOn` is what the line says once its
 * service is switched on: Sentry's says "once we turn it on" only while the
 * error log has no valid key (errorLogOn, the check every send makes). The
 * page reads whether a valid key is set, never the key.
 */
const PROCESSORS: { name: string; use: string; whenOn?: string }[] = [
  { name: "Supabase", use: "Accounts and our database." },
  { name: "Vercel", use: "Hosts this website." },
  {
    name: "Resend",
    use: "Sends account links, quiz results, bookings, invitations, written agreements and receipts.",
  },
  { name: "MailerLite", use: "Sends the newsletter, only if you opt in." },
  {
    name: "Google Sheets",
    use: "Our internal records of quiz answers, newsletter and program-interest sign-ups, assessment bookings and results, and enrollments.",
  },
  { name: "Google Analytics", use: "Measures how the site is used." },
  { name: "Stripe", use: "Processes card payments." },
  {
    name: "Sentry",
    use: "Tells us when something on the site breaks, once we turn it on.",
    whenOn: "Tells us when something on the site breaks.",
  },
];

export default function PrivacyPolicyPage() {
  const sentryOn = errorLogOn();
  return (
    <main className="min-h-screen bg-[#061427] text-white">
      <div className="mx-auto max-w-2xl px-6 py-14">
        <div className="mb-8 rounded-xl border border-yellow-400/30 bg-yellow-400/10 px-4 py-3 text-sm text-yellow-200">
          <strong>Interim, pending legal review.</strong> This policy describes how the site
          handles your information today. It will be replaced with a lawyer-reviewed version.
        </div>

        <h1 className="text-2xl font-bold text-white">Privacy Policy</h1>
        <p className="mt-1 text-sm text-white/60">Effective {EFFECTIVE_DATE}</p>

        <div className="mt-8 space-y-8 text-sm leading-relaxed text-white/75">
          <section>
            <h2 className="mb-3 text-base font-semibold text-white">Who we are</h2>
            <p>
              Tennis Bootcamp is run by Sina Kassaian in Toronto. Questions about this policy or
              your information go to <Email />.
            </p>
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold text-white">What we collect and why</h2>
            <div className="space-y-4">
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-semibold text-white">Account and player details</p>
                <p className="mt-1">
                  Names, email, phone, age group, level, availability and any notes you give
                  us. This includes household members an account holder adds, such as a child
                  or a spouse. We ask that a child&apos;s details come from their parent or
                  guardian. We use these to place each player, build groups that fit their
                  schedule, and contact you about training. The site also notes how you found
                  it, for example the link or ad you came from, and saves that with your quiz
                  answers.
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-semibold text-white">Assessment results</p>
                <p className="mt-1">
                  After an assessment, the level the coach assigns and the coach&apos;s notes on
                  your game. We use these to place you in a group at your level.
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-semibold text-white">Enrollment details</p>
                <p className="mt-1">
                  When you enroll, each player&apos;s date of birth. For anyone under 18, a
                  parent or guardian&apos;s name, email and phone. We also record the name typed
                  to sign the waiver, when it was signed and which version of the waiver it was.
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-semibold text-white">Booking, enrollment and payment records</p>
                <p className="mt-1">
                  What you booked or enrolled in, when, and whether it has been paid. Before you
                  pay to enroll, we email you the written agreement and keep a copy, with the
                  time we sent it. We never see or store card numbers: card payments go through
                  Stripe, and e-transfers arrive at our bank.
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-semibold text-white">Messages you send us</p>
                <p className="mt-1">
                  Emails and requests you send, so we can answer them.
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-semibold text-white">Photos and video</p>
                <p className="mt-1">
                  We may photograph or film training sessions. Section 5 of the{" "}
                  <a href="/legal/waiver" className="text-[#B4E655] hover:underline">
                    Terms &amp; Liability Waiver
                  </a>{" "}
                  explains how, and how to tell your coach you don&apos;t want to be filmed.
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-semibold text-white">How the site is used</p>
                <p className="mt-1">
                  Pages visited and steps completed, measured through Google Analytics, so we
                  can see what works on the site and fix what doesn&apos;t. See the Google
                  Analytics section below.
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-semibold text-white">How often a form is sent</p>
                <p className="mt-1">
                  To stop abuse, the site counts how often a form is sent from one IP address or
                  with one email address, and how many sign-in links go to one account. It keeps
                  a scrambled code in place of each address or account, with the form and the
                  time. Each one is deleted once it is a day old, as new forms come in.
                </p>
              </div>
            </div>
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold text-white">Who processes it for us</h2>
            <ul className="space-y-2">
              {PROCESSORS.map((p) => (
                <li key={p.name}>
                  <span className="font-semibold text-white">{p.name}</span> — {sentryOn && p.whenOn ? p.whenOn : p.use}
                </li>
              ))}
            </ul>
            <p className="mt-3">
              A report to Sentry holds the error message, where in our code it happened, the
              page it was on and the time. It never holds your IP address or your cookies.
              Before a report goes, we take out any email address, phone number, date or postal
              code we find in the message. We can&apos;t always spot a name, so a name in the
              message can still be in a report to Sentry.
            </p>
            <p className="mt-3">
              Some of these services store data outside Canada.
            </p>
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold text-white">Email</h2>
            <p>
              Emails about the quiz, your account, bookings, enrollments and invitations to
              groups that fit your level and schedule are sent because you asked us to place
              you. The newsletter only goes to people who opted in. Every newsletter has an
              unsubscribe link, and you can withdraw at any time by emailing <Email />.
            </p>
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold text-white">How long we keep it</h2>
            <p>
              We keep your information while your account is open. Newsletter and
              program-interest sign-ups without an account are kept until you ask us to delete
              them. Unsubscribing stops the newsletter but does not delete your sign-up. We keep
              the copy of the written agreement we emailed you even if you never pay or your
              account is closed. Nothing deletes it on its own. Ask us and we delete your
              information, except payment records, which we must keep for six years for tax
              purposes.
            </p>
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold text-white">Your rights</h2>
            <p>
              You can ask to see, correct or delete your information by emailing <Email />. We
              reply within 30 days.
            </p>
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold text-white">
              Google Analytics and opting out
            </h2>
            <p className="mb-3">
              Google Analytics starts when a page loads and sets cookies in your browser. We
              don&apos;t ask first. Google receives the page address, your device and browser
              type, and your approximate location.
            </p>
            <p>
              Google offers a browser add-on that stops Google Analytics from measuring your
              visits. You can install it from{" "}
              <a
                href="https://tools.google.com/dlpage/gaoptout"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#B4E655] hover:underline"
              >
                tools.google.com/dlpage/gaoptout
              </a>
              .
            </p>
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold text-white">Cookies the site sets itself</h2>
            <p className="mb-3">
              Signing in sets the cookies that keep you signed in. When you start paying for a
              group, the site sets a cookie that marks the spot it is holding for you, so your
              own held spot is not shown to you as taken if you come back. It lasts as long as
              the hold. If you came from an emailed invitation and pay by card, a second cookie
              keeps your invitation open for up to 24 hours, in case you come back from the
              payment page without paying. Both work only on that group&apos;s sign-up page.
            </p>
            <p className="mb-3">
              The site also keeps a few items in your browser&apos;s storage. One is how you
              first found the site, such as the link or ad you came from; after 90 days a newer
              visit can replace it. Quiz answers you have not sent yet, the details the quiz
              passes to the assessment booking form, and the e-transfer instructions shown after
              a sign-up are kept until you close the tab at the latest. A marker that an
              assessment booking was counted stays, so it is counted once.
            </p>
            <p className="mb-3">
              Clearing your browser&apos;s cookies and site data removes all of these.
            </p>
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold text-white">Changes to this policy</h2>
            <p>
              Changes will be posted on this page with a new effective date.
            </p>
          </section>
        </div>

        <div className="mt-10">
          <PrivacyBackButton />
        </div>
      </div>
    </main>
  );
}
