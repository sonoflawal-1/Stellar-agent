/**
 * Custom error classes and Soroban error-code mapping helpers for the MARC SDK.
 *
 * Implements typed error handling for failed contract invocations, simulation
 * failures, and RPC timeouts (#547).
 */

/** Known contract error codes across MARC Soroban contracts. */
export const KnownContractErrorCode = {
  // agentic-commerce error codes
  SelfEscrow: 1,
  InvalidParties: 2,
  ContractPaused: 3,
  // agent-identity error codes
  AgentNotFound: 1,
  AlreadyRegistered: 2,
} as const;

/** A single decoded contract error variant. */
export interface ContractErrorEntry {
  /** The variant name as declared in the contract `Error` enum. */
  readonly name: string;
  /** Human-readable explanation of the variant. */
  readonly message: string;
}

/**
 * Generated map of every variant of every MARC contract `Error` enum,
 * keyed by contract name and then by numeric error code.
 *
 * This must stay in sync with the on-chain enums; `errors.test.ts` fails on drift.
 */
export const CONTRACT_ERRORS: Record<string, Record<number, ContractErrorEntry>> = {
  "agentic-commerce": {
    1: { name: "SelfEscrow", message: "client cannot escrow funds to themselves" },
    2: {
      name: "InvalidParties",
      message: "provider and evaluator cannot be the same address",
    },
    3: {
      name: "ContractPaused",
      message: "contract is paused; state-changing operations are disabled",
    },
    4: { name: "JobNotFound", message: "no job found with the specified ID" },
    5: { name: "JobNotOpen", message: "job is not open for applications" },
    6: { name: "Unauthorized", message: "caller is not authorized for this action" },
    7: { name: "InvalidState", message: "job is not in a valid state for this action" },
    8: { name: "DeadlinePassed", message: "the job deadline has already passed" },
    9: { name: "DeadlineNotPassed", message: "the job deadline has not yet passed" },
    10: { name: "InvalidAmount", message: "amount is invalid or out of range" },
    11: { name: "InsufficientEscrow", message: "escrow balance is insufficient" },
    12: { name: "AlreadyApplied", message: "agent has already applied to this job" },
    13: { name: "NotApplied", message: "agent has not applied to this job" },
    14: { name: "SlippageExceeded", message: "slippage tolerance was exceeded" },
  },
  "agent-identity": {
    1: { name: "AgentNotFound", message: "no agent found with the specified ID" },
    2: { name: "AlreadyRegistered", message: "address is already registered to an agent" },
    3: { name: "Unauthorized", message: "caller is not authorized for this action" },
    4: { name: "InvalidMetadata", message: "agent metadata is invalid" },
    5: { name: "AgentInactive", message: "agent is inactive" },
    6: { name: "InvalidAddress", message: "address is invalid" },
    7: { name: "DuplicateAgent", message: "an agent with this identity already exists" },
    8: { name: "InvalidUri", message: "URI is malformed or unsupported" },
  },
};

/** Human-readable explanation mapping for agentic-commerce error codes. */
export const COMMERCE_ERROR_MESSAGES: Record<number, string> = {
  1: "SelfEscrow: client cannot escrow funds to themselves",
  2: "InvalidParties: provider and evaluator cannot be the same address",
  3: "ContractPaused: contract is paused; state-changing operations are disabled",
};

/** Human-readable explanation mapping for agent-identity error codes. */
export const IDENTITY_ERROR_MESSAGES: Record<number, string> = {
  1: "AgentNotFound: no agent found with the specified ID",
  2: "AlreadyRegistered: address is already registered to an agent",
};

/** Default mapping of known contract error codes to descriptive error messages. */
export const KNOWN_CONTRACT_ERRORS: Record<number, string> = {
  1: "SelfEscrow: client cannot escrow funds to themselves",
  2: "InvalidParties: provider and evaluator cannot be the same address",
  3: "ContractPaused: contract is paused; state-changing operations are disabled",
};

