/**
 * Next.js App Router paywall example — issue #875
 *
 * Wraps a Next.js Route Handler with marcPaywallNext so that requests lacking
 * valid x402 payment are rejected with a 402 Payment Required response.
 *
 * The Next.js adapter works with the Edge Runtime as well as Node.js because
 * it uses the standard Web Fetch API (Request / Response) rather than
 * Node.js http primitives.
 */

import { marcPaywallNext } from "marc-stellar-sdk";

const PAY_TO =
  process.env.PAY_TO ?? "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";

/**
 * Protect the route handler with a $0.01 USDC micropayment.
 *
 * marcPaywallNext wraps the inner handler: when a request arrives without a
 * valid X-Payment header it returns a 402 response directly; otherwise it
 * calls the inner handler and returns its response.
 */
export const GET = marcPaywallNext(
  {
    payTo: PAY_TO,
    price: "$0.01",
    network: "stellar:testnet",
    description: "Next.js paywall example — $0.01 per request",
  },
  async (_request: Request) => {
    return Response.json({
      message: "Payment verified — here is your protected data.",
      timestamp: Date.now(),
    });
  },
);
