/**
 * Hono paywall example — issue #875
 *
 * Demonstrates marcPaywallHono middleware protecting a Hono route running on
 * the Node.js adapter (@hono/node-server).
 * Run:
 *   PAY_TO=G... node server.mjs
 */

import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { marcPaywallHono } from "marc-stellar-sdk";

const PORT = Number(process.env.PORT ?? 3003);
const PAY_TO = process.env.PAY_TO ?? "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";

const app = new Hono();

/**
 * Apply the payment middleware to the protected route.
 *
 * marcPaywallHono returns a Hono middleware function. It inspects the
 * X-Payment header, verifies the signed Stellar transaction with the
 * configured facilitator, and returns a 402 when payment is absent or invalid.
 */
const paywall = marcPaywallHono({
  payTo: PAY_TO,
  price: "$0.01",
  network: "stellar:testnet",
  description: "Hono paywall example — $0.01 per request",
});

app.use("/api/data", paywall);

app.get("/api/data", (c) =>
  c.json({ message: "Payment verified — here is your protected data.", timestamp: Date.now() }),
);

app.get("/health", (c) => c.json({ ok: true }));

const server = serve({ fetch: app.fetch, port: PORT }, () => {
  console.log(`Hono paywall example listening on http://localhost:${PORT}`);
});

export { app, server };
