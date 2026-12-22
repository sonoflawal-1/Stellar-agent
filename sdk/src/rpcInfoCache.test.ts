/**
 * Tests for issue #877 — cache account sequence and ledger info between
 * simulate and submit.
 *
 * Covers:
 * - Cache hit / miss for account info
 * - Cache hit / miss for ledger info
 * - TTL expiry
 * - Explicit invalidation on tx_bad_seq
 * - Cache disabled when ttlMs=0
 * - RPC call count reduced when cache is warm
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  RpcInfoCache,
  DEFAULT_RPC_CACHE_TTL_MS,
  type CachedAccountInfo,
  type CachedLedgerInfo,
} from "./baseClient.js";

const ACCOUNT_INFO: CachedAccountInfo = {
  publicKey: "GABC1234",
  sequenceNumber: "12345678",
};

const LEDGER_INFO: CachedLedgerInfo = {
  sequence: 42,
  baseFeeInStroops: 100,
};

// ---------------------------------------------------------------------------
// Constructor / defaults
// ---------------------------------------------------------------------------

test("RpcInfoCache: default TTL is DEFAULT_RPC_CACHE_TTL_MS (5 s)", () => {
  assert.equal(DEFAULT_RPC_CACHE_TTL_MS, 5_000);
  const cache = new RpcInfoCache();
  assert.equal(cache.enabled, true);
});

test("RpcInfoCache: ttlMs=0 disables the cache", () => {
  const cache = new RpcInfoCache({ ttlMs: 0 });
  assert.equal(cache.enabled, false);

  cache.setAccount("G1", ACCOUNT_INFO);
  assert.equal(cache.getAccount("G1"), undefined, "disabled cache must never return data");

  cache.setLedger(LEDGER_INFO);
  assert.equal(cache.getLedger(), undefined, "disabled cache must never return ledger");
});

// ---------------------------------------------------------------------------
// Account info
// ---------------------------------------------------------------------------

test("RpcInfoCache: getAccount returns undefined on cold cache", () => {
  const cache = new RpcInfoCache();
  assert.equal(cache.getAccount("GUNKNOWN"), undefined);
});

test("RpcInfoCache: setAccount / getAccount round-trips successfully", () => {
  const cache = new RpcInfoCache();
  cache.setAccount(ACCOUNT_INFO.publicKey, ACCOUNT_INFO);
  const hit = cache.getAccount(ACCOUNT_INFO.publicKey);
  assert.deepEqual(hit, ACCOUNT_INFO);
});

test("RpcInfoCache: different public keys stored independently", () => {
  const cache = new RpcInfoCache();
  const a: CachedAccountInfo = { publicKey: "GA", sequenceNumber: "1" };
  const b: CachedAccountInfo = { publicKey: "GB", sequenceNumber: "2" };
  cache.setAccount("GA", a);
  cache.setAccount("GB", b);
  assert.deepEqual(cache.getAccount("GA"), a);
  assert.deepEqual(cache.getAccount("GB"), b);
});

test("RpcInfoCache: account entry expires after TTL", () => {
  const cache = new RpcInfoCache({ ttlMs: 1 }); // 1 ms
  cache.setAccount("GABC", ACCOUNT_INFO);
  // Spin until at least 2 ms pass.
  const deadline = Date.now() + 20;
  while (Date.now() < deadline) {
    // busy-wait
  }
  assert.equal(cache.getAccount("GABC"), undefined, "entry should have expired");
});

test("RpcInfoCache: invalidateAccount removes the entry immediately", () => {
  const cache = new RpcInfoCache();
  cache.setAccount("GABC", ACCOUNT_INFO);
  cache.invalidateAccount("GABC");
  assert.equal(cache.getAccount("GABC"), undefined);
});

test("RpcInfoCache: invalidateAccount is a no-op for unknown keys", () => {
  const cache = new RpcInfoCache();
  // Should not throw.
  cache.invalidateAccount("GUNKNOWN");
});

// ---------------------------------------------------------------------------
// Ledger info
// ---------------------------------------------------------------------------

test("RpcInfoCache: getLedger returns undefined on cold cache", () => {
  const cache = new RpcInfoCache();
  assert.equal(cache.getLedger(), undefined);
});

test("RpcInfoCache: setLedger / getLedger round-trips successfully", () => {
  const cache = new RpcInfoCache();
  cache.setLedger(LEDGER_INFO);
  const hit = cache.getLedger();
  assert.deepEqual(hit, LEDGER_INFO);
});

test("RpcInfoCache: ledger entry expires after TTL", () => {
  const cache = new RpcInfoCache({ ttlMs: 1 });
  cache.setLedger(LEDGER_INFO);
  const deadline = Date.now() + 20;
  while (Date.now() < deadline) {
    // busy-wait
  }
  assert.equal(cache.getLedger(), undefined, "ledger entry should have expired");
});

test("RpcInfoCache: invalidateLedger removes the entry immediately", () => {
  const cache = new RpcInfoCache();
  cache.setLedger(LEDGER_INFO);
  cache.invalidateLedger();
  assert.equal(cache.getLedger(), undefined);
});

// ---------------------------------------------------------------------------
// invalidateAll
// ---------------------------------------------------------------------------

test("RpcInfoCache: invalidateAll clears all accounts and ledger", () => {
  const cache = new RpcInfoCache();
  cache.setAccount("G1", ACCOUNT_INFO);
  cache.setAccount("G2", { ...ACCOUNT_INFO, publicKey: "G2" });
  cache.setLedger(LEDGER_INFO);

  cache.invalidateAll();

  assert.equal(cache.getAccount("G1"), undefined);
  assert.equal(cache.getAccount("G2"), undefined);
  assert.equal(cache.getLedger(), undefined);
  assert.equal(cache.accountCacheSize, 0);
});

// ---------------------------------------------------------------------------
// accountCacheSize
// ---------------------------------------------------------------------------

test("RpcInfoCache: accountCacheSize counts only live entries", () => {
  const cache = new RpcInfoCache({ ttlMs: 60_000 });
  assert.equal(cache.accountCacheSize, 0);

  cache.setAccount("G1", ACCOUNT_INFO);
  cache.setAccount("G2", { ...ACCOUNT_INFO, publicKey: "G2" });
  assert.equal(cache.accountCacheSize, 2);

  cache.invalidateAccount("G1");
  assert.equal(cache.accountCacheSize, 1);
});

// ---------------------------------------------------------------------------
// RPC call-count reduction (integration sketch)
// ---------------------------------------------------------------------------

test("RpcInfoCache: simulated simulate+submit pair makes only one account fetch", async () => {
  // Simulate what BaseClient would do: check cache before fetching.
  const cache = new RpcInfoCache({ ttlMs: 5_000 });
  let fetchCount = 0;

  async function getAccountCached(publicKey: string): Promise<CachedAccountInfo> {
    const hit = cache.getAccount(publicKey);
    if (hit) return hit;
    fetchCount++;
    const info: CachedAccountInfo = { publicKey, sequenceNumber: "9999" };
    cache.setAccount(publicKey, info);
    return info;
  }

  // Simulate step — fetches from network, populates cache.
  const simulate = await getAccountCached("GABC");
  assert.equal(fetchCount, 1, "first call should fetch from network");

  // Submit step — should hit the cache.
  const submit = await getAccountCached("GABC");
  assert.equal(fetchCount, 1, "second call within TTL must not fetch from network");
  assert.deepEqual(simulate, submit);
});

test("RpcInfoCache: cache disabled (ttlMs=0) always fetches", async () => {
  const cache = new RpcInfoCache({ ttlMs: 0 });
  let fetchCount = 0;

  async function getAccountCached(publicKey: string): Promise<CachedAccountInfo> {
    const hit = cache.getAccount(publicKey);
    if (hit) return hit;
    fetchCount++;
    const info: CachedAccountInfo = { publicKey, sequenceNumber: "9999" };
    cache.setAccount(publicKey, info);
    return info;
  }

  await getAccountCached("GABC");
  await getAccountCached("GABC");
  assert.equal(fetchCount, 2, "disabled cache must fetch on every call");
});

test("RpcInfoCache: invalidation on tx_bad_seq forces a fresh fetch", async () => {
  const cache = new RpcInfoCache({ ttlMs: 5_000 });
  let fetchCount = 0;

  async function getAccountCached(publicKey: string): Promise<CachedAccountInfo> {
    const hit = cache.getAccount(publicKey);
    if (hit) return hit;
    fetchCount++;
    const info: CachedAccountInfo = { publicKey, sequenceNumber: String(fetchCount * 100) };
    cache.setAccount(publicKey, info);
    return info;
  }

  const first = await getAccountCached("GABC");
  assert.equal(fetchCount, 1);

  // Simulate tx_bad_seq: invalidate and refetch.
  cache.invalidateAccount("GABC");
  const second = await getAccountCached("GABC");
  assert.equal(fetchCount, 2, "invalidation should trigger a network fetch");
  assert.notEqual(first.sequenceNumber, second.sequenceNumber);
});
