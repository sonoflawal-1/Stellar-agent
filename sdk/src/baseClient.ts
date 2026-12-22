import { Keypair, rpc, TransactionBuilder, BASE_FEE, xdr, Account, Memo } from "@stellar/stellar-sdk";
import type { MarcConfig } from "./types.js";
import type { Signer } from "./signer.js";
import { toSigner } from "./signer.js";
import { maskSecret } from "./format.js";
import {
  ContractError,
  MarcApiError,
  PermanentRpcError,
  SimulationError,
  TransactionTimeoutError,
  TransientRpcError,
  classifyRpcError,
  extractContractErrorCode,
  resolveContractErrorExplanation,
  resolveRetryPolicy,
  type RetryPolicy,
} from "./errors.js";
import { withSpan } from "./tracing.js";

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// #949 — Retry with jittered backoff helpers
// #949 / #1113 — Retry with jittered backoff helpers
// ---------------------------------------------------------------------------

/** Default number of retry attempts when `cfg.maxRetries` is not set. */
const DEFAULT_MAX_RETRIES = 3;

/**
 * Returns true when an error should be retried. Delegates to the typed
 * classifier in `errors.ts` (#1113) so that transient/permanent classification
 * is shared across the SDK.
 */
function isRetryableError(err: unknown): boolean {
  return classifyRpcError(err).retryable;
}

/**
 * Compute a jittered exponential backoff delay for the given attempt (0-based).
 * Uses "full jitter": a random value in `[0, base * 2^attempt]`, capped.
 */
function backoffDelay(attempt: number, policy?: RetryPolicy): number {
  const resolved = resolveRetryPolicy(policy);
  const ceiling = Math.min(
    resolved.baseDelayMs * Math.pow(2, attempt),
    resolved.maxDelayMs,
  );
  return Math.floor(Math.random() * ceiling);
}

/**
 * Wrap an error as a {@link ContractError} when it carries a decodable Soroban
 * contract error code; otherwise return the original error untouched.
 */