/**
 * Thrown when a contract invocation or simulation fails with an on-chain Soroban contract error.
 *
 * Provides typed access to the contract error code, contract address, and human-readable explanation.
 */
export class ContractError extends Error {
  /** The on-chain numeric error code (e.g. 1 for SelfEscrow, 2 for InvalidParties). */
  readonly code: number;
  /** The Stellar contract address that emitted or triggered the error. */
  readonly contract: string;
  /** Human-readable explanation of why the contract call was rejected. */
  readonly explanation: string;

  constructor(code: number, contract: string, explanation?: string) {
    const resolvedExplanation =
      explanation || KNOWN_CONTRACT_ERRORS[code] || `Contract error code #${code}`;
    super(`Contract error #${code} on ${contract}: ${resolvedExplanation}`);
    this.name = "ContractError";
    this.code = code;
    this.contract = contract;
    this.explanation = resolvedExplanation;
    Object.setPrototypeOf(this, ContractError.prototype);
  }
}

/**
 * Thrown when a contract invocation or simulation fails with a decoded on-chain
 * Soroban contract error (#948).
 *
 * Unlike {@link ContractError}, this carries the decoded variant `name` from
 * {@link CONTRACT_ERRORS} and the originating contract name.
 */
export class BearContractError extends Error {
  /** The on-chain numeric error code (e.g. 1 for SelfEscrow). */
  readonly code: number;
  /** The decoded variant name (e.g. "SelfEscrow"), or `UnknownError` if unmapped. */
  readonly name: string;
  /** The contract name the error originated from (e.g. "agentic-commerce"). */
  readonly contract: string;

  constructor(code: number, contract: string, message?: string) {
    const entry = CONTRACT_ERRORS[contract]?.[code];
    const variantName = entry?.name ?? "UnknownError";
    const explanation = entry?.message ?? `unknown contract error code #${code}`;
    super(message || `Contract error ${variantName} (#${code}) on ${contract}: ${explanation}`);
    this.name = variantName;
    this.code = code;
    this.contract = contract;
    Object.setPrototypeOf(this, BearContractError.prototype);
  }

  /**
   * Extract a contract error code from a raw error/message string.
   *
   * @returns The integer error code if found, or `null`.
   */
  static parseCode(message: string): number | null {
    return extractContractErrorCode(message);
  }
}

/**
 * Convert a raw simulation or transaction error into a {@link BearContractError}
 * when it carries a decodable `Error(Contract, #n)` code (#948).
 *
 * Non-contract errors are returned unchanged.
 *
 * @param err - The raw error thrown by the SDK or Soroban RPC.
 * @param contract - The contract name used to decode the variant (e.g. "agentic-commerce").
 */
export function wrapContractError(err: unknown, contract: string): unknown {
  if (err instanceof BearContractError) return err;
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : "";
  const code = extractContractErrorCode(raw);
  if (code === null) return err;
  return new BearContractError(code, contract);
}

/**
 * Thrown when a Soroban transaction simulation fails.
 *
 * Includes the raw simulation response from the Soroban RPC server and the transaction XDR.
 */
export class SimulationError extends Error {
  /** Raw simulation response from Soroban RPC. */
  readonly rawResponse: unknown;
  /** Transaction XDR string that was simulated. */
  readonly xdr?: string;

  constructor(message: string, rawResponse: unknown, xdr?: string) {
    super(`Simulation error: ${message}`);
    this.name = "SimulationError";
    this.rawResponse = rawResponse;
    this.xdr = xdr;
    Object.setPrototypeOf(this, SimulationError.prototype);
  }
}

/**
 * Thrown when transaction submission or polling exceeds the timeout threshold.
 *
 * Includes the transaction hash and the duration waited in milliseconds.
 */
export class TransactionTimeoutError extends Error {
  /** The transaction hash that timed out. */
  readonly txHash: string;
  /** Elapsed time before timeout in milliseconds. */
  readonly durationMs: number;

