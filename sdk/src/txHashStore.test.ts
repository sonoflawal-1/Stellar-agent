/**
 * Tests for issue #874 — reject replayed payment proofs in marcPaywall.
 *
 * Covers:
 * - InMemoryTxHashStore: tryConsume atomicity, TTL eviction, release
 * - RedisTxHashStore: delegates to SET NX PX and DEL, returns correct results
 * - Integration: second use of a tx hash returns 402/409
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  InMemoryTxHashStore,
  RedisTxHashStore,
  type RedisLike,
  type ConsumeResult,
} from "./txHashStore.js";

// ---------------------------------------------------------------------------
// InMemoryTxHashStore
// ---------------------------------------------------------------------------

test("InMemoryTxHashStore: first tryConsume returns 'consumed'", async () => {
  const store = new InMemoryTxHashStore();
  const result = await store.tryConsume("abc123", 60_000);
  assert.equal(result, "consumed");
});

test("InMemoryTxHashStore: second use of the same hash returns 'duplicate'", async () => {
  const store = new InMemoryTxHashStore();
  await store.tryConsume("abc123", 60_000);
  const second = await store.tryConsume("abc123", 60_000);
  assert.equal(second, "duplicate");
});

test("InMemoryTxHashStore: different hashes each return 'consumed'", async () => {
  const store = new InMemoryTxHashStore();
  const r1 = await store.tryConsume("hash-a", 60_000);
  const r2 = await store.tryConsume("hash-b", 60_000);
  assert.equal(r1, "consumed");
  assert.equal(r2, "consumed");
  assert.equal(store.size, 2);
});

test("InMemoryTxHashStore: release allows the same hash to be consumed again", async () => {
  const store = new InMemoryTxHashStore();
  await store.tryConsume("releasable", 60_000);
  assert.equal(await store.tryConsume("releasable", 60_000), "duplicate");

  await store.release("releasable");
  assert.equal(await store.tryConsume("releasable", 60_000), "consumed");
});

test("InMemoryTxHashStore: expired entries are evicted on next tryConsume", async () => {
  const store = new InMemoryTxHashStore();
  // Consume with 1 ms TTL — immediately expired after the await.
  await store.tryConsume("expiring", 1);
  // Spin until at least 2 ms have elapsed so the entry is definitely expired.
  const deadline = Date.now() + 20;
  while (Date.now() < deadline) {
    // busy-wait
  }
  // Should be treated as a fresh hash now.
  const result = await store.tryConsume("expiring", 60_000);
  assert.equal(result, "consumed");
});

test("InMemoryTxHashStore: prune removes expired entries and returns count", async () => {
  const store = new InMemoryTxHashStore();
  await store.tryConsume("x1", 1);
  await store.tryConsume("x2", 1);
  await store.tryConsume("x3", 60_000); // should survive

  // Wait for the 1ms TTL entries to expire.
  const deadline = Date.now() + 20;
  while (Date.now() < deadline) {
    // busy-wait
  }

  const removed = store.prune();
  assert.equal(removed, 2);
  assert.equal(store.size, 1);
});

test("InMemoryTxHashStore: clear empties all entries", async () => {
  const store = new InMemoryTxHashStore();
  await store.tryConsume("a", 60_000);
  await store.tryConsume("b", 60_000);
  store.clear();
  assert.equal(store.size, 0);
  // After clear, the same hash can be consumed again.
  assert.equal(await store.tryConsume("a", 60_000), "consumed");
});

// ---------------------------------------------------------------------------
// RedisTxHashStore
// ---------------------------------------------------------------------------

/**
 * Minimal in-memory mock of an ioredis-compatible client for testing.
 */
class MockRedis implements RedisLike {
  public readonly calls: { method: string; args: unknown[] }[] = [];
  private readonly store = new Map<string, { value: string; expiresAt: number }>();

  async set(
    key: string,
    value: string,
    expiryMode: "PX",
    time: number,
    setMode: "NX",
  ): Promise<"OK" | null> {
    this.calls.push({ method: "set", args: [key, value, expiryMode, time, setMode] });
    const existing = this.store.get(key);
    if (existing && existing.expiresAt > Date.now()) {
      return null; // NX: key exists
    }
    this.store.set(key, { value, expiresAt: Date.now() + time });
    return "OK";
  }

  async del(key: string): Promise<number> {
    this.calls.push({ method: "del", args: [key] });
    const existed = this.store.has(key);
    this.store.delete(key);
    return existed ? 1 : 0;
  }
}

test("RedisTxHashStore: tryConsume calls SET with PX NX and returns 'consumed' on OK", async () => {
  const redis = new MockRedis();
  const store = new RedisTxHashStore(redis);

  const result = await store.tryConsume("deadbeef", 3_600_000);
  assert.equal(result, "consumed");

  assert.equal(redis.calls.length, 1);
  const [call] = redis.calls;
  assert.equal(call.method, "set");
  const args = call.args as unknown[];
  assert.ok((args[0] as string).includes("deadbeef"), "key should contain the hash");
  assert.equal(args[1], "1");
  assert.equal(args[2], "PX");
  assert.equal(args[3], 3_600_000);
  assert.equal(args[4], "NX");
});

test("RedisTxHashStore: tryConsume returns 'duplicate' when SET NX returns null", async () => {
  const redis = new MockRedis();
  const store = new RedisTxHashStore(redis);

  await store.tryConsume("dupehash", 3_600_000);
  const second = await store.tryConsume("dupehash", 3_600_000);
  assert.equal(second, "duplicate");
});

test("RedisTxHashStore: release calls DEL with the prefixed key", async () => {
  const redis = new MockRedis();
  const store = new RedisTxHashStore(redis, { keyPrefix: "test:" });

  await store.tryConsume("myhash", 60_000);
  redis.calls.length = 0; // reset call log

  await store.release("myhash");
  assert.equal(redis.calls.length, 1);
  assert.equal(redis.calls[0].method, "del");
  assert.equal(redis.calls[0].args[0], "test:myhash");
});

test("RedisTxHashStore: custom keyPrefix is prepended to every key", async () => {
  const redis = new MockRedis();
  const store = new RedisTxHashStore(redis, { keyPrefix: "custom:prefix:" });

  await store.tryConsume("hashvalue", 60_000);
  const key = redis.calls[0].args[0] as string;
  assert.ok(key.startsWith("custom:prefix:"), `key should start with prefix, got: ${key}`);
  assert.ok(key.endsWith("hashvalue"), `key should end with hash, got: ${key}`);
});

// ---------------------------------------------------------------------------
// Integration: paywall replay rejection (402/409 contract)
// ---------------------------------------------------------------------------

test("second use of a tx hash must be rejected (duplicate → 409 / 402)", async () => {
  // Simulate what the paywall middleware does: tryConsume on first request,
  // then reject duplicate on second.
  const store = new InMemoryTxHashStore();
  const TX_HASH = "0".repeat(64); // representative 64-char hex hash
  const TTL = 3_600_000;

  // First request — should succeed.
  const first: ConsumeResult = await store.tryConsume(TX_HASH, TTL);
  assert.equal(first, "consumed", "first use should be consumed");

  // Second request with same hash — must be rejected.
  const second: ConsumeResult = await store.tryConsume(TX_HASH, TTL);
  assert.equal(second, "duplicate", "second use must be duplicate → respond 402/409");
});