function wrapContractError(
  err: unknown,
  contractAddr: string,
  identityContract: string,
): unknown {
  if (err instanceof ContractError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  const code = extractContractErrorCode(msg);
  if (code !== null) {
    return new ContractError(
      code,
      contractAddr,
      resolveContractErrorExplanation(code, contractAddr, identityContract),
    );
  }
  return err;
}

// ---------------------------------------------------------------------------
// #781 — RPC Failover Pool
// ---------------------------------------------------------------------------

/** Health state of a single RPC endpoint tracked by the pool. */
export interface RpcEndpointHealth {
  url: string;
  healthy: boolean;
  consecutiveFailures: number;
  latencyMs: number;
  lastChecked: number;
}

/**
 * Manages a pool of Soroban RPC endpoints with automatic health checking,
 * transparent failover, and exponential-backoff recovery probing.
 *
 * ### Behaviour
 * - Calls are initially sent to the *lowest-latency* healthy endpoint.
 * - On a network error or 5xx, the endpoint's `consecutiveFailures` counter
 *   increments. Once it reaches `maxConsecutiveFailures` (default 3) the
 *   endpoint is marked **unhealthy** and removed from the active rotation.
 * - A background probe interval (default 30 s) re-tests unhealthy endpoints
 *   via `getLatestLedger()`. On success the endpoint is restored.
 * - If *all* endpoints become unhealthy the pool throws an informative error
 *   rather than silently hanging.
 *
 * @example
 * ```typescript
 * const pool = new RpcFailoverPool(
 *   ["https://soroban-testnet.stellar.org", "https://rpc.ankr.com/stellar_testnet"],
 *   { maxConsecutiveFailures: 2, probeIntervalMs: 15_000 },
 * );
 * const server = pool.pick();   // fastest healthy endpoint
 * ```
 */
export class RpcFailoverPool {
  private endpoints: RpcEndpointHealth[];
  private servers: Map<string, rpc.Server>;
  private probeTimer?: ReturnType<typeof setInterval>;
  private readonly maxConsecutiveFailures: number;
  private readonly probeIntervalMs: number;
  private readonly maxRetries: number;
  private readonly retryPolicy: RetryPolicy;

  constructor(
    urls: string[],
    opts: {
      maxConsecutiveFailures?: number;
      probeIntervalMs?: number;
      maxRetries?: number;
      retryPolicy?: RetryPolicy;
    } = {},
  ) {
    if (urls.length === 0) throw new Error("RpcFailoverPool requires at least one URL");
    this.maxConsecutiveFailures = opts.maxConsecutiveFailures ?? 3;
    this.probeIntervalMs = opts.probeIntervalMs ?? 30_000;
    this.retryPolicy = resolveRetryPolicy(opts.retryPolicy);
    this.maxRetries = opts.maxRetries ?? this.retryPolicy.maxRetries ?? DEFAULT_MAX_RETRIES;

    this.endpoints = urls.map((url) => ({
      url,
      healthy: true,
      consecutiveFailures: 0,
      latencyMs: 0,
      lastChecked: 0,
    }));

    this.servers = new Map(
      urls.map((url) => [
        url,
        new rpc.Server(url, { allowHttp: url.startsWith("http://"), timeout: 15_000 }),
      ]),
    );

    // Start background probe loop
    this.probeTimer = setInterval(() => void this.probeUnhealthy(), this.probeIntervalMs);
    // Allow process to exit even if the interval is still active
    if (typeof this.probeTimer.unref === "function") this.probeTimer.unref();
  }

  /**
   * Return the healthiest `rpc.Server` instance — preferring the lowest
   * latency among healthy endpoints. Falls back to *any* endpoint if none
   * are currently marked healthy (rare transient case), throwing only when
   * the pool is empty.
   */
  pick(): rpc.Server {
    const healthy = this.endpoints.filter((e) => e.healthy);
    const candidates = healthy.length > 0 ? healthy : this.endpoints;
    if (candidates.length === 0) throw new Error("RpcFailoverPool: no endpoints available");

    // Prefer the endpoint with the lowest recorded latency (or 0 = untested = prefer first)
    const best = candidates.reduce((a, b) => {
      if (a.latencyMs === 0) return a;
      if (b.latencyMs === 0) return b;
      return a.latencyMs <= b.latencyMs ? a : b;
    });

    return this.servers.get(best.url)!;
  }

  /**
   * Execute `fn` against the best healthy endpoint. On a retryable failure
   * (HTTP 429, 5xx, or a transient network error) the endpoint is marked as
   * degraded, a jittered exponential backoff is applied, and the call is
   * retried against the *next* endpoint in the rotation.
   *
   * The total number of attempts is bounded by `maxRetries` (configurable via
   * `cfg.maxRetries`). Non-retryable errors are thrown immediately.
   */
  async call<T>(fn: (server: rpc.Server) => Promise<T>): Promise<T> {
    const healthy = this.endpoints.filter((e) => e.healthy);
    const order = healthy.length > 0 ? healthy : [...this.endpoints];

    const maxAttempts = Math.max(1, this.maxRetries);
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      // Rotate through endpoints; wrap around when attempts exceed pool size.
      const ep = order[attempt % order.length]!;
      const server = this.servers.get(ep.url)!;
      const t0 = Date.now();
      try {
        const result = await fn(server);
        ep.latencyMs = Date.now() - t0;
        ep.consecutiveFailures = 0;
        ep.healthy = true;
        ep.lastChecked = Date.now();
        return result;
      } catch (err) {
        lastErr = err;
        ep.consecutiveFailures += 1;
        ep.lastChecked = Date.now();
        if (ep.consecutiveFailures >= this.maxConsecutiveFailures) {
          ep.healthy = false;
        }
        // Only retry transient failures; surface permanent errors immediately.
        const classified = classifyRpcError(err);
        if (!classified.retryable) {
          throw classified.permanent
            ? new PermanentRpcError(classified.message, { cause: err, status: classified.status })
            : err;
        }
        if (attempt === maxAttempts - 1) {
          throw new TransientRpcError(classified.message, {
            cause: err,
            status: classified.status,
            attempts: attempt + 1,
          });
        }
        // Jittered exponential backoff before rotating to the next endpoint.
        await new Promise((r) => setTimeout(r, backoffDelay(attempt, this.retryPolicy)));
      }
    }

    const classified = classifyRpcError(lastErr);
    throw new TransientRpcError(classified.message, {
      cause: lastErr,
      status: classified.status,
      attempts: maxAttempts,
    });
  }

  /** Re-test any unhealthy endpoints and restore them if they respond. */
  private async probeUnhealthy(): Promise<void> {
    const unhealthy = this.endpoints.filter((e) => !e.healthy);
    await Promise.allSettled(
      unhealthy.map(async (ep) => {
        const server = this.servers.get(ep.url)!;
        const t0 = Date.now();
        try {
          await server.getLatestLedger();
          ep.latencyMs = Date.now() - t0;
          ep.consecutiveFailures = 0;
          ep.healthy = true;
          ep.lastChecked = Date.now();
        } catch {
          ep.lastChecked = Date.now();
        }
      }),
    );
  }

  /** Snapshot of all endpoint health states (useful for observability). */
  healthSnapshot(): readonly RpcEndpointHealth[] {
    return this.endpoints.map((e) => ({ ...e }));
  }

  /** Stop the background probe timer. */
  destroy(): void {
    if (this.probeTimer) clearInterval(this.probeTimer);
  }
}

// ---------------------------------------------------------------------------
// #789 — Client-side sequence number tracking
// ---------------------------------------------------------------------------

/**
 * A minimal promise-chain mutex. JavaScript is single-threaded, so a
 * promise-chain is sufficient to serialize asynchronous critical sections
 * without interleaving.
 */
class Mutex {
  private tail: Promise<void> = Promise.resolve();

  /** Run `fn` exclusively; the returned promise resolves with `fn`'s result. */
  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

/**
 * Tracks in-flight transaction sequence numbers per account so that an agent
 * can dispatch many transactions in rapid succession without hitting
 * `txBAD_SEQ` (Horizon/Soroban RPC reject a transaction whose sequence number
 * has already been consumed by a still-pending transaction).
 *
 * ### Behaviour
 * - The first allocation for an account fetches the current sequence number
 *   from the RPC server via `getAccount()`.
 * - Subsequent allocations increment the locally cached number, so a burst of
 *   N calls produces N distinct, strictly increasing sequence numbers.
 * - Allocations are serialized through a {@link Mutex}, guaranteeing that
 *   concurrent async task loops never receive the same sequence number.
 * - {@link resync} discards the cached value and re-fetches from the network,
 *   which is required after a `txBAD_SEQ` failure or when an external wallet
 *   has submitted a transaction out-of-band.
 *
 * @example
 * ```typescript
 * const mgr = new AccountSequenceManager((pk) => server.getAccount(pk));
 * const seq1 = await mgr.next("G..."); // fetched from network
 * const seq2 = await mgr.next("G..."); // seq1 + 1, no network round-trip
 * await mgr.resync("G...");            // forget cache, re-fetch next time
 * ```
 */
export class AccountSequenceManager {
  /** Cached next sequence number (as a string) keyed by account public key. */
  private sequences = new Map<string, string>();
  /** Per-account mutexes serializing allocation for that account. */
  private locks = new Map<string, Mutex>();
  /** Global mutex guarding creation of per-account mutexes. */
  private registryLock = new Mutex();

