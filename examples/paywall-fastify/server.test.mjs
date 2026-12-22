/**
 * Smoke test for the Fastify paywall example (issue #875).
 */

import assert from "node:assert/strict";
import test from "node:test";

const PORT = 13002;
process.env.PORT = String(PORT);

const { app } = await import("./server.mjs");

await new Promise((r) => setTimeout(r, 50));

test("Fastify example: /health returns 200", async () => {
  const res = await app.inject({ method: "GET", url: "/health" });
  assert.equal(res.statusCode, 200);
});

test("Fastify example: /api/data without payment returns 402", async () => {
  const res = await app.inject({ method: "GET", url: "/api/data" });
  assert.equal(res.statusCode, 402, "protected route must require payment");
});

await app.close();
