/**
 * Smoke test for the node:http paywall example (issue #875).
 */

import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";

const PORT = 13005;
process.env.PORT = String(PORT);

const { server } = await import("./server.mjs");

function get(path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: PORT, path, method: "GET" }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

await new Promise((r) => setTimeout(r, 50));

test("node:http example: /health returns 200", async () => {
  const { status } = await get("/health");
  assert.equal(status, 200);
});

test("node:http example: /api/data without payment returns 402", async () => {
  const { status } = await get("/api/data");
  assert.equal(status, 402, "protected route must require payment");
});

server.close();