  /**
   * @param fetchSequence - Loads the current sequence number for an account
   *                        from the network (typically `server.getAccount()`).
   */
  constructor(
    private readonly fetchSequence: (publicKey: string) => Promise<{ sequenceNumber(): string }>,
  ) {}

  /** Return (creating if necessary) the mutex for a given account. */
  private async lockFor(publicKey: string): Promise<Mutex> {
    return this.registryLock.runExclusive(() => {
      let lock = this.locks.get(publicKey);
      if (!lock) {
        lock = new Mutex();
        this.locks.set(publicKey, lock);
      }
      return lock;
    });
  }

  /**
   * Allocate the next sequence number for `publicKey`.
   *
   * The first call fetches from the network; every subsequent call increments
   * the cached value locally. Allocation is atomic per account.
   */
  async next(publicKey: string): Promise<string> {
    const lock = await this.lockFor(publicKey);
    return lock.runExclusive(async () => {
      const cached = this.sequences.get(publicKey);
      if (cached === undefined) {
        const account = await this.fetchSequence(publicKey);
        const seq = account.sequenceNumber();
        // The account's sequence number is the last *used* value; the next
        // transaction must use seq + 1.
        const next = (BigInt(seq) + 1n).toString();
        this.sequences.set(publicKey, next);
        return next;
      }
      const next = (BigInt(cached) + 1n).toString();
      this.sequences.set(publicKey, next);
      return next;
    });
  }

  /**
   * Discard the cached sequence number for `publicKey` so the next allocation
   * re-fetches from the network. Call this after a `txBAD_SEQ` failure or when
   * an external wallet may have submitted a transaction out-of-band.
   */
  async resync(publicKey: string): Promise<void> {
    const lock = await this.lockFor(publicKey);
    await lock.runExclusive(() => {
      this.sequences.delete(publicKey);
    });
  }

  /** Forget all cached sequence numbers (e.g. on a full client reset). */
  reset(): void {
    this.sequences.clear();
  }
}

/** Returns true when an error message indicates a bad sequence number. */
function isBadSequenceError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /txBAD_SEQ|bad[_ ]?seq|bad sequence/i.test(msg);
}

// ---------------------------------------------------------------------------
// #877 — Short-lived RPC info cache (account sequence + ledger)
// ---------------------------------------------------------------------------

/**
 * Default TTL for cached account and ledger data (5 seconds).
 *
 * Short enough that a rapidly retried transaction after a failure sees fresh
 * data; long enough to collapse the duplicate RPC calls made by back-to-back
 * `simulate` → `submit` pairs.
 */
export const DEFAULT_RPC_CACHE_TTL_MS = 5_000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Cached account information returned by `getAccount`.
 */
export interface CachedAccountInfo {
  /** The account's public key (Stellar address). */
  publicKey: string;
  /** The latest sequence number fetched from the RPC node. */
  sequenceNumber: string;
}

/**
 * Cached ledger information returned by `getLatestLedger`.
 */
export interface CachedLedgerInfo {
  /** Ledger sequence number. */
  sequence: number;
  /** Base fee (in stroops) for the ledger. */
  baseFeeInStroops?: number;
}

/**
 * Short-lived in-process cache for account sequence numbers and latest-ledger
 * info fetched via Soroban RPC (issue #877).
 *
 * ### Motivation
 * Each `invoke` call fetches the account object (for the sequence number) and
 * the latest ledger (for time-bounds and fee estimation) independently for
 * simulate and submit. That multiplies RPC calls for sequential operations.
 * This cache collapses the duplicates without risk of stale data: the TTL is
 * short (default 5 s) and the cache is explicitly invalidated on `tx_bad_seq`.
 *
 * ### Usage
 * ```typescript
 * const cache = new RpcInfoCache();                 // default 5-s TTL
 * const cache = new RpcInfoCache({ ttlMs: 0 });     // disabled (always fetches)
 * const cache = new RpcInfoCache({ ttlMs: 10_000 }); // custom TTL
 * ```
 *
 * ### Disabling
 * Pass `ttlMs: 0` to disable the cache entirely. Every call will then fall
 * through to the network, reproducing the pre-#877 behaviour.
 */
export class RpcInfoCache {
  private readonly ttlMs: number;
  private readonly accountCache = new Map<string, CacheEntry<CachedAccountInfo>>();
  private ledgerCache: CacheEntry<CachedLedgerInfo> | undefined;

  constructor(opts: { ttlMs?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_RPC_CACHE_TTL_MS;
  }

  /**
   * Whether the cache is enabled (ttlMs > 0).
   */
  get enabled(): boolean {
    return this.ttlMs > 0;
  }

  /**
   * Return the cached account info for `publicKey`, if live.
   */
  getAccount(publicKey: string): CachedAccountInfo | undefined {
    if (!this.enabled) return undefined;
    const entry = this.accountCache.get(publicKey);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.accountCache.delete(publicKey);
      return undefined;
    }
    return entry.value;
  }

