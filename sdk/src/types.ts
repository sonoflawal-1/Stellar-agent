import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { JobStatus } from "./jobStatus.js";
export { JobStatus, JobStatusFromNumber } from "./jobStatus.js";

// Shared types for the marc-stellar SDK.
//
// These mirror the on-chain structures of the two Soroban contracts
// (`agent_identity`, `agentic_commerce`) so callers can work with
// strongly-typed JS objects instead of raw ScVal.
//
// Numeric fields that are `u64` / `i128` on-chain are modelled as `bigint`
// on the JS side to preserve precision.

/**
 * A Stellar account or contract address in StrKey format.
 *
 * - Public account addresses start with `G` (e.g., `GXXXXXXXXXXXXXX...`)
 * - Contract addresses start with `C` (e.g., `CXXXXXXXXXXXXXX...`)
 *
 * This is a simple string alias (not a branded type) for usability.
 * The `@stellar/stellar-sdk` `Address` class handles StrKey ↔ ScVal conversion.
 *
 * @example
 * "GBUQWP3BOUZX34ULNQG23RQ6F4YUSXHTBVDJ42LPBK4EK4YLYL2QQ5K"
 */
export type Address = string;

/**
 * On-chain agent record from the `agent_identity` contract.
 *
 * Represents a registered service agent with identity and metadata.
 * Mirrors the Rust contract struct exactly.
 */
export interface Agent {
  /** The agent's unique on-chain identifier. */
  id: bigint;
  /** The owner's Stellar address. */
  owner: Address;
  /** Metadata URI (IPFS, HTTP, etc.). */
  uri: string;
}

/**
 * Lifecycle states for a job in `agentic_commerce`.
 *
 * The string values match the Rust enum variant names emitted by
 * `scValToNative` so we can round-trip without a manual mapping table.
 *
 * The numeric index of each variant matches the Rust enum declaration in
 * `agentic-commerce/src/lib.rs`:
 *
 * | Index | Variant   |
 * | ----- | --------- |
 * | 0     | Open      |
 * | 1     | Funded    |
 * | 2     | Submitted |
 * | 3     | Completed |
 * | 4     | Rejected  |
 * | 5     | Cancelled |
 * | 6     | Disputed  |
 *
 * NOTE: `Open` is reserved for a future "unfunded intent" flow — the current
 * contract transitions straight from pre-creation to `Funded` during
 * `create_job` because the escrow transfer happens atomically. We keep the
 * variant here so the SDK doesn't break when the contract grows.
 */
export enum JobStatus {
  Open = "Open",
  Funded = "Funded",
  Submitted = "Submitted",
  Completed = "Completed",
  Rejected = "Rejected",
  Cancelled = "Cancelled",
  Disputed = "Disputed",
}

/**
 * Reverse mapping from the raw numeric status returned by `getJob()` to the
 * corresponding `JobStatus` string value.
 *
 * The Soroban contract stores `JobStatus` as a compact u32 enum on-chain.
 * When `scValToNative` decodes it you get a number (0-6). Instead of writing:
 *
 * ```ts
 * const label = Object.keys(JobStatus).find(k => (JobStatus as any)[k] === n);
 * ```
 *
 * you can now do:
 *
 * ```ts
 * const label: JobStatus = JobStatusFromNumber[n]; // e.g. JobStatus.Funded
 * ```
 *
 * The index order matches the Rust enum declaration in `agentic-commerce/src/lib.rs`.
 */
export const JobStatusFromNumber: Record<number, JobStatus> = {
  0: JobStatus.Open,
  1: JobStatus.Funded,
  2: JobStatus.Submitted,
  3: JobStatus.Completed,
  4: JobStatus.Rejected,
  5: JobStatus.Cancelled,
  6: JobStatus.Disputed,
};

/**
 * On-chain job record from the `agentic_commerce` contract.
 *
 * Represents a complete work assignment with budget, lifecycle state, and timestamps.
 * Mirrors the Rust contract struct exactly. Budget is `i128` on-chain → `bigint` in JS.
 */
export interface Job {
  /** The job's unique on-chain identifier. */
  id: bigint;
  /** The client (job creator and budget owner). */
  client: Address;
  /** The service provider (deliverable submitter). */
  provider: Address;
  /** The evaluator (approves completion and triggers payout). */
  evaluator: Address;
  /** Token contract address (e.g., USDC SAC). */
  token: Address;
  /** Budget amount in smallest token units. */
  budget: bigint;
  /** Current job lifecycle state. */
  status: JobStatus;
  /** Human-readable job description. */
  description: string;
  /** IPFS/URL link to the submitted work (empty until submitted). */
  deliverable: string;
  /**
   * SHA-256 content hash of the submitted deliverable (#706).
   *
   * Mirrors the on-chain `deliverable_hash: BytesN<32>` field. Stored as a
   * 32-byte `Uint8Array` so it round-trips cleanly through `scValToNative`
   * (Soroban `Bytes`/`BytesN` decode to `Uint8Array` in the JS SDK).
   *
   * Empty (all-zero / zero-length) until the provider submits a deliverable.
   * Immutable once submitted — the contract rejects any later mutation.
   */
  deliverable_hash: Uint8Array;
  /** Unix timestamp when the job was funded. */
  funded_at: bigint;
  /** Unix timestamp when the job was created. */
  created_at: bigint;
  /** Unix timestamp of the last state change. */
  updated_at: bigint;
  /**
   * Optional visibility hint for off-chain metadata associated with this job
   * (#1106).
   *
   * NOTE: All on-chain job fields (including `description`, `deliverable`,
   * `deliverable_hash`, and the parties above) are **public ledger data** and
   * are readable by anyone. This hint does not and cannot make on-chain data
   * private; it only guides how off-chain metadata (e.g. the document at
   * `deliverable` or an external metadata service) should be handled by SDK
   * consumers and tooling.
   *
   * Defaults to `"public"` when omitted.
   */
  metadata_visibility?: JobMetadataVisibility;
}

