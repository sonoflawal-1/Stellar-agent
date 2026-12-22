/**
 * Pluggable store interface for consumed transaction-hash deduplication.
 *
 * Issue #874 — reject replayed payment proofs in marcPaywall.
 *
 * The paywall needs to remember which transaction hashes have already been
 * used to pay for a request and reject any attempt to reuse one. The
 * simplest implementation is an in-process TTL map, but production deployments
 * often run multiple server replicas and need a shared store (Redis, Valkey,
 * DynamoDB, etc.).
 *
 * This module defines the `TxHashStore` interface so that the paywall core
 * works against any backend, plus two concrete implementations:
 *
 * - {@link InMemoryTxHashStore} — bounded TTL map, suitable for single-process
 *   or test deployments.
 * - {@link RedisTxHashStore} — thin adapter over an `ioredis`-compatible
 *   client; suitable for multi-replica production deployments.
 *
 * @module txHashStore
 *
 * @example In-process (default)
 * ```typescript
 * import { marcPaywall } from "marc-stellar-sdk";
 * const app = express();
 * app.use("/api/pay", marcPaywall({ payTo: "G...", price: "$0.01" }));
 * // Uses InMemoryTxHashStore by default.
 * ```
 *
 * @example Redis-backed
 * ```typescript
 * import Redis from "ioredis";
 * import { marcPaywall } from "marc-stellar-sdk";
 * import { RedisTxHashStore } from "marc-stellar-sdk/txHashStore";
 *
 * const redis = new Redis(process.env.REDIS_URL);
 * app.use("/api/pay", marcPaywall({
 *   payTo: "G...",
 *   price: "$0.01",
 *   txHashStore: new RedisTxHashStore(redis),
 * }));
 * ```
 */

// ---------------------------------------------------------------------------
// Store interface
// ---------------------------------------------------------------------------

/**
 * Result returned by {@link TxHashStore.tryConsume}.
 *
 * - `consumed` — the hash was not previously seen; it is now recorded.
 *   The caller may proceed with request processing.
 * - `duplicate` — the hash has been seen before (within the TTL window).
 *   The caller must reject the request with 402/409.
 */
export type ConsumeResult = "consumed" | "duplicate";

/**
 * Pluggable back-end for consumed transaction-hash tracking.
 *
 * Implementations MUST provide atomic "set if absent" semantics to prevent
 * race conditions in concurrent environments. For Redis this means `SET NX
 * PX`; for the in-memory store the single-threaded JavaScript event loop
 * provides the required atomicity.
 *
 * All methods are `async` so that network-backed implementations do not need
 * to wrap their I/O.
 */
export interface TxHashStore {
  /**
   * Atomically record a transaction hash as consumed, or report that it was
   * already recorded.
   *
   * @param txHash - Hex-encoded transaction hash extracted from the signed XDR.
   * @param ttlMs - Time-to-live in milliseconds after which the record may be
   *   forgotten. The store MAY evict entries earlier (e.g. LRU eviction under
   *   memory pressure) but MUST NOT report `"duplicate"` for a hash whose TTL
   *   has elapsed.
   * @returns `"consumed"` if the hash was not previously known; `"duplicate"`
   *   otherwise.
   */
  tryConsume(txHash: string, ttlMs: number): Promise<ConsumeResult>;