  /**
   * Store account info for `publicKey` with the configured TTL.
   */
  setAccount(publicKey: string, info: CachedAccountInfo): void {
    if (!this.enabled) return;
    this.accountCache.set(publicKey, {
      value: info,
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  /**
   * Explicitly invalidate the cached account info for `publicKey`.
   *
   * Call this after a `tx_bad_seq` failure so the next submission fetches a
   * fresh sequence number from the network.
   */
  invalidateAccount(publicKey: string): void {
    this.accountCache.delete(publicKey);
  }

  /**
   * Return the cached latest-ledger info, if live.
   */
  getLedger(): CachedLedgerInfo | undefined {
    if (!this.enabled) return undefined;
    if (!this.ledgerCache || this.ledgerCache.expiresAt <= Date.now()) {
      this.ledgerCache = undefined;
      return undefined;
    }
    return this.ledgerCache.value;
  }

  /**
   * Store latest-ledger info with the configured TTL.
   */
  setLedger(info: CachedLedgerInfo): void {
    if (!this.enabled) return;
    this.ledgerCache = { value: info, expiresAt: Date.now() + this.ttlMs };
  }

  /**
   * Invalidate cached ledger info (e.g. after a failed simulation).
   */
  invalidateLedger(): void {
    this.ledgerCache = undefined;
  }

  /**
   * Invalidate all cached data. Useful after a full client reset.
   */
  invalidateAll(): void {
    this.accountCache.clear();
    this.ledgerCache = undefined;
  }

  /**
   * Current number of live (non-expired) account entries.
   * Primarily for tests and observability.
   */
  get accountCacheSize(): number {
    const now = Date.now();
    let count = 0;
    for (const entry of this.accountCache.values()) {
      if (entry.expiresAt > now) count++;
    }
    return count;
  }
}

/** Record of an idempotent logical operation (#1112). */
interface IdempotentOperation {
  publicKey: string;
  promise: Promise<unknown>;
  completed: boolean;
  result: unknown;
}

// ---------------------------------------------------------------------------

/**
 * Abstract base class for Soroban contract clients.
 *
 * Provides shared transaction submission and simulation logic used by
 * {@link IdentityClient} and {@link CommerceClient}. Handles ScVal
 * encoding/decoding, transaction building, RPC submission, polling for
 * finality, and retry logic with exponential backoff.
 *
 * When `cfg.rpcUrls` is provided the client instantiates an
 * {@link RpcFailoverPool} for transparent multi-endpoint failover (#781).
 * `cfg.rpcUrl` is used as a single-endpoint fallback for backward compatibility.
 *
 * Subclasses must call `super(cfg)` in their constructors and then
 * instantiate their specific `Contract` instances.
 *
 * @example
 * ```typescript
 * // You don't instantiate BaseClient directly — use IdentityClient or CommerceClient:
 * import { IdentityClient, CommerceClient, TESTNET } from "marc-stellar-sdk";
 * const identity = new IdentityClient(TESTNET);
 * const commerce = new CommerceClient(TESTNET);
 * ```
 */
export abstract class BaseClient {
  /** Soroban JSON-RPC server used for simulation and transaction submission. */
  protected server: rpc.Server;
  /** Multi-endpoint failover pool (populated when cfg.rpcUrls is provided). */
  protected rpcPool?: RpcFailoverPool;
  /** Client-side sequence number tracker preventing txBAD_SEQ on rapid calls (#789). */
  protected sequenceManager: AccountSequenceManager;
  /**
   * Short-lived cache for account sequence numbers and ledger info (#877).
   * Reduces duplicate RPC round-trips between simulate and submit.
   * Disabled when `cfg.rpcCacheTtlMs` is 0.
   */
  protected rpcInfoCache: RpcInfoCache;
  /** In-memory registry of idempotent logical operations (#1112). */
  private idempotentOps = new Map<string, IdempotentOperation>();

  /**
   * @param cfg - SDK configuration including the RPC URL(s), network passphrase,
   *              and deployed contract addresses. When `rpcUrls` is provided a
   *              failover pool is used; otherwise the single `rpcUrl` is used.
   */
  constructor(protected cfg: MarcConfig) {
    const urls = cfg.rpcUrls && cfg.rpcUrls.length > 0
      ? cfg.rpcUrls
      : [cfg.rpcUrl];

    // #1111 — validate and store custom RPC headers up front so misconfiguration
    // fails fast rather than on the first network call.
    this.customHeaders = normalizeCustomHeaders({
      headers: cfg.headers,
      allowSensitiveHeaderOverride: cfg.allowSensitiveHeaderOverride,
    });

    this.rpcPool = new RpcFailoverPool(urls, {
      maxConsecutiveFailures: 3,
      probeIntervalMs: 30_000,
      maxRetries: cfg.maxRetries ?? DEFAULT_MAX_RETRIES,
      retryPolicy: cfg.retryPolicy,
    });

    // `this.server` points to the first URL for legacy internal methods that
    // don't yet use pool.call(). pool.call() overrides this dynamically.
    this.server = new rpc.Server(urls[0]!, {
      allowHttp: urls[0]!.startsWith("http://"),
      timeout: 15000,
    });

    // #789 — sequence numbers are fetched through the failover pool so that a
    // degraded endpoint does not stall rapid successive submissions.
    this.sequenceManager = new AccountSequenceManager((publicKey) =>
      this.rpcCall((s) => s.getAccount(publicKey), "soroban.getAccount"),
    );

    // #877 — short-lived cache for account / ledger info (configurable TTL).
    this.rpcInfoCache = new RpcInfoCache({
      ttlMs: cfg.rpcCacheTtlMs ?? DEFAULT_RPC_CACHE_TTL_MS,
    });
  }

  /**
   * Execute an RPC operation through the failover pool.
   * Falls back to `this.server` when the pool is not configured.
   *
   * The operation is wrapped in an OpenTelemetry span (issue #726) so that
   * Soroban RPC latency is visible in distributed traces.
   */
  protected async rpcCall<T>(
    fn: (server: rpc.Server) => Promise<T>,
    spanName = "soroban.rpc",
  ): Promise<T> {
    return withSpan(spanName, async (span) => {
      span.setAttribute("rpc.system", "soroban");
      span.setAttribute("rpc.pool.enabled", Boolean(this.rpcPool));

      // #1111 — build the request context and run the middleware chain in
      // registration order. Middleware may mutate headers before the call and
      // inspect/transform the response afterwards. Errors propagate unchanged.
      const ctx: RpcRequestContext = {
        operation: spanName,
        headers: { ...this.customHeaders },
      };

      const terminal = async (): Promise<T> => {
        // Apply headers to the underlying server(s) for this call. The Stellar
        // SDK's rpc.Server accepts a `headers` option; we rebuild a lightweight
        // server view when custom headers are present so they are sent on the
        // wire without mutating shared instances.
        const withHeaders = <S extends rpc.Server>(server: S): S => {
          if (Object.keys(ctx.headers).length === 0) return server;
          const url = (server as unknown as { serverURL?: URL }).serverURL;
          const urlStr = url ? url.toString() : this.cfg.rpcUrl;
          return new rpc.Server(urlStr, {
            allowHttp: urlStr.startsWith("http://"),
            timeout: 15_000,
            headers: ctx.headers,
          }) as unknown as S;
        };

        if (this.rpcPool) {
          return this.rpcPool.call((server) => fn(withHeaders(server)));
        }
        return fn(withHeaders(this.server));
      };

      // Compose middleware so the first registered runs outermost.
      let chain: () => Promise<unknown> = terminal;
      for (let i = this.middleware.length - 1; i >= 0; i--) {
        const mw = this.middleware[i]!;
        const next = chain;
        chain = () => mw(ctx, next);
      }

      try {
        return (await chain()) as T;
      } catch (err) {
        // Ensure sensitive header values never leak through error messages.
        if (err instanceof Error && Object.keys(ctx.headers).length > 0) {
          const redacted = redactHeaders(ctx.headers);
          span.setAttribute("rpc.headers.redacted", JSON.stringify(redacted));
        }
        throw err;
      }
    });
  }

  /**
   * Register a request/response middleware (#1111). Middleware runs in
   * registration order around every RPC call made by this client.
   *
   * @param mw - Middleware function receiving the request context and `next`.
   * @returns `this` for chaining.
   */
  addRpcMiddleware(mw: RpcMiddleware): this {
    if (typeof mw !== "function") {
      throw new TypeError("addRpcMiddleware expects a function");
    }
    this.middleware.push(mw);
    return this;
  }

  /**
   * Return the configured custom RPC headers with sensitive values redacted.
   * Useful for diagnostics and logging without leaking secrets (#1111).
   */
  getRedactedRpcHeaders(): Record<string, string> {
    return redactHeaders(this.customHeaders);
  }

  /**
   * Perform an HTTP request against a dashboard `/api` route and parse the
   * structured error envelope `{ error: { code, message, requestId } }`
   * (issue #967) into a {@link MarcApiError}.
   *
   * Successful (2xx) responses are returned as parsed JSON. Any non-2xx
   * response is converted into a `MarcApiError` carrying the server-provided
   * `code`, `message`, `requestId`, and HTTP status. If the body is not a
   * valid structured error envelope, a generic `MarcApiError` is thrown so
   * callers always receive a consistent error type.
   *
   * @param url - Absolute or relative URL of the dashboard API route.
   * @param init - Optional fetch options (method, headers, body, ...).
   * @returns The parsed JSON body of a successful response.
   * @throws {MarcApiError} When the response status is not 2xx.
   */
  protected async apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);

    if (response.ok) {
      return (await response.json()) as T;
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }

    throw MarcApiError.fromResponseBody(body, response.status);
  }

  /**
   * Build, sign, submit, and poll a contract-invocation transaction.
   *
   * Fetches the account sequence number, builds the transaction, calls
   * `prepareTransaction` to simulate and attach the Soroban footprint,
   * signs with the provided signer, submits via `sendTransaction`, and
   * polls until the transaction is finalized (SUCCESS or FAILED).
   *
   * Accepts both a `Keypair` (Node/demo flows) and a `WalletSigner`
   * (browser wallet flows) via the `Signer` union type.
   *
   * @param signer - The signer that signs and pays fees for the transaction.
   * @param op - The pre-built Soroban contract operation to include.
   * @param decode - Decoder applied to the transaction's return ScVal.
   * @param txLabel - Short label passed to the `onTx` callback (e.g. `"identity"`, `"commerce"`).
   * @returns The decoded return value of type `T`.
   * @throws {Error} If the transaction is rejected (`ERROR` status), if the on-chain
   *                 execution fails, or on any RPC/network failure.
   */
  protected async invoke<T>(
    signer: Signer,
    op: xdr.Operation,
    decode: (scVal: xdr.ScVal) => T,
    txLabel: string,
    options: { memo?: string } = {},
  ): Promise<T> {
    const { result } = await this.invokeWithMetadata(signer, op, decode, txLabel, options);
    return result;
  }

  /**
   * #1114 — Invoke a contract operation and return detailed invocation
   * metadata alongside the decoded result.
   *
   * @param signer - The signer that signs and pays fees for the transaction.
   * @param op - The pre-built Soroban contract operation to include.
   * @param decode - Decoder applied to the transaction's return ScVal.
   * @param txLabel - Short label passed to the `onTx` callback.
   * @param options - Optional memo and `returnMetadata` flag.
   * @returns The decoded result plus `{ txHash, ledger, xdr }` metadata.
   */
  protected async invokeWithMetadata<T>(
    signer: Signer,
    op: xdr.Operation,
    decode: (scVal: xdr.ScVal) => T,
    txLabel: string,
    options: { memo?: string; returnMetadata?: boolean } = {},
  ): Promise<{
    result: T;
    metadata: { txHash: string; ledger?: number; xdr?: string };
  }> {
    const walletSigner = toSigner(signer);
    const contractAddr =
      txLabel === "identity" ? this.cfg.identityContract : this.cfg.commerceContract;

    // #789 — retry loop: on a bad-sequence failure we re-sync with the network
    // and rebuild the transaction with a fresh sequence number.
    const maxSeqRetries = 3;
    let sent: rpc.Api.SendTransactionResponse | undefined;
    let tx: ReturnType<TransactionBuilder["build"]> | undefined;
    let signedXdrForMeta: string | undefined;

    for (let attempt = 0; attempt <= maxSeqRetries; attempt++) {
      // Allocate the next sequence number atomically. The first call fetches
      // from the network; subsequent rapid calls increment locally.
      const sequence = await this.sequenceManager.next(walletSigner.publicKey);
      const account = new Account(walletSigner.publicKey, sequence);

      let builder = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: this.cfg.networkPassphrase,
      }).addOperation(op);
      if (options.memo) {
        builder = builder.addMemo(Memo.text(options.memo));
      }
      tx = builder.setTimeout(30).build();
      const prepared = await this.rpcCall((s) => s.prepareTransaction(tx), "soroban.simulate");
      const signedXdr = await walletSigner.signTransaction(prepared.toXDR(), {
        networkPassphrase: this.cfg.networkPassphrase,
      });
      signedXdrForMeta = signedXdr;
      const signedTx = TransactionBuilder.fromXDR(signedXdr, this.cfg.networkPassphrase);

      try {
        sent = await this.rpcCall((s) => s.sendTransaction(signedTx), "soroban.submit");
      } catch (err) {
        // Network error: re-sync so the next attempt starts from a known-good
        // sequence number, then retry if attempts remain.
        await this.sequenceManager.resync(walletSigner.publicKey);
        if (attempt === maxSeqRetries) throw err;
        continue;
      }

      if (sent.status === "ERROR") {
        const errStr = maskSecret(`submit failed: ${sent.errorResult}`);
        if (isBadSequenceError(errStr) && attempt < maxSeqRetries) {
          // txBAD_SEQ — our cached sequence is stale (e.g. an external wallet
          // submitted a transaction). Re-sync and retry.
          await this.sequenceManager.resync(walletSigner.publicKey);
          continue;
        }
        const code = extractContractErrorCode(errStr);
        if (code !== null) {
          throw new ContractError(
            code,
            contractAddr,
            resolveContractErrorExplanation(code, contractAddr, this.cfg.identityContract),
          );
        }
        throw wrapContractError(new Error(errStr), contractAddr, this.cfg.identityContract);
      }

      break;
    }

