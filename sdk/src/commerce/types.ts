/**
 * Shared types for the agentic-commerce SDK module.
 *
 * Split from commerce.ts (#871) to keep each module under 400 lines.
 * Everything here is re-exported from commerce/index.ts so the public
 * API is unchanged.
 */

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

/**
 * Standardized pagination options accepted by every SDK list operation.
 *
 * Cursors are opaque, base64url-encoded strings produced by a previous
 * {@link PageResult.nextCursor}. Passing a malformed cursor throws an
 * `Error` before any RPC call is made.
 */
export interface PaginationOptions {
  /** Opaque cursor returned as `nextCursor` by a previous page. */
  cursor?: string;
  /** Maximum number of items to return. Defaults to 20, clamped to 100. */
  limit?: number;
}

/**
 * Standardized page result returned by every SDK list operation.
 *
 * `nextCursor` is `undefined` when there are no further pages.
 */
export interface PageResult<T> {
  /** The items in this page, ordered deterministically. */
  items: T[];
  /** Cursor to pass to the next call, or `undefined` when exhausted. */
  nextCursor?: string;
  /** Whether more items exist beyond this page. */
  hasMore: boolean;
}

/** Maximum page size accepted by list operations. */
export const MAX_PAGE_LIMIT = 100;

/** Default page size used by list operations. */
export const DEFAULT_PAGE_LIMIT = 20;

// ---------------------------------------------------------------------------
// Simulation / invocation metadata
// ---------------------------------------------------------------------------

/**
 * Result of a simulation-only dry run of a write operation.
 *
 * Returned by every method on `CommerceClient.simulate`. Nothing is
 * submitted to the network and no funded signer is required.
 */
export interface SimulationResult<T = unknown> {
  /** The decoded return value the contract would produce. */
  result: T;
  /** Total resource fee (inclusion fee + resource fee) in stroops. */
  resourceFee: bigint;
  /** Inclusion (base) fee portion in stroops. */
  inclusionFee: bigint;
  /** Contract events the invocation would emit, decoded to native values. */
  events: Array<{ contractId?: string; topics: unknown[]; value: unknown }>;
  /** The base64-encoded, simulated (unsigned) transaction envelope. */
  transactionXdr: string;
}

/**
 * Detailed metadata about a submitted invocation (#1114).
 *
 * Returned only when a write method is called with `returnMetadata: true`.
 */
export interface InvocationMetadata {
  /** The transaction hash of the confirmed invocation. */
  transactionHash: string;
  /** The ledger sequence in which the transaction was included, when known. */
  ledger?: number;
  /** The base64-encoded XDR envelope of the submitted transaction, when known. */
  transactionXdr?: string;
}

/**
 * Opt-in result wrapper returned by write methods when `returnMetadata: true`.
 *
 * The `result` field matches the method's default return value; `metadata`
 * carries the transaction hash, ledger and XDR details (#1114).
 */
export interface InvocationResult<T> {
  result: T;
  metadata: InvocationMetadata;
}

/** Options accepted by write methods that support opt-in invocation metadata. */
export interface InvocationOptions {
  /**
   * When `true`, the method resolves to `{ result, metadata }` instead of the
   * bare result. Defaults to `false`, preserving existing return types.
   */
  returnMetadata?: boolean;
}

/**
 * Options accepted by `CommerceClient.submitIdempotent` (#1112).
 */
export interface IdempotentSubmitOptions extends InvocationOptions {
  /** Polling timeout in milliseconds. Defaults to the client configuration. */
  timeoutMs?: number;
  /** Polling interval in milliseconds. Defaults to 1000. */
  pollIntervalMs?: number;
}

/**
 * Result of an idempotent submission (#1112).
 *
 * `deduplicated` is `true` when the same signed XDR had already been submitted
 * by this client instance and the original hash was returned without
 * resubmitting.
 */
export interface IdempotentSubmitResult {
  transactionHash: string;
  deduplicated: boolean;
  metadata?: InvocationMetadata;
}

// ---------------------------------------------------------------------------
// Resource budget
// ---------------------------------------------------------------------------

/**
 * Options accepted by `CommerceClient.estimateResourceBudget`.
 */
export interface ResourceBudgetOptions {
  /**
   * Safety margin applied on top of the simulated resource fee, expressed as a
   * fraction (e.g. `0.1` = +10%). Must be >= 0 and <= 1. Defaults to `0.1`.
   */
  safetyMargin?: number;
}

/**
 * Resource-budget estimate for a transaction, derived from simulation.
 */
export interface ResourceBudgetEstimate {
  /** Simulated resource fee in stroops. */
  resourceFee: bigint;
  /** Simulated inclusion (base) fee in stroops. */
  inclusionFee: bigint;
  /** Simulated total fee (inclusion + resource) in stroops. */
  totalFee: bigint;
  /** Safety margin fraction applied (0–1). */
  safetyMargin: number;
  /** Recommended fee budget in stroops, including the safety margin. */
  recommendedFee: bigint;
  /** The base64-encoded simulated (unsigned) transaction envelope. */
  transactionXdr: string;
}
