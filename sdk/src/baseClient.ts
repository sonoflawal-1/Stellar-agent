import { Keypair, rpc, TransactionBuilder, BASE_FEE, xdr, Account, Memo } from "@stellar/stellar-sdk";
import type { MarcConfig } from "./types.js";
import type { Signer } from "./signer.js";
import { toSigner } from "./signer.js";
import { maskSecret } from "./format.js";
import {
  ContractError,
  MarcApiError,
  SimulationError,
  TransactionTimeoutError,
  extractContractErrorCode,
  resolveContractErrorExplanation,
} from "./errors.js";
import { withSpan } from "./tracing.js";

// ---------------------------------------------------------------------------
// #1111 — Custom RPC headers & request middleware
// ---------------------------------------------------------------------------

/** Header names that are considered sensitive and cannot be overridden by default. */
const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
]);

/** Header names whose values must be redacted in logs and error messages. */
const REDACTED_HEADERS = new Set([
  ...SENSITIVE_HEADERS,
  "x-secret",
  "x-access-token",
]);

/** A single RPC request descriptor passed through the middleware chain. */
export interface RpcRequestContext {
  /** Logical operation name (e.g. `"soroban.simulate"`). */
  operation: string;
  /** Target RPC URL, when known. */
  url?: string;
  /** Mutable headers that will be sent with the request. */
  headers: Record<string, string>;
}

/** Middleware invoked around every RPC call. */
export type RpcMiddleware = (
  ctx: RpcRequestContext,
  next: () => Promise<unknown>,
) => Promise<unknown>;

/** Options controlling custom header behaviour. */
export interface RpcHeaderOptions {
  /** Custom headers merged into every RPC request. */
  headers?: Record<string, string>;
  /** Allow overriding sensitive headers (Authorization, Cookie, X-Api-Key, ...). */
  allowSensitiveHeaderOverride?: boolean;
}

/** Redact the value of a header when its name is sensitive. */
function redactHeaderValue(name: string, value: string): string {
  return REDACTED_HEADERS.has(name.toLowerCase()) ? "***" : value;
}

/** Return a copy of `headers` with sensitive values redacted. */
function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = redactHeaderValue(k, v);
  }
  return out;
}

/**
 * Validate and normalize configured custom headers. Throws when a sensitive
 * header is supplied without `allowSensitiveHeaderOverride: true`.
 */
function normalizeCustomHeaders(opts: RpcHeaderOptions): Record<string, string> {
  const out: Record<string, string> = {};
  const headers = opts.headers ?? {};
  for (const [rawName, value] of Object.entries(headers)) {
    const name = rawName.trim();
    if (!name) continue;
    if (SENSITIVE_HEADERS.has(name.toLowerCase()) && !opts.allowSensitiveHeaderOverride) {
      throw new Error(
        `Refusing to override sensitive RPC header "${name}". ` +
          `Set allowSensitiveHeaderOverride: true to permit this.`,
      );
    }
    out[name] = String(value);
  }
  return out;
}

// ---------------------------------------------------------------------------
// #1109 — Transaction resource-budget estimator
// ---------------------------------------------------------------------------

/** Resource usage extracted from a simulation, before safety margins. */
export interface ResourceBudgetEstimate {
  /** Estimated CPU instructions. */
  cpuInstructions: bigint;
  /** Estimated memory bytes. */
  memoryBytes: bigint;
  /** Minimum resource fee (stroops) reported by simulation. */
  minResourceFee: bigint;
  /** Safety margin applied (as a fraction, e.g. 0.2 for 20%). */
  safetyMargin: number;
  /** CPU instructions after applying the safety margin. */
  adjustedCpuInstructions: bigint;
  /** Memory bytes after applying the safety margin. */
  adjustedMemoryBytes: bigint;
  /** Resource fee after applying the safety margin. */
  adjustedMinResourceFee: bigint;
}

/** Options for {@link BaseClient.estimateResourceBudget}. */
export interface ResourceBudgetOptions {
  /**
   * Safety margin as a fraction in `[0, 1]` (e.g. `0.2` = +20%).
   * Defaults to `0.1`. Negative values or values greater than `1` are rejected.
   */
  safetyMargin?: number;
}

/** Default safety margin applied by the resource-budget estimator. */
const DEFAULT_SAFETY_MARGIN = 0.1;

/** Apply a fractional safety margin to a bigint value, rounding up. */
function applyMargin(value: bigint, margin: number): bigint {
  if (margin === 0) return value;
  // Use integer math to avoid floating point drift: value * (1 + margin)
  const scaled = BigInt(Math.round(margin * 10_000));
  const numerator = value * (10_000n + scaled);
  const denominator = 10_000n;
  return (numerator + denominator - 1n) / denominator;
}
=======

// ---------------------------------------------------------------------------
// #949 — Retry with jittered backoff helpers
// ---------------------------------------------------------------------------

/** Default number of retry attempts when `cfg.maxRetries` is not set. */
const DEFAULT_MAX_RETRIES = 3;
/** Base delay (ms) for exponential backoff. */
const BASE_RETRY_DELAY_MS = 200;
/** Upper bound (ms) for a single backoff delay. */
const MAX_RETRY_DELAY_MS = 5_000;

/**
 * Returns true when an error should be retried: HTTP 429 (rate limited),
 * HTTP 5xx (server error), or a transient network failure.
 */
function isRetryableError(err: unknown): boolean {
  if (!err) return false;
  const anyErr = err as { status?: number; response?: { status?: number }; message?: string };
  const status = anyErr.status ?? anyErr.response?.status;
  if (typeof status === "number") {
    return status === 429 || (status >= 500 && status <= 599);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /429|rate.?limit|too many requests|5\d\d|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|fetch failed|timeout/i.test(
    msg,
  );
}

/**
 * Compute a jittered exponential backoff delay for the given attempt (0-based).
 * Uses "full jitter": a random value in `[0, base * 2^attempt]`, capped.
 */
function backoffDelay(attempt: number): number {
  const ceiling = Math.min(BASE_RETRY_DELAY_MS * Math.pow(2, attempt), MAX_RETRY_DELAY_MS);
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

  constructor(
    urls: string[],
    opts: { maxConsecutiveFailures?: number; probeIntervalMs?: number; maxRetries?: number } = {},
  ) {
    if (urls.length === 0) throw new Error("RpcFailoverPool requires at least one URL");
    this.maxConsecutiveFailures = opts.maxConsecutiveFailures ?? 3;
    this.probeIntervalMs = opts.probeIntervalMs ?? 30_000;
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;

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
        if (!isRetryableError(err) || attempt === maxAttempts - 1) {
          throw err;
        }
        // Jittered exponential backoff before rotating to the next endpoint.
        await new Promise((r) => setTimeout(r, backoffDelay(attempt)));
      }
    }

    throw lastErr instanceof Error
      ? lastErr
      : new Error("RpcFailoverPool: all endpoints failed");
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
  /** Normalized custom RPC headers (#1111). */
  private readonly customHeaders: Record<string, string>;
  /** Ordered request/response middleware chain (#1111). */
  private readonly middleware: RpcMiddleware[] = [];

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
    const walletSigner = toSigner(signer);
    const contractAddr =
      txLabel === "identity" ? this.cfg.identityContract : this.cfg.commerceContract;

    // #789 — retry loop: on a bad-sequence failure we re-sync with the network
    // and rebuild the transaction with a fresh sequence number.
    const maxSeqRetries = 3;
    let sent: rpc.Api.SendTransactionResponse | undefined;
    let tx: ReturnType<TransactionBuilder["build"]> | undefined;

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
    return decode(getResp.returnValue!);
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
