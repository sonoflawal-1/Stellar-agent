/**
 * Fastify paywall example — issue #875
 *
 * Demonstrates marcPaywallFastify (Fastify preHandler hook) protecting a route.
 * Run:
 *   PAY_TO=G... node server.mjs
 */

import Fastify from "fastify";
import { marcPaywallFastify } from "marc-stellar-sdk";

const PORT = Number(process.env.PORT ?? 3002);
const PAY_TO = process.env.PAY_TO ?? "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";

const app = Fastify({ logger: false });

/**
 * Register the payment preHandler on the protected route.
 *
 * marcPaywallFastify returns a Fastify preHandler function. When a request
 * arrives without valid payment, the hook replies with 402 and the x402
 * payment requirements. On successful payment, the hook passes control to
 * the route handler.
 */
const paywall = await marcPaywallFastify({
  payTo: PAY_TO,
  price: "$0.01",
  network: "stellar:testnet",
  description: "Fastify paywall example — $0.01 per request",
});

app.get("/api/data", { preHandler: paywall }, async (_request, reply) => {
  return reply.send({
    message: "Payment verified — here is your protected data.",
    timestamp: Date.now(),
  });
});

app.get("/health", async (_request, reply) => reply.send({ ok: true }));

const server = await app.listen({ port: PORT, host: "127.0.0.1" });
console.log(`Fastify paywall example listening on http://localhost:${PORT}`);

export { app };