  /**
   * Remove a previously consumed hash, allowing it to be re-presented.
   *
   * Called when payment verification fails so the payer may retry with the
   * same transaction (e.g. due to a transient facilitator error). Stores that
   * do not support deletion may implement this as a no-op — the worst outcome
   * is that the payer must use a new transaction.
   *
   * @param txHash - Hex-encoded transaction hash to release.
   */
  release(txHash: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// In-memory implementation (default)
// ---------------------------------------------------------------------------

interface InMemoryEntry {
  expiresAt: number;
}

/**
 * In-process, TTL-bounded implementation of {@link TxHashStore}.
 *
 * Uses a `Map` keyed by transaction hash. The JavaScript event loop provides
 * the compare-and-swap atomicity required by the interface contract — no
 * locks are needed. Expired entries are evicted lazily on each `tryConsume`
 * call.
 *
 * **Deployment note:** This store is scoped to a single Node.js process. If
 * you run multiple server replicas (containers, workers, etc.) each process
 * holds an independent copy of the seen-hashes set, so a hash consumed by
 * replica A is not visible to replica B. For multi-replica deployments use
 * {@link RedisTxHashStore} or another shared-state backend.
 *
 * @example
 * ```typescript
 * const store = new InMemoryTxHashStore();
 * const result = await store.tryConsume("abc123", 3_600_000);
 * // "consumed" on first call, "duplicate" on subsequent calls within the TTL
 * ```
 */
export class InMemoryTxHashStore implements TxHashStore {
  private readonly entries = new Map<string, InMemoryEntry>();

  async tryConsume(txHash: string, ttlMs: number): Promise<ConsumeResult> {
    const now = Date.now();
    this.evictExpired(now);

    const existing = this.entries.get(txHash);
    if (existing) {
      return "duplicate";
    }

    this.entries.set(txHash, { expiresAt: now + ttlMs });
    return "consumed";
  }

  async release(txHash: string): Promise<void> {
    this.entries.delete(txHash);
  }

  /**
   * Remove all entries whose TTL has elapsed.
   *
   * Called automatically on every `tryConsume` call. You may also call it
   * periodically from application code to bound memory usage under sustained
   * load.
   *
   * @returns The number of entries removed.
   */
  prune(now: number = Date.now()): number {
    let removed = 0;
    for (const [hash, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(hash);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Current number of tracked entries, including entries that have expired
   * but not yet been evicted.
   */
  get size(): number {
    return this.entries.size;
  }

  /** Remove all entries. Primarily for tests. */
  clear(): void {
    this.entries.clear();
  }

  private evictExpired(now: number): void {
    for (const [hash, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(hash);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Redis-backed implementation
// ---------------------------------------------------------------------------

/**
 * Minimal subset of an `ioredis`-compatible client required by
 * {@link RedisTxHashStore}.
 *
 * Any client that exposes `set` with the EX/PX/NX options and `del` satisfies
 * this interface. Tested against `ioredis` ≥ 4 and `@upstash/redis` ≥ 1.
 */
export interface RedisLike {
  /**
   * SET key value [EX seconds | PX milliseconds] [NX]
   *
   * Returns `"OK"` when the key was set, `null` when NX was provided and the
   * key already existed.
   */
  set(
    key: string,
    value: string,
    expiryMode: "PX",
    time: number,
    setMode: "NX",
  ): Promise<"OK" | null>;

  /**
   * DEL key [key ...]
   */
  del(key: string): Promise<number>;
}

/**
 * Options for {@link RedisTxHashStore}.
 */
export interface RedisTxHashStoreOptions {
  /**
   * Key prefix prepended to every transaction hash key stored in Redis.
   * Useful for namespacing in shared Redis instances.
   * Defaults to `"marc:txhash:"`.
   */
  keyPrefix?: string;
}

/**
 * Redis-backed implementation of {@link TxHashStore}.
 *
 * Uses `SET key value PX <ttl> NX` for atomic "set if absent" semantics —
 * the same approach used by distributed locks. The NX flag ensures that if two
 * replicas race to consume the same hash, exactly one succeeds.
 *
 * **Requirements:**
 * - Redis (or a compatible service like Valkey, Upstash, ElastiCache) with
 *   `SET … PX … NX` support (Redis ≥ 2.6.12).
 * - An `ioredis`-compatible client (e.g. `ioredis`, `@upstash/redis`).
 *
 * @example
 * ```typescript
 * import Redis from "ioredis";
 * import { RedisTxHashStore } from "marc-stellar-sdk/txHashStore";
 *
 * const redis = new Redis(process.env.REDIS_URL);
 * const store = new RedisTxHashStore(redis, { keyPrefix: "myapp:txhash:" });
 *
 * // Plug it into the paywall:
 * app.use("/api/pay", marcPaywall({
 *   payTo: "G...",
 *   price: "$0.01",
 *   txHashStore: store,
 * }));
 * ```
 */
export class RedisTxHashStore implements TxHashStore {
  private readonly redis: RedisLike;
  private readonly keyPrefix: string;

  constructor(redis: RedisLike, opts: RedisTxHashStoreOptions = {}) {
    this.redis = redis;
    this.keyPrefix = opts.keyPrefix ?? "marc:txhash:";
  }

  async tryConsume(txHash: string, ttlMs: number): Promise<ConsumeResult> {
    const key = `${this.keyPrefix}${txHash}`;
    // SET NX returns "OK" when the key was newly written, null when it
    // already existed.
    const result = await this.redis.set(key, "1", "PX", Math.ceil(ttlMs), "NX");
    return result === "OK" ? "consumed" : "duplicate";
  }

  async release(txHash: string): Promise<void> {
    const key = `${this.keyPrefix}${txHash}`;
    await this.redis.del(key);
  }
}
