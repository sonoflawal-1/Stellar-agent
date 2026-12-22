/**
 * Smoke test for the Next.js paywall example (issue #875).
 *
 * Tests the route handler directly without spinning up a Next.js server.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { GET } from "./route.js";

test("Next.js example: GET without payment header returns 402", async () => {
  const req = new Request("https://example.com/api/data", { method: "GET" });
  const res = await GET(req);
  assert.equal(res.status, 402, "route without payment must return 402");
});