  constructor(txHash: string, durationMs: number, message?: string) {
    const msg = message || `Transaction ${txHash} timed out after ${durationMs}ms`;
    super(msg);
    this.name = "TransactionTimeoutError";
    this.txHash = txHash;
    this.durationMs = durationMs;
    Object.setPrototypeOf(this, TransactionTimeoutError.prototype);
  }
}

/**
 * Thrown when `marcFetch` exhausts all retries after an HTTP 402 payment
 * challenge without the payment settling in time (#651).
 *
 * Includes the request URL, the number of attempts made, and the total
 * elapsed time spent waiting for settlement.
 */
export class MarcPaymentTimeoutError extends Error {
  /** The request URL that kept returning HTTP 402. */
  readonly url: string;
  /** Total number of attempts made (initial request plus retries). */
  readonly attempts: number;
  /** Total elapsed time spent retrying in milliseconds. */
  readonly durationMs: number;

  constructor(url: string, attempts: number, durationMs: number, message?: string) {
    const msg =
      message ||
      `Payment for ${url} did not settle after ${attempts} attempt(s) (${durationMs}ms)`;
    super(msg);
    this.name = "MarcPaymentTimeoutError";
    this.url = url;
    this.attempts = attempts;
    this.durationMs = durationMs;
    Object.setPrototypeOf(this, MarcPaymentTimeoutError.prototype);
  }
}

/**
 * Thrown when a `marcFetch` request would exceed a configured spending budget
 * guard (`maxPerRequest` or rolling `maxPerWindow`) (#955).
 *
 * The request is aborted before any funds are sent.
 */
export class BudgetExceededError extends Error {
  /** Which budget limit was exceeded. */
  readonly limitType: "perRequest" | "perWindow";
  /** The configured limit that was exceeded (in stroops). */
  readonly limit: number;
  /** The amount that would have been spent (in stroops). */
  readonly attempted: number;
  /** Rolling window size in milliseconds (only set for `perWindow`). */
  readonly windowMs?: number;
  /** The request URL that triggered the budget check. */
  readonly url: string;

  constructor(
    limitType: "perRequest" | "perWindow",
    limit: number,
    attempted: number,
    url: string,
    windowMs?: number,
    message?: string,
  ) {
    const msg =
      message ||
      (limitType === "perRequest"
        ? `Payment of ${attempted} for ${url} exceeds maxPerRequest limit of ${limit}`
        : `Payment of ${attempted} for ${url} would exceed maxPerWindow limit of ${limit} over ${windowMs}ms`);
    super(msg);
    this.name = "BudgetExceededError";
    this.limitType = limitType;
    this.limit = limit;
    this.attempted = attempted;
    this.windowMs = windowMs;
    this.url = url;
    Object.setPrototypeOf(this, BudgetExceededError.prototype);
  }
}

/**
 * Thrown when the payment server rejects a submitted payment proof (#953).
 *
 * No retry is attempted; the server explicitly refused the proof.
 */
export class PaymentRejectedError extends Error {
  /** The request URL whose payment proof was rejected. */
  readonly url: string;
  /** Human-readable reason supplied by the server (or a default). */
  readonly reason: string;
  /** HTTP status code returned by the server, if available. */
  readonly status?: number;

  constructor(url: string, reason: string, status?: number, message?: string) {
    const msg = message || `Payment proof for ${url} was rejected: ${reason}`;
    super(msg);
    this.name = "PaymentRejectedError";
    this.url = url;
    this.reason = reason;
    this.status = status;
    Object.setPrototypeOf(this, PaymentRejectedError.prototype);
  }
}

/**
 * Thrown when the payer account does not hold enough funds to satisfy a
 * payment challenge (#953).
 *
 * No funds are sent when this error is raised.
 */
export class InsufficientFundsError extends Error {
  /** The request URL that required payment. */
  readonly url: string;
  /** The amount required by the challenge (in stroops). */
  readonly required: number;
  /** The amount available on the payer account (in stroops). */
  readonly available: number;

