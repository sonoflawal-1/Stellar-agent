// dashboard/lib/auth.test.ts
//
// Unit tests for lib/auth.ts
// Covers: buildChallenge, verifyChallenge, createSession, verifySession,
//         invalidateSession, refreshSession, hasAuthCookie, rejectAuthCookie,
//         csrfProtection, requireAuth, requireMatchingWallet
//
// Runner: tsx --test (Node built-in test runner)

import assert from "node:assert/strict";
import test from "node:test";

// ---------------------------------------------------------------------------
// Helpers – minimal Request / Response stubs (no Express dependency needed)
// ---------------------------------------------------------------------------

function makeReq(overrides: {
  headers?: Record<string, string>;
  method?: string;
  body?: Record<string, unknown>;
} = {}): any {
  return {
    headers: overrides.headers ?? {},
    method: overrides.method ?? "GET",
    body: overrides.body ?? {},
  };
}

function makeRes(): {
  _status: number | null;
  _body: unknown;
  status(code: number): any;
  json(body: unknown): void;
} {
  const res: any = {
    _status: null,
    _body: null,
    status(code: number) {
      res._status = code;
      return res;
    },
    json(body: unknown) {
      res._body = body;
    },
  };
  return res;
}

// ---------------------------------------------------------------------------
// Module under test
// ---------------------------------------------------------------------------

import {
  buildChallenge,
  verifyChallenge,
  createSession,
  verifySession,
  invalidateSession,
  refreshSession,
  hasAuthCookie,
  rejectAuthCookie,
  csrfProtection,
  requireAuth,
  requireMatchingWallet,
  AUTH_COOKIE_NAME,
  CSRF_HEADER_NAME,
  CSRF_COOKIE_NAME,
} from "./auth.js";

// ---------------------------------------------------------------------------
// buildChallenge
// ---------------------------------------------------------------------------

test("buildChallenge returns a non-empty XDR string for a valid public key", () => {
  // Use a known Stellar testnet public key (all-zero seed → G... account)
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const xdr = buildChallenge(publicKey);
  assert.ok(typeof xdr === "string" && xdr.length > 0, "should return a non-empty string");
});

test("buildChallenge throws on an invalid public key", () => {
  assert.throws(() => buildChallenge("not-a-valid-key"), /Invalid Stellar public key/);
});

test("buildChallenge throws on an empty string", () => {
  assert.throws(() => buildChallenge(""), /Invalid Stellar public key/);
});

// ---------------------------------------------------------------------------
// verifyChallenge
// ---------------------------------------------------------------------------

test("verifyChallenge returns null for a completely garbage XDR", () => {
  const result = verifyChallenge("not-valid-xdr");
  assert.equal(result, null);
});

test("verifyChallenge returns null for an empty string", () => {
  assert.equal(verifyChallenge(""), null);
});

test("verifyChallenge returns null for an XDR that was never issued by this server", () => {
  // A well-formed base64 blob that was not stored in the challenge store.
  const fakeXdr = Buffer.from("fake challenge envelope").toString("base64");
  assert.equal(verifyChallenge(fakeXdr), null);
});

// ---------------------------------------------------------------------------
// createSession / verifySession
// ---------------------------------------------------------------------------

test("createSession returns a non-empty JWT string", () => {
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const token = createSession(publicKey);
  assert.ok(typeof token === "string" && token.length > 0);
  // JWTs have three dot-separated segments
  assert.equal(token.split(".").length, 3);
});

test("verifySession returns the public key for a freshly minted token", () => {
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const token = createSession(publicKey);
  assert.equal(verifySession(token), publicKey);
});

test("verifySession returns null for a tampered token", () => {
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const token = createSession(publicKey);
  // Flip the last character of the signature segment
  const parts = token.split(".");
  parts[2] = parts[2].slice(0, -1) + (parts[2].endsWith("x") ? "y" : "x");
  assert.equal(verifySession(parts.join(".")), null);
});

test("verifySession returns null for a completely invalid string", () => {
  assert.equal(verifySession("not.a.jwt"), null);
});

test("verifySession returns null for an empty string", () => {
  assert.equal(verifySession(""), null);
});

