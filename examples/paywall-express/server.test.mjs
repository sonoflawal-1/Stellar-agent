/**
 * Smoke test for the Express paywall example (issue #875).
 *
 * Verifies that:
 * - The /health route responds 200.
 * - The /api/data route returns 402 when no payment header is attached.
 */

import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";

const PORT = 13001;
process.env.PORT = String(PORT);

// Stub facilitator /supported so the paywall doesn't hit the real network.
const { server } = await import("./server.mjs");

function get(path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "localhost", port: PORT, path, method: "GET" }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

await new Promise((r) => setTimeout(r, 50)); // let server bind

test("Express example: /health returns 200", async () => {
  const { status } = await get("/health");
  assert.equal(status, 200);
});

test("Express example: /api/data without payment returns 402", async () => {
  const { status } = await get("/api/data");
  assert.equal(status, 402, "protected route must require payment");
});

server.close();