  constructor(url: string, required: number, available: number, message?: string) {
    const msg =
      message ||
      `Insufficient funds for ${url}: required ${required}, available ${available}`;
    super(msg);
    this.name = "InsufficientFundsError";
    this.url = url;
    this.required = required;
    this.available = available;
    Object.setPrototypeOf(this, InsufficientFundsError.prototype);
  }
}

/**
 * Thrown when a submitted payment transaction does not reach a terminal state
 * within the configured timeout (#953).
 *
 * Distinct from {@link MarcPaymentTimeoutError}, which covers exhausting all
 * 402 retry attempts; this covers a single pending transaction timing out.
 */
export class PaymentPendingTimeoutError extends Error {
  /** The request URL that required payment. */
  readonly url: string;
  /** The transaction hash that remained pending. */
  readonly txHash: string;
  /** Elapsed time before timeout in milliseconds. */
  readonly durationMs: number;

  constructor(url: string, txHash: string, durationMs: number, message?: string) {
    const msg =
      message ||
      `Payment transaction ${txHash} for ${url} still pending after ${durationMs}ms`;
    super(msg);
    this.name = "PaymentPendingTimeoutError";
    this.url = url;
    this.txHash = txHash;
    this.durationMs = durationMs;
    Object.setPrototypeOf(this, PaymentPendingTimeoutError.prototype);
  }
}

/** Known structured API error codes returned by the MARC dashboard/API (#967). */
export const MarcApiErrorCode = {
  BadRequest: "BAD_REQUEST",
  Unauthorized: "UNAUTHORIZED",
  Forbidden: "FORBIDDEN",
  NotFound: "NOT_FOUND",
  Conflict: "CONFLICT",
  ValidationFailed: "VALIDATION_FAILED",
  RateLimited: "RATE_LIMITED",
  PaymentRequired: "PAYMENT_REQUIRED",
  InternalError: "INTERNAL_ERROR",
  ServiceUnavailable: "SERVICE_UNAVAILABLE",
} as const;

/** A known structured API error code value. */
export type MarcApiErrorCodeValue =
  (typeof MarcApiErrorCode)[keyof typeof MarcApiErrorCode];

/** Structured error envelope returned by all `/api` routes (#967). */
export interface MarcApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
}

/** Parsed representation of a structured API error. */
export interface MarcApiErrorDetails {
  /** Machine-readable error code (e.g. `NOT_FOUND`). */
  code: string;
  /** Human-readable error message. */
  message: string;
  /** Correlation ID for the failed request, when supplied by the server. */
  requestId?: string;
}

/**
 * Thrown when a MARC dashboard/API request fails with a structured error
 * envelope `{ error: { code, message, requestId } }` (#967).
 *
 * Falls back to legacy ad-hoc error shapes (`{ error: "..." }`,
 * `{ message: "..." }`, or a plain string body) so older servers remain
 * compatible.
 */
export class MarcApiError extends Error {
  /** Machine-readable error code (e.g. `NOT_FOUND`). */
  readonly code: string;
  /** Correlation ID for the failed request, when supplied by the server. */
  readonly requestId?: string;
  /** HTTP status code returned by the server, if available. */
  readonly status?: number;
  /** Raw parsed response body, if available. */
  readonly body?: unknown;

  constructor(
    code: string,
    message: string,
    options: { requestId?: string; status?: number; body?: unknown } = {},
  ) {
    super(message);
    this.name = "MarcApiError";
    this.code = code;
    this.requestId = options.requestId;
    this.status = options.status;
    this.body = options.body;
    Object.setPrototypeOf(this, MarcApiError.prototype);
  }