/**
 * Visibility hint for off-chain metadata attached to a job (#1106).
 *
 * These values are advisory only. They never restrict access to on-chain
 * fields, which are always public, and they are not enforced by the
 * contracts. They exist so that off-chain metadata handlers (indexers, UIs,
 * SDK helpers) can apply consistent handling rules.
 *
 * - `"public"` — off-chain metadata may be freely published and cached.
 * - `"restricted"` — off-chain metadata should only be shared with the job's
 *   client, provider, and evaluator (or parties they explicitly authorize).
 * - `"private"` — off-chain metadata should not be published; only the job's
 *   client and provider may access it.
 *
 * ### Expected behaviour
 * - Unknown values are rejected by {@link normalizeJobMetadataVisibility}.
 * - Omitting the hint is equivalent to `"public"`.
 *
 * ### Authorization rules
 * - The hint is set by the job's client at creation time and is immutable
 *   afterwards; only the client may choose it.
 * - The hint does not grant or revoke any on-chain authorization. Contract
 *   calls remain governed by the existing client/provider/evaluator rules.
 */
export type JobMetadataVisibility = "public" | "restricted" | "private";

/**
 * Normalise a {@link JobMetadataVisibility} hint, defaulting to `"public"`
 * when omitted (#1106).
 *
 * @param visibility - The hint to normalise, or `undefined`/`null` to default.
 * @throws {Error} If the value is not one of `"public"`, `"restricted"`, or
 *   `"private"`.
 */
export function normalizeJobMetadataVisibility(
  visibility: JobMetadataVisibility | null | undefined,
): JobMetadataVisibility {
  if (visibility === null || visibility === undefined) return "public";
  if (
    visibility !== "public" &&
    visibility !== "restricted" &&
    visibility !== "private"
  ) {
    throw new Error(
      `invalid job metadata visibility: expected "public", "restricted", or "private"`,
    );
  }
  return visibility;
}

/**
 * Optional arguments for `CommerceClient.createJob()`, `createJobAndWait()` and
 * `approveAndCreateJob()` (#833).
 *
 * `slaDeadline` and `penaltyBpsPerHour` map to the contract's `create_job`
 * SLA arguments (#716). Both default to zero, which disables the SLA penalty.
 */
export interface CreateJobOptions {
  /** Optional transaction memo. */
  memo?: string;
  /** Unix timestamp (seconds) by which the deliverable is due. Encoded as `u64`. Default `0n`. */
  slaDeadline?: bigint;
  /** Penalty in basis points per overdue hour. Encoded as `u32`. Default `0`. */
  penaltyBpsPerHour?: number;
  /**
   * Optional visibility hint for off-chain metadata associated with the job
   * (#1106). Defaults to `"public"`.
   *
   * This is advisory only: all on-chain job fields are public ledger data and
   * remain readable by anyone regardless of this hint. Only the job's client
   * may set it, and it is immutable once the job is created.
   */
  metadataVisibility?: JobMetadataVisibility;
}

/**
 * Configuration required by SDK clients (`IdentityClient`, `CommerceClient`).
 *
 * Specifies network, deployment, and RPC settings. Create once per network
 * and reuse across client instances. The `TESTNET` constant is a convenient preset.
 *
 * ### Multi-endpoint failover (#781)
 * Provide `rpcUrls` with two or more Soroban RPC URLs to enable automatic
 * health-checking and transparent failover via {@link RpcFailoverPool}. The
 * pool routes calls to the lowest-latency healthy endpoint and retries with
 * exponential backoff when an endpoint returns a 5xx or network error.
 * `rpcUrl` is still accepted for single-endpoint / backward-compatible usage.
 *
 * @example
 * ```typescript
 * const cfg: MarcConfig = {
 *   ...TESTNET,
 *   // Multi-endpoint failover:
 *   rpcUrls: [
 *     "https://soroban-testnet.stellar.org",
 *     "https://rpc.ankr.com/stellar_testnet",
 *   ],
 * };
 * const identity = new IdentityClient(cfg);
 * ```
 */