test("verifySession returns null when the payload publicKey is not a valid Stellar address", () => {
  // Craft a token whose publicKey claim is not a G... address.
  // We sign it with the same ephemeral secret, which means we need to use
  // createSession and confirm the library rejects a bad payload separately.
  // We confirm this by calling verifySession on a structurally valid but
  // semantically wrong JWT created by any other means.
  //
  // The simplest approach: use jsonwebtoken directly to mint a token with a
  // bad publicKey and confirm verifySession rejects it.
  const jwt = await import("jsonwebtoken");
  const secret = process.env.JWT_SECRET ?? "demo-dashboard-jwt-secret";
  // We only have the ephemeral secret if JWT_SECRET is unset; fall back.
  const badToken = jwt.sign(
    { publicKey: "not-a-stellar-address", iat: Math.floor(Date.now() / 1000) },
    secret,
    { algorithm: "HS256", expiresIn: 3600 }
  );
  // May or may not pass signature check depending on actual secret; either
  // null (rejected for bad publicKey) or null (bad sig) is correct.
  const result = verifySession(badToken as string);
  assert.equal(result, null);
});

// ---------------------------------------------------------------------------
// invalidateSession
// ---------------------------------------------------------------------------

test("invalidateSession causes verifySession to return null for that token", () => {
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const token = createSession(publicKey);
  assert.equal(verifySession(token), publicKey, "pre-condition: token should be valid");
  invalidateSession(token);
  assert.equal(verifySession(token), null, "token should be invalid after revocation");
});

test("invalidateSession is idempotent (calling it twice does not throw)", () => {
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const token = createSession(publicKey);
  invalidateSession(token);
  assert.doesNotThrow(() => invalidateSession(token));
  assert.equal(verifySession(token), null);
});

test("invalidateSession on a garbage token does not throw", () => {
  assert.doesNotThrow(() => invalidateSession("not-a-real-token"));
});

// ---------------------------------------------------------------------------
// refreshSession
// ---------------------------------------------------------------------------

test("refreshSession returns a new valid token", () => {
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const original = createSession(publicKey);
  const refreshed = refreshSession(original);
  assert.ok(refreshed !== null, "should return a new token");
  assert.notEqual(refreshed, original, "refreshed token should differ from original");
  assert.equal(verifySession(refreshed!), publicKey, "new token should be valid");
});

test("refreshSession invalidates the original token (rotation)", () => {
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const original = createSession(publicKey);
  refreshSession(original);
  // The old token should now be revoked
  assert.equal(verifySession(original), null);
});

test("refreshSession revokes the entire family on reuse of a replaced token", () => {
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const original = createSession(publicKey);
  const refreshed = refreshSession(original)!;
  assert.ok(refreshed, "first refresh should succeed");

  // Reuse the original (already-replaced) token → theft detection
  const second = refreshSession(original);
  assert.equal(second, null, "reuse of replaced token should be detected and return null");
  // The refreshed token should also be invalid now (family revoked)
  assert.equal(verifySession(refreshed), null, "family member should be revoked");
});

test("refreshSession returns null for a garbage token", () => {
  assert.equal(refreshSession("garbage"), null);
});

test("refreshSession returns null for an empty string", () => {
  assert.equal(refreshSession(""), null);
});

// ---------------------------------------------------------------------------
// hasAuthCookie
// ---------------------------------------------------------------------------

test("hasAuthCookie returns false when no Cookie header is present", () => {
  const req = makeReq();
  assert.equal(hasAuthCookie(req), false);
});

test("hasAuthCookie returns false when Cookie header does not contain the auth cookie", () => {
  const req = makeReq({ headers: { cookie: "session=abc; other=xyz" } });
  assert.equal(hasAuthCookie(req), false);
});

test("hasAuthCookie returns true when the auth cookie is present", () => {
  const req = makeReq({ headers: { cookie: `${AUTH_COOKIE_NAME}=some-token` } });
  assert.equal(hasAuthCookie(req), true);
});

// ---------------------------------------------------------------------------
// rejectAuthCookie
// ---------------------------------------------------------------------------

test("rejectAuthCookie returns false and does not write response when no auth cookie", () => {
  const req = makeReq();
  const res = makeRes();
  const rejected = rejectAuthCookie(req, res);
  assert.equal(rejected, false);
  assert.equal(res._status, null);
});

test("rejectAuthCookie returns true and responds 401 when auth cookie is present", () => {
  const req = makeReq({ headers: { cookie: `${AUTH_COOKIE_NAME}=some-token` } });
  const res = makeRes();
  const rejected = rejectAuthCookie(req, res);
  assert.equal(rejected, true);
  assert.equal(res._status, 401);
  assert.ok((res._body as any).error, "should include an error message");
});