  /**
   * Parse an API error response body into a {@link MarcApiError}.
   *
   * Accepts the structured envelope `{ error: { code, message, requestId } }`
   * and legacy shapes (`{ error: "msg" }`, `{ message: "msg" }`, plain string).
   *
   * @param body - The parsed (or raw string) response body.
   * @param status - Optional HTTP status code for context.
   */
  static fromResponse(body: unknown, status?: number): MarcApiError {
    const details = MarcApiError.parse(body);
    return new MarcApiError(details.code, details.message, {
      requestId: details.requestId,
      status,
      body,
    });
  }

  /**
   * Extract structured error details from a response body, tolerating legacy
   * shapes. Never throws.
   */
  static parse(body: unknown): MarcApiErrorDetails {
    const fallbackCode =
      typeof status === "number" ? `HTTP_${status}` : "UNKNOWN_ERROR";

    if (typeof body === "string") {
      const trimmed = body.trim();
      if (trimmed.startsWith("{")) {
        try {
          return MarcApiError.parse(JSON.parse(trimmed));
        } catch {
          // fall through to plain-string handling
        }
      }
      return { code: fallbackCode, message: trimmed || "Request failed" };
    }

    if (body && typeof body === "object") {
      const record = body as Record<string, unknown>;
      const err = record.error;

      // Structured envelope: { error: { code, message, requestId } }
      if (err && typeof err === "object") {
        const inner = err as Record<string, unknown>;
        const code =
          typeof inner.code === "string" && inner.code
            ? inner.code
            : fallbackCode;
        const message =
          typeof inner.message === "string" && inner.message
            ? inner.message
            : "Request failed";
        const requestId =
          typeof inner.requestId === "string" ? inner.requestId : undefined;
        return { code, message, requestId };
      }

      // Legacy: { error: "message" }
      if (typeof err === "string" && err) {
        return { code: fallbackCode, message: err };
      }

      // Legacy: { message: "message" }
      if (typeof record.message === "string" && record.message) {
        return { code: fallbackCode, message: record.message };
      }
    }

    return { code: fallbackCode, message: "Request failed" };
  }
}

/**
 * Thrown when a 402 payment challenge fails client-side allowlist validation
 * (#956): the requested `payTo`, `asset`, or `amount` is not permitted by the
 * configured `allowedPayees` / `allowedAssets` / `maxAmount` policy.
 *
 * The challenge is rejected before any payment is constructed or submitted, so
 * no network payment is made.
 */
export class ChallengeRejectedError extends Error {
  /** The request URL whose 402 challenge was rejected. */
  readonly url: string;
  /** Which challenge field failed validation. */
  readonly field: "payTo" | "asset" | "amount";
  /** The value supplied by the (untrusted) server challenge. */
  readonly value: string;
  /** Human-readable reason for the rejection. */
  readonly reason: string;

  constructor(
    url: string,
    field: "payTo" | "asset" | "amount",
    value: string,
    reason: string,
    message?: string,
  ) {
    const msg =
      message ||
      `402 challenge for ${url} rejected: ${field} "${value}" is not allowed (${reason})`;
    super(msg);
    this.name = "ChallengeRejectedError";
    this.url = url;
    this.field = field;
    this.value = value;
    this.reason = reason;
    Object.setPrototypeOf(this, ChallengeRejectedError.prototype);
  }
}

/**
 * Extract an on-chain Soroban contract error code from a message or error string if present.
 *
 * Handles standard Soroban host error strings such as:
 * - `"Error(Contract, #1)"`
 * - `"Error(Contract, 1)"`
 * - `"submit failed: Error(Contract, #2)"`
 *
 * @param message - The raw error message or details string to parse.
 * @returns The integer error code if found, or `null`.
 */