export interface MarcConfig {
  /** Soroban JSON-RPC endpoint (e.g., `https://soroban-testnet.stellar.org`). */
  rpcUrl: string;
  /**
   * Optional list of Soroban RPC endpoints for automatic failover (#781, #949).
   *
   * When provided, the SDK creates an {@link RpcFailoverPool} that routes
   * all calls through the healthiest available endpoint. `rpcUrl` is used
   * as a fallback when this array is empty or omitted.
   *
   * On a retryable failure (HTTP 429 or 5xx, or a network error) the client
   * rotates to the next endpoint in this list and retries with jittered
   * exponential backoff. `rpcUrl` is always included in the rotation set.
   */
  rpcUrls?: string[];
  /**
   * Maximum number of retry attempts per RPC call when an endpoint fails
   * with a retryable error (HTTP 429 / 5xx or network error) (#949).
   *
   * Each retry rotates to the next endpoint (see {@link rpcUrls}) and waits
   * for a jittered exponential backoff delay. Defaults to `3`.
   *
   * Set to `0` to disable retries entirely.
   */
  maxRetries?: number;
  /** Network passphrase for transaction signing (e.g., `Networks.TESTNET`). */
  networkPassphrase: string;
  /** Deployed `agent_identity` contract address (starts with `C`). */
  identityContract: Address;
  /** Deployed `agentic_commerce` contract address (starts with `C`). */
  commerceContract: Address;
  /** Token SAC address for job budgets (e.g., USDC on testnet). */
  usdcToken: Address;
  /**
   * Maximum time (in milliseconds) to poll `getTransaction` for finality
   * before giving up. Defaults to 60,000 ms (60 seconds).
   *
   * If a transaction is dropped by the network (e.g. sequence number
   * mismatch or mempool eviction) the polling loop would otherwise never
   * terminate; this bound guarantees `invoke()` eventually throws instead
   * of hanging the application indefinitely.
   */
  pollTimeoutMs?: number;
  /** Optional callback fired after each successful on-chain transaction. */
  onTx?: (hash: string, method: string) => void;
  /**
   * Optional maximum number of concurrent in-flight RPC requests (#1106).
   *
   * When set, the client limits how many RPC calls are dispatched at once,
   * queueing excess calls until a slot frees up. Must be a positive integer;
   * values below `1` are rejected. When omitted, no client-side limit is
   * applied.
   */
  maxConcurrentRequests?: number;
  /**
   * Optional maximum number of items returned per paginated list page
   * (#1106). Must be a positive integer; values below `1` are rejected.
   * When omitted, the server-side default is used.
   */
  maxPageSize?: number;
  /**
   * Optional retry policy applied to transient RPC failures (#1113).
   *
   * When provided, this policy overrides the default retry behaviour used by
   * the client's RPC layer. See {@link RetryPolicy} for the available knobs.
   * When omitted, the SDK falls back to `maxRetries` (default `3`) with
   * jittered exponential backoff.
   */
  retryPolicy?: RetryPolicy;
  /**
   * TTL in milliseconds for the short-lived account-sequence and ledger-info
   * cache (#877). Defaults to 5,000 ms (5 seconds).
   *
   * The cache reduces duplicate RPC calls between consecutive `simulate` and
   * `submit` steps in the same request. The TTL is intentionally short so that
   * stale data never persists across separate operations.
   *
   * Set to `0` to disable the cache entirely and always fetch fresh data from
   * the RPC node. This reproduces the pre-#877 behaviour and is useful when
   * the same account is driven by multiple processes or when debugging sequence
   * number issues.
   */
  rpcCacheTtlMs?: number;
}

// ---------------------------------------------------------------------------
// #1113 — Typed RPC errors and configurable retry policy
// ---------------------------------------------------------------------------

/**
 * Classification of an RPC failure (#1113).
 *
 * - `"transient"` — the failure may succeed if retried (e.g. HTTP 429, 5xx,
 *   network timeouts, connection resets). Retryable under a {@link RetryPolicy}.
 * - `"permanent"` — the failure will not succeed on retry (e.g. invalid
 *   arguments, contract revert, insufficient balance). Never retried.
 */
export type RpcErrorKind = "transient" | "permanent";

/**
 * Configurable retry policy for transient RPC failures (#1113).
 *
 * Only errors classified as `"transient"` are retried; `"permanent"` errors
 * are surfaced immediately. All fields are optional and fall back to the
 * SDK defaults documented below.
 *
 * This type carries no secrets and performs no authorization checks — it is
 * pure configuration consumed by the RPC layer.
 */
export interface RetryPolicy {
  /** Maximum number of retry attempts after the initial call. Default `3`. */
  maxRetries?: number;
  /** Base delay in milliseconds before the first retry. Default `250`. */
  baseDelayMs?: number;
  /** Upper bound on the backoff delay in milliseconds. Default `5_000`. */
  maxDelayMs?: number;
  /** Multiplier applied to the delay after each attempt. Default `2`. */
  backoffFactor?: number;
  /** When true, apply random jitter to each delay. Default `true`. */
  jitter?: boolean;
  /**
   * Optional predicate to override classification for a given error.
   * Return `true` to treat the error as transient (retryable), `false` to
   * treat it as permanent.
   */
  isRetryable?: (error: unknown) => boolean;
}

// ---------------------------------------------------------------------------
// #1114 — Detailed invocation metadata (opt-in)
// ---------------------------------------------------------------------------

/**
 * Detailed metadata for a single on-chain invocation (#1114).
 *
 * Returned only when the caller opts in via `returnMetadata: true` in
 * {@link InvokeOptions}; existing return types are unchanged otherwise.
 *
 * This type carries no secrets — it only exposes public ledger data.
 */
