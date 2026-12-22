/**
 * Node.js native http paywall example — issue #875
 *
 * Demonstrates marcPaywallNodeHttp protecting routes without any framework.
 * Useful as a minimal Koa / Hapi / Restify integration baseline.
 * Run:
 *   PAY_TO=G... node server.mjs
 */

import http from "node:http";
import { marcPaywallNodeHttp } from "marc-stellar-sdk";

const PORT = Number(process.env.PORT ?? 3005);
const PAY_TO = process.env.PAY_TO ?? "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";

/**
 * Create a marcPaywallNodeHttp handler once and reuse it across requests.
 *
 * handler.check(req, res) returns `true` when the request carries valid payment
 * and `false` after sending a 402 response — the caller must not write any
 * further response in the `false` case.
 */
const paywall = marcPaywallNodeHttp({
  payTo: PAY_TO,
  price: "$0.01",
  network: "stellar:testnet",
  description: "node:http paywall example — $0.01 per request",
});

const server = http.createServer(async (req, res) => {
  const url = req.url ?? "/";

  if (url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (url.startsWith("/api/data")) {
    const authorized = await paywall.check(req, res);
    if (!authorized) return; // 402 already sent by paywall

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        message: "Payment verified — here is your protected data.",
        timestamp: Date.now(),
      }),
    );
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`node:http paywall example listening on http://localhost:${PORT}`);
});

export { server };