export function extractContractErrorCode(message: string): number | null {
  if (typeof message !== "string") return null;
  const match = message.match(/Error\(Contract,\s*#?([0-9]+)\)/i);
  if (match) {
    return parseInt(match[1], 10);
  }
  return null;
}

/**
 * Resolve a human-readable explanation for a contract error code and optional contract address.
 */
export function resolveContractErrorExplanation(
  code: number,
  contractAddress?: string,
  identityContract?: string,
): string {
  if (identityContract && contractAddress === identityContract) {
    return IDENTITY_ERROR_MESSAGES[code] || `Identity contract error #${code}`;
  }
  return (
    COMMERCE_ERROR_MESSAGES[code] ||
    KNOWN_CONTRACT_ERRORS[code] ||
    `Contract error code #${code}`
  );
}

/**
 * Determine whether an error should be retried under the given policy (#1113).
 *
 * Uses `policy.retryable` when supplied, otherwise falls back to the local
 * classification from {@link classifyRpcError}. Classification performs no
 * authorization; callers must enforce their own authorization rules.
 */
export function isRetryableError(err: unknown, policy: RetryPolicy = DEFAULT_RETRY_POLICY): boolean {
  if (policy.retryable) return policy.retryable(err);
  return classifyRpcError(err).retryable;
}

/**
 * Execute an operation under a retry policy (#1113).
 *
 * Retries only when {@link isRetryableError} returns `true` and attempts
 * remain. When attempts are exhausted, the last error is thrown (wrapped as an
 * {@link RpcError} if it was not already one).
 *
 * Retries must never re-sign or re-submit a transaction whose outcome is
 * uncertain; only pass operations that are idempotent or that failed before
 * submission.
 */
export async function withRetry<T>(
  operation: () => Promise<T>,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  const maxAttempts = Math.max(1, Math.floor(policy.maxAttempts));
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const isLast = attempt === maxAttempts - 1;
      if (isLast || !isRetryableError(err, policy)) {
        throw err instanceof RpcError ? err : classifyRpcError(err);
      }
      await sleep(computeRetryDelay(attempt, policy));
    }
  }

  throw lastError instanceof RpcError ? lastError : classifyRpcError(lastError);
}

/**
 * Base class for typed Soroban RPC errors (#1113).
 *
 * Carries the RPC error `code`, optional HTTP `status`, whether the error is
 * safe to retry (`retryable`), and the original `cause`.
 *
 * Classification is purely local: no network call and no authorization check
 * is performed. Callers remain responsible for their own authorization rules.
 */
export class RpcError extends Error {
  /** RPC error code (e.g. `-32603`, `429`, `TIMEOUT`). */
  readonly code: string | number;
  /** HTTP status code returned by the RPC endpoint, if available. */
  readonly status?: number;
  /** Whether the operation may be retried under the retry policy. */
  readonly retryable: boolean;
  /** The original error that triggered this classification, if any. */
  readonly cause?: unknown;

  constructor(
    message: string,
    options: {
      code?: string | number;
      status?: number;
      retryable?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message);
    this.name = "RpcError";
    this.code = options.code ?? "RPC_ERROR";
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.cause = options.cause;
    Object.setPrototypeOf(this, RpcError.prototype);
  }
}

/**
 * Thrown/returned for transient RPC failures that may succeed on retry
 * (e.g. HTTP 429, 5xx, network errors, timeouts) (#1113).
 *
 * Retries must never re-sign or re-submit a transaction whose outcome is
 * uncertain (e.g. a submission that may have been accepted); only retry
 * operations that are provably idempotent or that failed before submission.
 */
export class TransientRpcError extends RpcError {
  constructor(
    message: string,
    options: { code?: string | number; status?: number; cause?: unknown } = {},
  ) {
    super(message, { ...options, retryable: true });
    this.name = "TransientRpcError";
    Object.setPrototypeOf(this, TransientRpcError.prototype);
  }
}

/**
 * Thrown/returned for permanent RPC failures that will not succeed on retry
 * (e.g. HTTP 400, 401, 403, 404, invalid parameters, contract errors) (#1113).
 *
 * Retrying these is never useful and may mask authorization or validation
 * failures.
 */
export class PermanentRpcError extends RpcError {
  constructor(
    message: string,
    options: { code?: string | number; status?: number; cause?: unknown } = {},
  ) {
    super(message, { ...options, retryable: false });
    this.name = "PermanentRpcError";
    Object.setPrototypeOf(this, PermanentRpcError.prototype);
  }
}