export interface InvocationMetadata {
  /** Hash of the submitted transaction. */
  txHash: string;
  /** Ledger sequence number in which the transaction was confirmed. */
  ledger: number;
  /** Base64-encoded XDR of the confirmed transaction envelope/result. */
  xdr: string;
}

/**
 * Wrapper pairing a decoded invocation result with its {@link InvocationMetadata}
 * (#1114). Returned when `returnMetadata: true` is passed to an invocation.
 */
export interface InvocationResult<T> {
  /** The decoded return value of the contract invocation. */
  result: T;
  /** Detailed transaction metadata for the invocation. */
  metadata: InvocationMetadata;
}

/**
 * Optional per-invocation options (#1112, #1114).
 *
 * - `memo` — optional transaction memo.
 * - `returnMetadata` — when true, the invocation resolves to an
 *   {@link InvocationResult} instead of the bare decoded value.
 * - `idempotencyKey` — caller-supplied key used by the idempotent submission
 *   helper (#1112) to avoid duplicating a logical operation after an
 *   uncertain timeout.
 *
 * This type carries no secrets and performs no authorization checks; the
 * caller's keypair still authorizes the transaction.
 */
export interface InvokeOptions {
  /** Optional transaction memo. */
  memo?: string;
  /** When true, return {@link InvocationResult} with transaction metadata. */
  returnMetadata?: boolean;
  /** Caller-supplied key for idempotent submission (#1112). */
  idempotencyKey?: string;
}

// ---------------------------------------------------------------------------
// #1115 — SEP-10 challenge validation types
// ---------------------------------------------------------------------------

/**
 * A decoded SEP-10 challenge transaction (#1115).
 *
 * Represents the server-issued challenge that a client must sign to prove
 * control of an account. This type carries no secrets — it only describes
 * public challenge data. Authorization checks (domain, network, time bounds,
 * signing context) are performed by the SEP-10 validators, not by this type.
 */
export interface Sep10Challenge {
  /** The base64-encoded XDR of the challenge transaction. */
  xdr: string;
  /** Home domain the challenge was issued for. */
  homeDomain: string;
  /** Network passphrase the challenge is bound to. */
  networkPassphrase: string;
  /** Server signing key that must have signed the challenge. */
  serverSigningKey: string;
  /** Client account expected to sign the challenge. */
  clientAccount: string;
  /** Challenge validity window start (Unix seconds). */
  validFrom: number;
  /** Challenge validity window end (Unix seconds). */
  validUntil: number;
}

/**
 * Options controlling SEP-10 challenge validation (#1115).
 *
 * All fields are optional; validators apply sensible defaults where omitted.
 * This type carries no secrets and performs no authorization checks — the
 * validators enforce the rules described by these options.
 */
export interface Sep10ValidationOptions {
  /** Expected home domain of the challenge. */
  homeDomain?: string;
  /** Expected network passphrase the challenge must be bound to. */
  networkPassphrase?: string;
  /** Expected server signing key that must have signed the challenge. */
  serverSigningKey?: string;
  /** Expected client account that must sign the challenge. */
  expectedClientAccount?: string;
  /** Maximum allowed challenge validity window in seconds. */
  maxTimeBoundSeconds?: number;
}

/**
 * Result of validating a SEP-10 challenge (#1115).
 *
 * `valid` is true only when every configured check passes. `errors` lists the
 * human-readable reasons for any failures (empty when valid).
 */
export interface Sep10ValidationResult {
  /** True when the challenge passed all configured checks. */
  valid: boolean;
  /** Reasons for validation failures; empty when `valid` is true. */
  errors: string[];
}

// ---------------------------------------------------------------------------
// #696 — Delegate / WebAuthn session key types (SDK mirror of Rust structs)
// ---------------------------------------------------------------------------

/**
 * Permission bitmask constants for agent delegates (#696).
 *
 * Mirrors the `PERM_*` constants in `contracts/agent-identity/src/lib.rs`.
 */
export const DelegatePermission = {
  /** Delegate may call `update_uri` on behalf of the agent owner. */
  UPDATE_URI: 0b0001,
  /** Delegate may call `deregister` on behalf of the agent owner. */
  DEREGISTER: 0b0010,
  /** Delegate may call `transfer_owner` on behalf of the agent owner. */
  TRANSFER: 0b0100,
  /** All permissions combined. */
  ALL: 0b0111,
} as const;

export type DelegatePermissionValue = (typeof DelegatePermission)[keyof typeof DelegatePermission];

/**
 * A time-bounded delegate key that can act on behalf of an agent owner.
 *
 * Mirrors the `Delegate` struct in `contracts/agent-identity/src/lib.rs` (#696).
 * Designed for autonomous AI agents that cannot safely hold master private keys.
 *
 * @example
 * ```typescript
 * // Grant a 24-hour session key with URI-update permission only
 * await identity.addDelegate(ownerKeypair, agentId, sessionPublicKey, {
 *   ttl: 86_400n,
 *   permissions: DelegatePermission.UPDATE_URI,
 * });
 * ```
 */
