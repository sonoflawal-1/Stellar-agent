/**
 * Job-related types and interfaces for the agentic-commerce SDK module.
 *
 * Split from commerce.ts (#871) to keep each module under 400 lines.
 * Everything here is re-exported from commerce/index.ts so the public
 * API is unchanged.
 */

// ---------------------------------------------------------------------------
// Job lifecycle events and options
// ---------------------------------------------------------------------------

/** Options accepted by `CommerceClient.watchJob`. */
export interface WatchJobOptions {
  /** Aborts the iterator and closes the underlying event source. */
  signal?: AbortSignal;
  /** Polling interval in milliseconds. Defaults to the client configuration. */
  pollIntervalMs?: number;
}

/** A single parsed job event yielded by `CommerceClient.watchJob`. */
export interface JobEvent {
  /** The job ID the event relates to. */
  jobId: bigint;
  /** The event name (e.g. `job_created`, `job_completed`). */
  type: string;
  /** The decoded event payload. */
  data: Record<string, unknown>;
  /** Ledger sequence in which the event was emitted, when known. */
  ledger?: number;
}

// ---------------------------------------------------------------------------
// Batch job creation
// ---------------------------------------------------------------------------

/**
 * A single job definition for `CommerceClient.batchCreateJobs`.
 *
 * Mirrors the on-chain `JobRequest` struct consumed by the contract's
 * `batch_create_jobs` entry point.
 */
export interface JobRequest {
  /** The service provider's Stellar address (G...). */
  provider: string;
  /** The evaluator's Stellar address (G...). */
  evaluator: string;
  /** The token contract address (C...) used for payment. */
  token: string;
  /** The escrow amount in the token's smallest unit. Must be > 0 and fit in an i128. */
  budget: bigint;
  /** Human-readable description of the work to be done. */
  description: string;
}

/** Event emitted when multiple jobs are created atomically. */
export interface BatchJobsCreatedEvent {
  /** The on-chain batch identifier. */
  batchId: bigint;
  /** The job IDs created in this batch, in order. */
  jobIds: bigint[];
  /** The client's Stellar address. */
  client: string;
  /** The total budget across all jobs in this batch. */
  budget: bigint;
}

/** Maximum number of jobs accepted by a single `batch_create_jobs` invocation. */
export const MAX_BATCH_JOBS = 10;

// ---------------------------------------------------------------------------
// Multi-evaluator jobs
// ---------------------------------------------------------------------------

/** Approval progress for a multi-evaluator job. */
export interface EvaluatorProgress {
  evaluators: string[];
  threshold: number;
  approvals: number;
}