/** Known Soroban RPC JSON-RPC error codes and their retry classification. */
const SOROBAN_RPC_ERROR_CODES: Record<number, { retryable: boolean; message: string }> = {
  [-32000]: { retryable: true, message: "Soroban RPC server error" },
  [-32603]: { retryable: true, message: "Soroban RPC internal error" },
  [-32001]: { retryable: true, message: "Soroban RPC rate limited" },
  [-32600]: { retryable: false, message: "Invalid JSON-RPC request" },
  [-32601]: { retryable: false, message: "JSON-RPC method not found" },
  [-32602]: { retryable: false, message: "Invalid JSON-RPC params" },
};

/** Message patterns that indicate a transient network/timeout failure. */
const TRANSIENT_MESSAGE_PATTERNS: RegExp[] = [
  /timed?\s*out/i,
  /timeout/i,
  /econnreset/i,
  /econnrefused/i,
  /etimedout/i,
  /enotfound/i,
  /network\s+error/i,
  /socket\s+hang\s+up/i,
  /temporarily\s+unavailable/i,
  /service\s+unavailable/i,
  /too\s+many\s+requests/i,
  /rate\s+limit/i,
];

/** Message patterns that indicate a permanent failure. */
const PERMANENT_MESSAGE_PATTERNS: RegExp[] = [
  /unauthorized/i,
  /forbidden/i,
  /not\s+found/i,
  /bad\s+request/i,
  /invalid\s+(param|argument|request)/i,
  /authentication\s+failed/i,
];

function extractStatus(err: unknown): number | undefined {
  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    if (typeof record.status === "number") return record.status;
    if (typeof record.statusCode === "number") return record.statusCode;
    const response = record.response;
    if (response && typeof response === "object") {
      const status = (response as Record<string, unknown>).status;
      if (typeof status === "number") return status;
    }
  }
  return undefined;
}

function extractCode(err: unknown): string | number | undefined {
  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    if (typeof record.code === "number" || typeof record.code === "string") {
      return record.code;
    }
  }
  return undefined;
}

function extractMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return "";
}

/**
 * Classify an arbitrary RPC error as {@link TransientRpcError} or
 * {@link PermanentRpcError} (#1113).
 *
 * Mapping rules:
 * - HTTP 429 and 5xx statuses → transient.
 * - HTTP 4xx (other than 429) → permanent.
 * - Known Soroban JSON-RPC error codes → per {@link SOROBAN_RPC_ERROR_CODES}.
 * - Network/timeout message patterns → transient.
 * - Authorization/validation message patterns → permanent.
 * - Unknown errors → permanent (fail closed; never retry blindly).
 *
 * Classification is purely local: no network call and no authorization check
 * is performed. Retries must never re-sign or re-submit a transaction whose
 * outcome is uncertain.
 *
 * @param err - The raw error thrown by the SDK or Soroban RPC.
 * @returns A typed {@link RpcError} subclass.
 */
export function classifyRpcError(err: unknown): RpcError {
  if (err instanceof RpcError) return err;

  const status = extractStatus(err);
  const code = extractCode(err);
  const message = extractMessage(err) || "Unknown RPC error";

  if (status !== undefined) {
    if (status === 429 || (status >= 500 && status <= 599)) {
      return new TransientRpcError(message, { code: code ?? status, status, cause: err });
    }
    if (status >= 400 && status <= 499) {
      return new PermanentRpcError(message, { code: code ?? status, status, cause: err });
    }
  }

  if (typeof code === "number" && code in SOROBAN_RPC_ERROR_CODES) {
    const entry = SOROBAN_RPC_ERROR_CODES[code];
    return entry.retryable
      ? new TransientRpcError(message, { code, status, cause: err })
      : new PermanentRpcError(message, { code, status, cause: err });
  }

  if (TRANSIENT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message))) {
    return new TransientRpcError(message, { code, status, cause: err });
  }

  if (PERMANENT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message))) {
    return new PermanentRpcError(message, { code, status, cause: err });
  }

  return new PermanentRpcError(message, { code, status, cause: err });
}