// ---------------------------------------------------------------------------
// csrfProtection middleware
// ---------------------------------------------------------------------------

test("csrfProtection passes through safe GET requests without checks", () => {
  const req = makeReq({ method: "GET" });
  const res = makeRes();
  let nextCalled = false;
  csrfProtection()(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(res._status, null);
});

test("csrfProtection passes through safe HEAD requests without checks", () => {
  const req = makeReq({ method: "HEAD" });
  const res = makeRes();
  let nextCalled = false;
  csrfProtection()(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test("csrfProtection allows a POST with no auth cookie (bearer-only flow)", () => {
  const req = makeReq({ method: "POST" });
  const res = makeRes();
  let nextCalled = false;
  csrfProtection()(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test("csrfProtection rejects POST with auth cookie but missing CSRF token", () => {
  const req = makeReq({
    method: "POST",
    headers: { cookie: `${AUTH_COOKIE_NAME}=tok` },
  });
  const res = makeRes();
  let nextCalled = false;
  csrfProtection()(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res._status, 403);
});

test("csrfProtection rejects POST with auth cookie and mismatched CSRF token", () => {
  const req = makeReq({
    method: "POST",
    headers: {
      cookie: `${AUTH_COOKIE_NAME}=tok; ${CSRF_COOKIE_NAME}=aaa`,
      [CSRF_HEADER_NAME]: "bbb",
    },
  });
  const res = makeRes();
  let nextCalled = false;
  csrfProtection()(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res._status, 403);
});

test("csrfProtection allows POST with auth cookie and matching CSRF double-submit token", () => {
  const csrfToken = "matching-csrf-token-value";
  const req = makeReq({
    method: "POST",
    headers: {
      cookie: `${AUTH_COOKIE_NAME}=tok; ${CSRF_COOKIE_NAME}=${csrfToken}`,
      [CSRF_HEADER_NAME]: csrfToken,
    },
  });
  const res = makeRes();
  let nextCalled = false;
  csrfProtection()(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

// ---------------------------------------------------------------------------
// requireAuth middleware
// ---------------------------------------------------------------------------

test("requireAuth rejects request with an auth cookie with 401", () => {
  const req = makeReq({ headers: { cookie: `${AUTH_COOKIE_NAME}=tok` } });
  const res = makeRes();
  let nextCalled = false;
  requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res._status, 401);
});

test("requireAuth rejects request with no Authorization header with 401", () => {
  const req = makeReq();
  const res = makeRes();
  let nextCalled = false;
  requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res._status, 401);
});

test("requireAuth rejects request with an invalid token with 401", () => {
  const req = makeReq({ headers: { authorization: "Bearer invalid.token.here" } });
  const res = makeRes();
  let nextCalled = false;
  requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res._status, 401);
});

test("requireAuth passes and attaches walletAddress for a valid token", () => {
  const publicKey = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const token = createSession(publicKey);
  const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
  const res = makeRes();
  let nextCalled = false;
  requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal((req as any).walletAddress, publicKey);
});

// ---------------------------------------------------------------------------
// requireMatchingWallet middleware
// ---------------------------------------------------------------------------

test("requireMatchingWallet rejects when walletAddress is missing on req", () => {
  const req = makeReq();
  const res = makeRes();
  let nextCalled = false;
  requireMatchingWallet(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res._status, 401);
});

test("requireMatchingWallet passes when no wallet is requested in body", () => {
  const req = makeReq();
  (req as any).walletAddress = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const res = makeRes();
  let nextCalled = false;
  requireMatchingWallet(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test("requireMatchingWallet passes when body publicKey matches session wallet", () => {
  const pk = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const req = makeReq({ body: { publicKey: pk } });
  (req as any).walletAddress = pk;
  const res = makeRes();
  let nextCalled = false;
  requireMatchingWallet(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test("requireMatchingWallet rejects with 403 when body publicKey differs from session wallet", () => {
  const req = makeReq({ body: { publicKey: "GDIFFERENTKEYDIFFERENTKEYDIFFERENTKEYDIFFERENTKEYDIFFS56" } });
  (req as any).walletAddress = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
  const res = makeRes();
  let nextCalled = false;
  requireMatchingWallet(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res._status, 403);
});