export interface DelegateInfo {
  /** Stellar address of the delegate key (ephemeral session key or passkey address). */
  delegateAddress: Address;
  /** Unix timestamp (seconds) after which the delegate is considered expired. */
  validUntil: bigint;
  /** Bitmask of allowed operations — see {@link DelegatePermission}. */
  permissions: number;
}

interface PresetConfig {
  network: "stellar-testnet" | "stellar-mainnet";
  networkPassphrase: string;
  rpcUrl: string;
  identityContract: Address;
  commerceContract: Address;
  deployer?: Address;
  usdcToken: Address;
}

function getEnvValue(name: string) {
  if (typeof process === "undefined") return undefined;
  return process.env[name];
}

function resolveDeploymentValues(network: "testnet" | "mainnet") {
  const envIdentity = getEnvValue(
    network === "testnet" ? "MARC_TESTNET_IDENTITY_CONTRACT" : "MARC_MAINNET_IDENTITY_CONTRACT",
  );
  const envCommerce = getEnvValue(
    network === "testnet" ? "MARC_TESTNET_COMMERCE_CONTRACT" : "MARC_MAINNET_COMMERCE_CONTRACT",
  );
  const envUsdc = getEnvValue(
    network === "testnet" ? "MARC_TESTNET_USDC_TOKEN" : "MARC_MAINNET_USDC_TOKEN",
  );

  if (envIdentity || envCommerce || envUsdc) {
    return {
      identityContract: (envIdentity || "") as Address,
      commerceContract: (envCommerce || "") as Address,
      usdcToken: (envUsdc || "") as Address,
    };
  }

  try {
    const deploymentPath = fileURLToPath(
      new URL(`../../deployments/${network}.json`, import.meta.url),
    );
    const deploymentConfig = JSON.parse(readFileSync(deploymentPath, "utf8"));
    return {
      identityContract: (deploymentConfig.agent_identity ||
        deploymentConfig.identityContract ||
        "") as Address,
      commerceContract: (deploymentConfig.agentic_commerce ||
        deploymentConfig.commerceContract ||
        "") as Address,
      usdcToken: (deploymentConfig.usdcToken || "") as Address,
    };
  } catch {
    if (network === "testnet") {
      return {
        identityContract: "CAMPXYFZJTIPEVOPOAZPRG5OHXKNBDPGTPRCOIO4LVPGEM4TONPY65A5" as Address,
        commerceContract: "CD2KWU7IE74Z2QKVP3FQ67J46XHNMGIDTNKXVWE7ZNVRC7T6UH46GQXE" as Address,
        usdcToken: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA" as Address,
      };
    }

    return {
      identityContract: "" as Address,
      commerceContract: "" as Address,
      usdcToken: "" as Address,
    };
  }
}

/**
 * Resolve the Soroban RPC URL for a given network.
 *
 * Lookup order (first match wins):
 *   1. `STELLAR_TESTNET_RPC_URL` / `STELLAR_MAINNET_RPC_URL` — network-specific override
 *   2. `STELLAR_RPC_URL` — generic override (applies to whichever network is active)
 *   3. `defaultRpcUrl` — hard-coded fallback (e.g. public SDF endpoint)
 *
 * This lets callers point the SDK at a local testnet (e.g. Docker), a
 * custom RPC provider, or any other endpoint without touching source code.
 *
 * @param network      - `"testnet"` or `"mainnet"`, used to pick the
 *                       network-specific env var first.
 * @param defaultRpcUrl - The built-in fallback URL for this network.
 *
 * @example
 * // .env
 * STELLAR_RPC_URL=http://localhost:8000/soroban/rpc
 *
 * @example
 * // .env — per-network override (takes priority over STELL
 */
function resolveRpcUrl(
  network: "testnet" | "mainnet",
  defaultRpcUrl: string,
): string {
  const networkKey = network === "testnet" ? "STELLAR_TESTNET_RPC_URL" : "STELLAR_MAINNET_RPC_URL";
  return process.env[networkKey] ?? process.env.STELLAR_RPC_URL ?? defaultRpcUrl;
}

/**
 * Pre-built config for Stellar Testnet.
 *
 * Uses SDF's public Soroban RPC and the known testnet contract addresses.
 * Override any field via environment variables.
 */
export const TESTNET: MarcConfig = {
  rpcUrl: resolveRpcUrl("testnet", "https://soroban-testnet.stellar.org"),
  networkPassphrase: "Test SDF Network ; September 2015",
  identityContract: "CAMPXYFZJTIPEVOPOAZPRG5OHXKNBDPGTPRCOIO4LVPGEM4TONPY65A5" as Address,
  commerceContract: "CD2KWU7IE74Z2QKVP3FQ67J46XHNMGIDTNKXVWE7ZNVRC7T6UH46GQXE" as Address,
  usdcToken: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA" as Address,
};

/**
 * Pre-built config for Stellar Mainnet (public network).
 */
export const MAINNET: MarcConfig = {
  rpcUrl: resolveRpcUrl("mainnet", "https://soroban-rpc.mainnet.stellar.org"),
  networkPassphrase: "Public Global Stellar Network ; September 2015",
  identityContract: "" as Address,
  commerceContract: "" as Address,
  usdcToken: "" as Address,
};

/**
 * Load SDK configuration from environment variables or a deployment config file.
 */