/**
 * Configurable retry policy for RPC operations (#1113).
 *
 * Retries must never re-sign or re-submit a transaction whose outcome is
 * uncertain; the policy only governs how many times and how long to wait
 * between attempts of a retry-safe operation.
 */
export interface RetryPolicy {
  /** Maximum number of attempts (including the initial one). Must be >= 1. */
  maxAttempts: number;
  /** Base delay in milliseconds for the first retry. */
  baseDelayMs: number;
  /** Maximum delay in milliseconds between retries. */
  maxDelayMs: number;
  /** Optional predicate overriding the default `retryable` classification. */
  retryable?: (err: unknown) => boolean;
}

/** Default retry policy: 3 attempts, 200ms base delay, 5s cap. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 200,
  maxDelayMs: 5000,
};

/**
 * Compute the jittered exponential backoff delay for a retry attempt (#1113).
 *
 * @param attempt - Zero-based retry attempt index (0 for the first retry).
 * @param policy - The retry policy providing base/max delays.
 * @returns Delay in milliseconds, bounded by `policy.maxDelayMs`.
 */
export function computeRetryDelay(attempt: number, policy: RetryPolicy): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const base = Math.max(0, policy.baseDelayMs);
  const max = Math.max(base, policy.maxDelayMs);
  const exponential = base * Math.pow(2, safeAttempt);
  const capped = Math.min(exponential, max);
  // Full jitter: random value in [0, capped].
  return Math.floor(Math.random() * capped);
}

// ---------------------------------------------------------------------------
// RPC error helpers
// ---------------------------------------------------------------------------

/** Type guard: returns true when `err` is a {@link TransientRpcError}. */
export function isTransientRpcError(err: unknown): err is TransientRpcError {
  return err instanceof TransientRpcError;
}

/** Type guard: returns true when `err` is a {@link PermanentRpcError}. */
export function isPermanentRpcError(err: unknown): err is PermanentRpcError {
  return err instanceof PermanentRpcError;
}

/**
 * Execute an operation under a retry policy, retrying only when
 * `isRetryableError` returns `true` (#1113).
 *
 * Alias for {@link withRetry} — provided under the name used by index.ts.
 */
export const withRpcRetry = withRetry;

/** High-level classification of an RPC error. */
export type RpcErrorKind = "transient" | "permanent";

/** Result of classifying an RPC error. */
export interface RpcErrorClassification {
  kind: RpcErrorKind;
  retryable: boolean;
  error: RpcError;
}

/** Contextual information passed to a retry attempt. */
export interface RetryContext {
  attempt: number;
  maxAttempts: number;
  lastError: unknown;
  delayMs: number;
}

// ---------------------------------------------------------------------------
// API error helpers
// ---------------------------------------------------------------------------

/** Type guard: returns true when `err` is a {@link MarcApiError}. */
export function isMarcApiError(err: unknown): err is MarcApiError {
  return err instanceof MarcApiError;
}

/** Raw parsed API error body shape. */
export interface ApiErrorBody {
  code: string;
  message: string;
  requestId?: string;
}

/** Well-known API error code values. */
export type ApiErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_FAILED"
  | "RATE_LIMITED"
  | "PAYMENT_REQUIRED"
  | "INTERNAL_ERROR"
  | "SERVICE_UNAVAILABLE"
  | string;

// ---------------------------------------------------------------------------
// Challenge validation error (payment payee/asset allowlist — #956)
// ---------------------------------------------------------------------------

/**
 * Thrown when a 402 challenge fails client-side payee/asset allowlist
 * validation (#956).
 *
 * Alias for {@link ChallengeRejectedError} — the name used in index.ts.
 */
export const ChallengeValidationError = ChallengeRejectedError;
export type ChallengeValidationError = ChallengeRejectedError;

