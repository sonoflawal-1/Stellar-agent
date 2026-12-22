/**
 * Express paywall example — issue #875
 *
 * Demonstrates marcPaywall (Express adapter) with a single protected route.
 * Run:
 *   PAY_TO=G... node server.mjs
 */

import express from "express";
import { marcPaywall } from "marc-stellar-sdk";

const PORT = Number(process.env.PORT ?? 3001);
const PAY_TO = process.env.PAY_TO ?? "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";

const app = express();
app.use(express.json());

/**
 * Protect the /api/data route with a $0.01 USDC micropayment.
 *
 * The first request without payment receives a 402 Payment Required response
 * containing the payment requirements. The client (marcFetch or any x402
 * compatible wallet) builds a Stellar payment, re-sends the request with the
 * X-Payment header, and the middleware verifies the payment before forwarding
 * to the handler.
 */
app.use(
  "/api/data",
  marcPaywall({
    payTo: PAY_TO,
    price: "$0.01",
    network: "stellar:testnet",
    description: "Express paywall example — $0.01 per request",
    // Plug in a Redis-backed TxHashStore in production:
    // txHashStore: new RedisTxHashStore(redis),
  }),
);

app.get("/api/data", (_req, res) => {
  res.json({ message: "Payment verified — here is your protected data.", timestamp: Date.now() });
});

app.get("/health", (_req, res) => res.json({ ok: true }));

const server = app.listen(PORT, () => {
  console.log(`Express paywall example listening on http://localhost:${PORT}`);
  console.log(`  Protected route: GET http://localhost:${PORT}/api/data`);
});

// Allow tests to close the server cleanly.
export { server };