export function loadConfig(network: "testnet" | "mainnet" = "testnet"): MarcConfig {
  const values = resolveDeploymentValues(network);
  return {
    rpcUrl: resolveRpcUrl(network, network === "testnet"
      ? "https://soroban-testnet.stellar.org"
      : "https://soroban-rpc.mainnet.stellar.org"),
    networkPassphrase: network === "testnet"
      ? "Test SDF Network ; September 2015"
      : "Public Global Stellar Network ; September 2015",
    identityContract: values.identityContract,
    commerceContract: values.commerceContract,
    usdcToken: values.usdcToken,
  };
}

/**
 * Returns true if the given job status is a terminal state (no further
 * transitions are possible).
 */
export function isJobTerminal(status: JobStatus): boolean {
  return (
    status === JobStatus.Completed ||
    status === JobStatus.Cancelled
  );
}

/**
 * Returns true if the given job status is an active (non-terminal) state.
 */
export function isJobActive(status: JobStatus): boolean {
  return !isJobTerminal(status);
}

/**
 * A single milestone within a milestone-based escrow job.
 * Mirrors the Rust `Milestone` contracttype struct in `agentic-commerce`.
 */
export interface Milestone {
  /** Zero-based position within the job's milestone sequence. */
  index: number;
  /** Allocated amount for this milestone in smallest token units. */
  amount: bigint;
  /** Human-readable description of this milestone's deliverable. */
  description: string;
  /** Submitted deliverable URI (empty string until submitted). */
  deliverable: string;
  /** Whether the evaluator has approved this milestone. */
  approved: boolean;
}

/** Input shape for creating a milestone job (pre-normalisation). */
export interface MilestoneInput {
  amount: bigint;
  description: string;
}

// ---------------------------------------------------------------------------
// #706 — SHA-256 deliverable content hash verification
// ---------------------------------------------------------------------------

/**
 * A 32-byte SHA-256 content hash, as committed on-chain via `BytesN<32>`.
 *
 * Accepts either the raw 32-byte buffer (`Uint8Array`) or a 64-character
 * lowercase/uppercase hex string. Use {@link normalizeDeliverableHash} to
 * convert a hex string into the canonical `Uint8Array` form before passing
 * it to `submit()`.
 *
 * @example
 * ```ts
 * const hash: DeliverableHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
 * ```
 */
export type DeliverableHash = Uint8Array | string;

/**
 * Optional assertion passed to `complete()` so the evaluator can attest that
 * the content they actually evaluated matches the hash committed at
 * `submit()` time (#706).
 *
 * When provided, the contract compares `expectedHash` against the stored
 * `deliverable_hash` and rejects the call with a mismatch error if they
 * differ. Omit it to complete without an integrity assertion.
 *
 * @example
 * ```ts
 * await commerce.complete(evaluatorKeypair, jobId, {
 *   expectedHash: sha256(deliverableBuffer),
 * });
 * ```
 */
export interface CompleteOptions {
  /**
   * The SHA-256 hash the evaluator asserts matches the submitted deliverable.
   * Must equal the on-chain `deliverable_hash` or the transaction reverts.
   */
  expectedHash?: DeliverableHash;
}

/**
 * Normalise a {@link DeliverableHash} into the canonical 32-byte
 * `Uint8Array` expected by the contract's `BytesN<32>` parameter.
 *
 * - `Uint8Array` input is validated for length and returned as-is.
 * - Hex string input (with or without a leading `0x`) is decoded.
 *
 * @throws {Error} If the input is not exactly 32 bytes / 64 hex characters.
 */
