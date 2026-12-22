/**
 * Smoke test for the Hono paywall example (issue #875).
 */

import assert from "node:assert/strict";
import test from "node:test";

const PORT = 13003;
process.env.PORT = String(PORT);

const { app } = await import("./server.mjs");

await new Promise((r) => setTimeout(r, 50));

test("Hono example: /health returns 200", async () => {
  const res = await app.request("/health");
  assert.equal(res.status, 200);
});

test("Hono example: /api/data without payment returns 402", async () => {
  const res = await app.request("/api/data");
  assert.equal(res.status, 402, "protected route must require payment");
});