    if (!sent || !tx) {
      throw new Error("invoke: failed to submit transaction after retries");
    }

    const startTime = Date.now();
    const timeoutMs = this.cfg.pollTimeoutMs ?? 60000;
    let getResp = await this.rpcCall((s) => s.getTransaction(sent.hash), "soroban.getTransaction");
    while (getResp.status === "NOT_FOUND") {
      if (Date.now() - startTime >= timeoutMs) {
        throw new TransactionTimeoutError(sent.hash, Date.now() - startTime);
      }
      await new Promise((r) => setTimeout(r, 1000));
      getResp = await this.rpcCall((s) => s.getTransaction(sent.hash), "soroban.getTransaction");
    }
    if (getResp.status !== "SUCCESS") {
      const failed = getResp as rpc.Api.GetFailedTransactionResponse;
      const detail = failed.resultXdr?.result()?.switch()?.name ?? getResp.status;
      const resultXdrStr = failed.resultXdr ? failed.resultXdr.toXDR("base64") : "";
      const rawDetail = maskSecret(`tx failed: ${detail}`);
      // A bad-sequence failure surfaced at finality time means our cache is
      // stale; drop it so the next call re-fetches from the network.
      if (isBadSequenceError(rawDetail) || isBadSequenceError(resultXdrStr)) {
        await this.sequenceManager.resync(walletSigner.publicKey);
      }
      const code = extractContractErrorCode(rawDetail) ?? extractContractErrorCode(resultXdrStr);
      if (code !== null) {
        throw new ContractError(
          code,
          contractAddr,
          resolveContractErrorExplanation(code, contractAddr, this.cfg.identityContract),
        );
      }
      throw wrapContractError(new Error(rawDetail), contractAddr, this.cfg.identityContract);
    }
    this.cfg.onTx?.(sent.hash, txLabel);
    const success = getResp as rpc.Api.GetSuccessfulTransactionResponse;
    const ledger = (success as { ledger?: number }).ledger;
    const xdrStr = signedXdrForMeta ?? tx.toXDR();
    return {
      result: decode(getResp.returnValue!),
      metadata: { txHash: sent.hash, ledger, xdr: xdrStr },
    };
  }

  /**
   * #1112 — Idempotent transaction submission helper.
   *
   * Recovers from uncertain submission timeouts without duplicating logical
   * operations. An in-memory map keyed by `idempotencyKey` records the
   * signer's public key, the in-flight promise, and the completed result.
   *
   * ### Behaviour
   * - Duplicate calls with the same key return the cached result (or await the
   *   in-flight promise) instead of resubmitting.
   * - If the signer's public key does not match the key recorded for that
   *   idempotency key, the call is rejected with an authorization error.
   * - On an uncertain timeout, the transaction status is queried via
   *   `getTransaction` before resubmitting.
   *
   * @param signer - The signer that signs and pays fees for the transaction.
   * @param op - The pre-built Soroban contract operation to include.
   * @param options - Idempotency key, optional memo, decoder, and tx label.
   * @returns The decoded return value of type `T`.
   */
  protected async submitIdempotent<T>(
    signer: Signer,
    op: xdr.Operation,
    options: {
      idempotencyKey: string;
      memo?: string;
      decode: (scVal: xdr.ScVal) => T;
      txLabel?: string;
    },
  ): Promise<T> {
    const walletSigner = toSigner(signer);
    const key = options.idempotencyKey;
    const txLabel = options.txLabel ?? "commerce";

    const existing = this.idempotentOps.get(key);
    if (existing) {
      if (existing.publicKey !== walletSigner.publicKey) {
        throw new Error(
          `submitIdempotent: unauthorized signer for idempotency key "${key}"`,
        );
      }
      if (existing.completed) {
        return existing.result as T;
      }
      return existing.promise as Promise<T>;
    }

    const promise = (async () => {
      try {
        return await this.invoke(
          walletSigner,
          op,
          options.decode,
          txLabel,
          options.memo ? { memo: options.memo } : {},
        );
      } catch (err) {
        if (err instanceof TransactionTimeoutError) {
          // Uncertain submission: check whether the transaction landed before
          // resubmitting.
          const status = await this.rpcCall(
            (s) => s.getTransaction(err.hash),
            "soroban.getTransaction",
          );
          if (status.status === "SUCCESS") {
            return options.decode(
              (status as rpc.Api.GetSuccessfulTransactionResponse).returnValue!,
            );
          }
        }
        throw err;
      }
    })();

    const record: IdempotentOperation = {
      publicKey: walletSigner.publicKey,
      promise,
      completed: false,
      result: undefined,
    };
    this.idempotentOps.set(key, record);

    try {
      const result = await promise;
      record.completed = true;
      record.result = result;
      return result;
    } catch (err) {
      this.idempotentOps.delete(key);
      throw err;
    }
  }

  /**
   * #951 — Simulation-only dry-run for a single contract operation.
   *
   * Builds a transaction with a placeholder (unfunded) source account and runs
   * `simulateTransaction` without ever submitting it. This lets callers
   * preflight writes (e.g. `createJob`) to quote fees, inspect expected events,
   * and surface contract errors before spending funds.
   *
   * @param op - The contract operation to simulate.
   * @returns The minimum resource fee, cost breakdown, emitted events, and the
   *          raw simulation result ScVal (if any).
   * @throws {ContractError} When the simulation reports a decodable contract error.
   * @throws {SimulationError} When the simulation fails for a non-contract reason.
   */
  protected async simulateOperation(op: xdr.Operation): Promise<{
    minResourceFee: bigint;
    cost: rpc.Api.SimulateTransactionCost | undefined;
    events: xdr.DiagnosticEvent[];
    result: xdr.ScVal | undefined;
  }> {
    const ephemeral = Keypair.random();
    const dummy = new Account(ephemeral.publicKey(), "0");
    const tx = new TransactionBuilder(dummy, {
      fee: BASE_FEE,
      networkPassphrase: this.cfg.networkPassphrase,
    })
      .addOperation(op)
      .setTimeout(30)
      .build();

    const sim = await this.rpcCall((s) => s.simulateTransaction(tx), "soroban.simulate");

    if (rpc.Api.isSimulationError(sim)) {
      const errMsg = maskSecret(sim.error);
      const code = extractContractErrorCode(errMsg);
      if (code !== null) {
        throw new ContractError(
          code,
          this.cfg.commerceContract,
          resolveContractErrorExplanation(
            code,
            this.cfg.commerceContract,
            this.cfg.identityContract,
          ),
        );
      }
      throw new SimulationError(errMsg, sim, tx.toXDR());
    }

    const success = sim as rpc.Api.SimulateTransactionSuccessResponse;
    return {
      minResourceFee: BigInt(success.minResourceFee ?? BASE_FEE),
      cost: success.cost,
      events: success.events ?? [],
      result: success.result?.retval,
    };
  }

  /**
   * #1109 — Estimate the resource budget (CPU, memory, and fee) for a single
   * contract operation by running a simulation.
   *
   * ### Behaviour
   * - Builds a throwaway transaction with an ephemeral source account and runs
   *   `simulateTransaction`; nothing is ever submitted or signed.
   * - Extracts CPU instructions, memory bytes, and the minimum resource fee
   *   from the simulation result.
   * - Applies `options.safetyMargin` (a fraction in `[0, 1]`, default `0.1`)
   *   to each resource, rounding up.
   * - Rejects negative margins or margins greater than `1` (100%).
   *
   * ### Authorization
   * Simulation is a read-only RPC call and requires **no** account, signature,
   * or funds — the ephemeral source account is never funded. Callers still need
   * network access to the configured RPC endpoint and any custom headers
   * required by that provider (see `cfg.headers`).
   *
   * @param op - The contract operation to estimate.
   * @param options - Optional safety-margin configuration.
   * @returns The raw and margin-adjusted resource estimates.
   * @throws {RangeError} When `safetyMargin` is negative or greater than `1`.
   * @throws {ContractError} When the simulation reports a decodable contract error.
   * @throws {SimulationError} When the simulation fails for a non-contract reason.
   */
  protected async estimateResourceBudget(
    op: xdr.Operation,
    options: ResourceBudgetOptions = {},
  ): Promise<ResourceBudgetEstimate> {
    const safetyMargin = options.safetyMargin ?? DEFAULT_SAFETY_MARGIN;
    if (typeof safetyMargin !== "number" || Number.isNaN(safetyMargin)) {
      throw new RangeError("safetyMargin must be a finite number between 0 and 1");
    }
    if (safetyMargin < 0 || safetyMargin > 1) {
      throw new RangeError(
        `safetyMargin must be between 0 and 1 (got ${safetyMargin})`,
      );
    }

    const ephemeral = Keypair.random();
    const dummy = new Account(ephemeral.publicKey(), "0");
    const tx = new TransactionBuilder(dummy, {
      fee: BASE_FEE,
      networkPassphrase: this.cfg.networkPassphrase,
    })
      .addOperation(op)
      .setTimeout(30)
      .build();

    const sim = await this.rpcCall((s) => s.simulateTransaction(tx), "soroban.simulate");

    if (rpc.Api.isSimulationError(sim)) {
      const errMsg = maskSecret(sim.error);
      const code = extractContractErrorCode(errMsg);
      if (code !== null) {
        throw new ContractError(
          code,
          this.cfg.commerceContract,
          resolveContractErrorExplanation(
            code,
            this.cfg.commerceContract,
            this.cfg.identityContract,
          ),
        );
      }
      throw new SimulationError(errMsg, sim, tx.toXDR());
    }

    const success = sim as rpc.Api.SimulateTransactionSuccessResponse;
    const cost = success.cost;
    const cpuInstructions = BigInt(cost?.cpuInsns ?? "0");
    const memoryBytes = BigInt(cost?.memBytes ?? "0");
    const minResourceFee = BigInt(success.minResourceFee ?? BASE_FEE);

    return {
      cpuInstructions,
      memoryBytes,
      minResourceFee,
      safetyMargin,
      adjustedCpuInstructions: applyMargin(cpuInstructions, safetyMargin),
      adjustedMemoryBytes: applyMargin(memoryBytes, safetyMargin),
      adjustedMinResourceFee: applyMargin(minResourceFee, safetyMargin),
    };
  }

  /**
   * Simulate one contract operation and return the RPC-estimated resource fee.
   */
  protected async estimateOperationFee(op: xdr.Operation): Promise<bigint> {
    const ephemeral = Keypair.random();
    const dummy = new Account(ephemeral.publicKey(), "0");
    const tx = new TransactionBuilder(dummy, {
      fee: BASE_FEE,
      networkPassphrase: this.cfg.networkPassphrase,
    })
      .addOperation(op)
      .setTimeout(30)
      .build();
    const sim = await this.rpcCall((s) => s.simulateTransaction(tx), "soroban.simulate");
    if (rpc.Api.isSimulationError(sim)) throw new Error(maskSecret(sim.error));
    const fee = (sim as rpc.Api.SimulateTransactionSuccessResponse).minResourceFee ?? BASE_FEE;
    return BigInt(fee);
  }

  /**
   * Simulate a read-only contract call without submitting a transaction.
   *
   * Uses an ephemeral random keypair so no real account or funds are needed.
   * Retries up to 3 times with exponential backoff (2 s, 4 s) on transient errors.
   * All retry attempts are routed through the RPC failover pool (#781).
   *
   * @param op - The contract operation to simulate (must be a pure read call).
   * @param decode - Decoder applied to the simulation result's `retval` ScVal.
   * @returns The decoded return value of type `T`.
   * @throws {Error} If the simulation returns an error or after 3 failed attempts.
   */
  protected async simulate<T>(op: xdr.Operation, decode: (v: xdr.ScVal) => T): Promise<T> {
    const ephemeral = Keypair.random();
    const dummy = new Account(ephemeral.publicKey(), "0");
    const tx = new TransactionBuilder(dummy, {
      fee: BASE_FEE,
      networkPassphrase: this.cfg.networkPassphrase,
    })
      .addOperation(op)
      .setTimeout(30)
      .build();
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const sim = await this.rpcCall((s) => s.simulateTransaction(tx), "soroban.simulate");
        if (rpc.Api.isSimulationError(sim)) {
          const errMsg = maskSecret(sim.error);
          const code = extractContractErrorCode(errMsg);
          if (code !== null) {
            throw new ContractError(
              code,
              this.cfg.commerceContract,
              resolveContractErrorExplanation(code, this.cfg.commerceContract, this.cfg.identityContract),
            );
          }
          throw new SimulationError(errMsg, sim, tx.toXDR());
        }
        const result = (sim as rpc.Api.SimulateTransactionSuccessResponse).result;
        if (!result) throw new SimulationError("no simulation result", sim, tx.toXDR());
        return decode(result.retval);
      } catch (err) {
        if (err instanceof ContractError) throw err;
        if (attempt === 3) throw err;
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
    // TypeScript requires a return here; the loop always throws or returns above.
    throw new Error("simulate: exhausted retries");
  }

  /**
   * Simulate an optional-return contract call (returns `null` when the contract
   * returns `ScvVoid` or a missing Option).
   */
  protected async simulateOption<T>(
    op: xdr.Operation,
    decode: (v: xdr.ScVal) => T,
  ): Promise<T | null> {
    return this.simulate(op, (v) => {
      if (v.switch() === xdr.ScValType.scvVoid()) return null;
      return decode(v);
    });
  }
}
