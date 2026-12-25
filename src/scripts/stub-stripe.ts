// Import this file, after ./stub-seat-db and ./stub-route-run, before a route
// that reaches Stripe: the card checkout (src/app/api/checkout/route.ts,
// through src/lib/payments.ts) and the Stripe webhook
// (src/app/api/webhooks/stripe/route.ts). test-card-then-etransfer.ts runs
// both whole, on the path a live card payment takes.
//
// `npm test` never talks to Stripe. ./stub-seat-db removes the Stripe key, so
// every route test so far ran the card checkout in mock mode, where a
// checkout holds no seat and a payment settles nothing: the live path had no
// route test. This stands in for the `stripe` package:
//
//   checkout.sessions.create   keeps what it was asked for (stripe.created)
//                              and answers a stand-in session, no call made
//                              (or refuses once, stripe.refuseNext);
//   webhooks.constructEvent    reads the event a test wrote (completedEvent)
//                              when it carries the stand-in signature, and
//                              refuses anything else, as a bad signature is;
//   checkout.sessions.list     finds nothing.
//
// `withLiveCard` sets a stand-in key shaped like a live one for the steps a
// test wants on the live path, and takes it away again. It is no key: nothing
// here leaves this process, and no client is ever built from it. Test-only:
// nothing under src/app or src/components imports it.

import Module from "node:module";

type Resolve = (this: unknown, request: string, ...rest: unknown[]) => string;
type Metadata = Record<string, string>;
export type CreatedSession = { id: string; params: { metadata?: Metadata } & Record<string, unknown> };

export const stripe: {
  /** Every Checkout session asked for, in order, with what it was asked with. */
  created: CreatedSession[];
  /** True: the next session asked for is refused, as when Stripe cannot be reached. Then false again. */
  refuseNext: boolean;
} = { created: [], refuseNext: false };

const SIGNATURE = "stand-in-signature";
const SETTINGS = {
  // Shaped like a live key so the site takes the live path; it is not a key.
  STRIPE_SECRET_KEY: "sk_live_stand-in",
  STRIPE_WEBHOOK_SECRET: "stand-in-webhook-secret",
};

export default class Stripe {
  checkout = {
    sessions: {
      create: async (params: CreatedSession["params"]) => {
        if (stripe.refuseNext) {
          stripe.refuseNext = false;
          throw new Error("stand-in: Stripe could not be reached");
        }
        const id = `cs_stand_in_${stripe.created.length + 1}`;
        stripe.created.push({ id, params });
        return { id, url: `https://checkout.stripe.test/${id}` };
      },
      list: async () => ({ data: [] }),
    },
  };
  webhooks = {
    constructEvent: (rawBody: string, signature: string, secret: string) => {
      if (signature !== SIGNATURE || secret !== SETTINGS.STRIPE_WEBHOOK_SECRET) throw new Error("stand-in: bad signature");
      return JSON.parse(rawBody);
    },
  };
}

/** Run something with card payments live (a stand-in key), and take the key away again after. */
export async function withLiveCard<T>(run: () => Promise<T>): Promise<T> {
  Object.assign(process.env, SETTINGS);
  try {
    return await run();
  } finally {
    for (const name of Object.keys(SETTINGS)) delete process.env[name];
  }
}

/**
 * The webhook delivery for a session that was paid: its body and headers. A
 * live payment by default (livemode true), carrying the metadata the checkout
 * gave the session.
 */
export function completedEvent(
  session: CreatedSession,
  opts: { livemode?: boolean } = {}
): { body: string; headers: Record<string, string> } {
  return {
    body: JSON.stringify({
      id: `evt_${session.id}`,
      type: "checkout.session.completed",
      livemode: opts.livemode ?? true,
      data: { object: { id: session.id, payment_status: "paid", metadata: session.params.metadata ?? {} } },
    }),
    headers: { "stripe-signature": SIGNATURE, "content-type": "application/json" },
  };
}

const loader = Module as unknown as { _resolveFilename: Resolve };
const original = loader._resolveFilename;

loader._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
  if (request === "stripe") return __filename;
  return original.call(this, request, ...rest);
};