export function normalizeDeliverableHash(hash: DeliverableHash): Uint8Array {
  if (hash instanceof Uint8Array) {
    if (hash.length !== 32) {
      throw new Error(
        `deliverable hash must be exactly 32 bytes, received ${hash.length}`,
      );
    }
    return hash;
  }

  const hex = hash.startsWith("0x") ? hash.slice(2) : hash;
  if (hex.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(
      "deliverable hash must be a 64-character hex string or a 32-byte Uint8Array",
    );
  }

  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// #954 — Payment receipt returned from marcFetch
// ---------------------------------------------------------------------------

/**
 * A record of the on-chain payment made to satisfy a 402 challenge during
 * {@link marcFetch} (#954).
 *
 * The fields mirror the ledger data of the settlement transaction so callers
 * can persist an auditable record of what was paid, to whom, and in which
 * ledger it was confirmed.
 *
 * @example
 * ```ts
 * const { response, receipt } = await marcFetch(url, { returnReceipt: true });
 * console.log(`paid ${receipt.amount} of ${receipt.token} to ${receipt.payTo}`);
 * ```
 */
export interface PaymentReceipt {
  /** Hash of the settlement transaction that carried the payment. */
  txHash: string;
  /** Amount paid, in the smallest unit of {@link token}. */
  amount: bigint;
  /** Token (SAC) contract address the payment was denominated in. */
  token: Address;
  /** Recipient address the payment was sent to. */
  payTo: Address;
  /** Ledger sequence number in which the payment was confirmed. */
  ledger: number;
}

/**
 * Result returned by {@link marcFetch} when receipt reporting is enabled
 * (`returnReceipt: true`) (#954).
 *
 * When receipt reporting is not requested, `marcFetch` resolves to the plain
 * `Response` for backward compatibility.
 */
export interface MarcFetchResult {
  /** The upstream HTTP response, unmodified. */
  response: Response;
  /** The on-chain payment receipt for the 402 settlement. */
  receipt: PaymentReceipt;
}

// ---------------------------------------------------------------------------
// #955 — Budget guard for marcFetch
// ---------------------------------------------------------------------------

/**
 * Information passed to the {@link BudgetOptions.onBudgetExceeded} hook when a
 * {@link marcFetch} call is rejected by the budget guard (#955).
 */
export interface BudgetExceededInfo {
  /** Which limit was breached. */
  limit: "maxPerRequest" | "maxPerWindow";
  /** The configured limit value, in smallest token units. */
  limitValue: bigint;
  /** The amount that would have been spent, in smallest token units. */
  attemptedAmount: bigint;
  /** Total amount already spent within the current rolling window. */
  spentInWindow: bigint;
  /** Length of the rolling window in milliseconds. */
  windowMs: number;
  /** The URL that triggered the guard. */
  url: string;
}

/**
 * Budget guard options for {@link marcFetch} (#955).
 *
 * Protects autonomous agents from overpaying or being drained by a malicious
 * API that keeps issuing 402 challenges.
 *
 * ### Default limits
 * - `maxPerRequest`: `1_000_000n` (1 USDC at 6 decimals)
 * - `maxPerWindow`: `10_000_000n` (10 USDC at 6 decimals)
 * - `windowMs`: `3_600_000` (1 hour)
 *
 * When a limit is exceeded, `marcFetch` throws a `BudgetExceeded` error and,
 * if provided, invokes {@link onBudgetExceeded} first.
 */
export interface BudgetOptions {
  /** Maximum amount allowed for a single request, in smallest token units. */
  maxPerRequest?: bigint;
  /** Maximum cumulative amount allowed within the rolling window, in smallest token units. */
  maxPerWindow?: bigint;
  /** Length of the rolling window in milliseconds. Defaults to 1 hour. */
  windowMs?: number;
  /** Optional hook invoked just before a `BudgetExceeded` error is thrown. */
  onBudgetExceeded?: (info: BudgetExceededInfo) => void;
}

// ---------------------------------------------------------------------------
// #1108 — Standardized typed pagination cursors
// ---------------------------------------------------------------------------

/**
 * An opaque pagination cursor returned by list operations (#1108).
 *
 * Cursors are opaque to callers: treat them as an uninterpreted token and
 * pass them back verbatim via {@link PaginationOptions.cursor}. The encoding
 * is an implementation detail and may change between SDK versions.
 *
 * ### Expected behaviour
 * - A cursor returned by one list operation is only valid for that same
 *   operation and filter set; reusing it elsewhere is rejected.
 * - Cursors are single-use snapshots: they identify a position in the result
 *   set, not an offset, so concurrent inserts do not cause skipped or
 *   duplicated items.
 * - Malformed, truncated, or expired cursors are rejected with an error
 *   before any RPC call is made (see {@link assertValidCursor}).
 *
 * ### Authorization rules
 * - Public read endpoints (e.g. `listAgents`) accept cursors from any caller.
 * - Authenticated list endpoints (e.g. a caller's own jobs) require the same
 *   credentials as the initial page; a cursor never grants access to items
 *   the caller could not otherwise read.
 */
export type Cursor = string;

/**
 * Validate a {@link Cursor} before sending it to the network (#1108).
 *
 * @param cursor - The cursor to validate, or `undefined`/`null` for the first page.
 * @throws {Error} If the cursor is not a non-empty, well-formed opaque token.
 */
export function assertValidCursor(cursor: Cursor | null | undefined): void {
  if (cursor === null || cursor === undefined) return;
  if (typeof cursor !== "string" || cursor.length === 0) {
    throw new Error("invalid pagination cursor: cursor must be a non-empty string");
  }
  if (cursor.length > 512 || !/^[A-Za-z0-9_\-.:=+/]+$/.test(cursor)) {
    throw new Error("invalid pagination cursor: malformed or oversized cursor");
  }
}

/**
 * Options accepted by every paginated list operation (#1108).
 */
export interface PaginationOptions {
  /**
   * Cursor from a previous page's {@link PageResult.nextCursor}.
   * Omit (or pass `null`) to request the first page.
   */
  cursor?: Cursor | null;
  /**
   * Maximum number of items to return in this page. Must be a positive
   * integer; implementations clamp values above their server-side maximum.
   */
  limit?: number;
}

/**
 * A single page of results returned by a paginated list operation (#1108).
 *
 * ### Expected behaviour
 * - `items` may be empty even when `hasMore` is `true` (e.g. a page of
 *   filtered-out records); callers should continue while `hasMore` is true.
 * - On the last page, `nextCursor` is `null` and `hasMore` is `false`.
 * - `hasMore` is always consistent with `nextCursor !== null`.
 *
 * ### Authorization rules
 * - Items are filtered by the caller's authorization scope before paging;
 *   `hasMore` never leaks the existence of items the caller cannot read.
 */
export interface PageResult<T> {
  /** The items in this page, in the operation's defined order. */
  items: T[];
  /** Cursor for the next page, or `null` when this is the last page. */
  nextCursor: Cursor | null;
  /** `true` if more pages are available; `false` on the last page. */
  hasMore: boolean;
}

// ---------------------------------------------------------------------------
// #1109 — Transaction resource-budget estimator
// ---------------------------------------------------------------------------

/**
 * Estimated resource consumption for a simulated transaction (#1109).
 *
 * Values are derived from Soroban simulation and inflated by the configured
 * safety margin so callers can budget fees and detect transactions that
 * would exceed network limits before submitting.
 */
export interface ResourceBudget {
  /** Estimated CPU instructions. */
  cpuInstructions: bigint;
  /** Estimated memory in bytes. */
  memoryBytes: bigint;
  /** Estimated minimum resource fee in stroops. */
  minResourceFee: bigint;
  /** Estimated total fee (inclusion + resource) in stroops. */
  totalFee: bigint;
  /** Safety margin applied, as a fraction (e.g. `0.2` for +20%). */
  safetyMargin: number;
  /** `true` if the estimate exceeds the network's per-transaction limits. */
  exceedsLimits: boolean;
}

/**
 * Options for the resource-budget estimator (#1109).
 *
 * ### Expected behaviour
 * - `safetyMargin` is clamped to `[0, 1]`; values outside the bounds throw.
 * - A margin of `0` returns raw simulation values (useful for tests).
 * - Estimation never submits a transaction; it only simulates.
 *
 * ### Authorization rules
 * - Simulation is read-only and requires no signing authority; however the
 *   simulated source account must exist and be authorized for any
 *   auth-required contract calls, otherwise estimation fails early.
 */
export interface ResourceBudgetOptions {
  /** Fractional safety margin applied to estimates. Defaults to `0.2`. Must be within `[0, 1]`. */
  safetyMargin?: number;
  /** Optional hard cap on total fee in stroops; estimates above it set `exceedsLimits`. */
  maxFee?: bigint;
}

// ---------------------------------------------------------------------------
// #1110 — Signer capability discovery
// ---------------------------------------------------------------------------

/**
 * Signing features a signer may or may not support (#1110).
 *
 * Used to fail early when a flow requires a feature the configured signer
 * cannot provide, instead of failing mid-transaction.
 */
export type SigningFeature =
  | "ed25519"
  | "webauthn"
  | "delegate"
  | "feeBump"
  | "multiSig"
  | "hardware";

/**
 * Capabilities advertised by a signer implementation (#1110).
 *
 * ### Expected behaviour
 * - `features` lists every {@link SigningFeature} the signer supports.
 * - `canSign` is `false` for read-only or watch-only signers.
 * - Flows requiring an unsupported feature throw before building a
 *   transaction.
 *
 * ### Authorization rules
 * - Capability discovery is local and never exposes private key material.
 * - A signer must not claim a feature it cannot actually perform; the SDK
 *   treats advertised capabilities as authoritative for early failure.
 */
export interface SignerCapabilities {
  /** Human-readable signer kind (e.g. `"keypair"`, `"passkey"`, `"hardware"`). */
  kind: string;
  /** Features this signer supports. */
  features: SigningFeature[];
  /** `true` if the signer can produce signatures. */
  canSign: boolean;
  /** Optional Stellar address this signer signs for, when known. */
  address?: Address;
}

// ---------------------------------------------------------------------------
// #1111 — Custom RPC headers and middleware
// ---------------------------------------------------------------------------

/**
 * A map of custom HTTP headers to attach to Soroban RPC requests (#1111).
 *
 * Header names are matched case-insensitively. Sensitive headers are
 * rejected unless {@link MarcConfig.allowSensitiveHeaderOverride} is `true`.
 */
export type RpcHeaderMap = Record<string, string>;

/**
 * Context passed to RPC request middleware before the request is sent (#1111).
 */
export interface RpcRequestContext {
  /** The RPC endpoint URL the request will be sent to. */
  url: string;
  /** The JSON-RPC method name (e.g. `"simulateTransaction"`). */
  method: string;
  /** Mutable header map for this request. */
  headers: RpcHeaderMap;
  /** The JSON-RPC request body. */
  body: unknown;
}

/**
 * Context passed to RPC response middleware after a response is received (#1111).
 */
export interface RpcResponseContext {
  /** The RPC endpoint URL that produced the response. */
  url: string;
  /** The JSON-RPC method name that was called. */
  method: string;
  /** HTTP status code of the response. */
  status: number;
  /** Parsed response body, when available. */
  body: unknown;
}

/**
 * Middleware invoked around every Soroban RPC call (#1111).
 *
 * `onRequest` runs before the request is sent (in registration order);
 * `onResponse` runs after a response is received (in reverse order).
 * Middleware may add headers or observe responses, but must not redirect
 * requests to hosts outside the configured RPC endpoints.
 */
export interface RpcMiddleware {
  /** Called before the request is sent. May mutate `ctx.headers`. */
  onRequest?: (ctx: RpcRequestContext) => void | Promise<void>;
  /** Called after a response is received. */
  onResponse?: (ctx: RpcResponseContext) => void | Promise<void>;
}
