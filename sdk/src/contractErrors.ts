/**
 * Typed `BearContractError` subclasses for every known MARC contract error code (#872).
 *
 * Callers receive generic `BearContractError` instances from simulation failures
 * and previously had to parse `Error(Contract, #n)` strings themselves.  This
 * module maps every on-chain numeric error code to a concrete subclass so
 * callers can use `instanceof` guards in both ESM and CJS builds.
 *
 * Re-exports `CONTRACT_ERRORS`, `BearContractError`, and `wrapContractError`
 * from `errors.ts` so importers of `contractErrors.ts` get the full surface.
 */

export {
  CONTRACT_ERRORS,
  BearContractError,
  wrapContractError,
  type ContractErrorEntry,
} from "./errors.js";

import { BearContractError } from "./errors.js";

// ---------------------------------------------------------------------------
// agentic-commerce typed subclasses
// ---------------------------------------------------------------------------

/** Code 1 — client and provider are the same address. */
export class SelfEscrowError extends BearContractError {
  constructor() {
    super(1, "agentic-commerce");
    this.name = "SelfEscrowError";
    Object.setPrototypeOf(this, SelfEscrowError.prototype);
  }
}

/** Code 2 — provider and evaluator share the same address. */
export class InvalidPartiesError extends BearContractError {
  constructor() {
    super(2, "agentic-commerce");
    this.name = "InvalidPartiesError";
    Object.setPrototypeOf(this, InvalidPartiesError.prototype);
  }
}

/** Code 3 — contract is paused; state-changing operations are disabled. */
export class ContractPausedError extends BearContractError {
  constructor() {
    super(3, "agentic-commerce");
    this.name = "ContractPausedError";
    Object.setPrototypeOf(this, ContractPausedError.prototype);
  }
}

/** Code 4 — no job found with the specified ID. */
export class JobNotFoundError extends BearContractError {
  constructor() {
    super(4, "agentic-commerce");
    this.name = "JobNotFoundError";
    Object.setPrototypeOf(this, JobNotFoundError.prototype);
  }
}

/** Code 5 — job is not open for applications. */
export class JobNotOpenError extends BearContractError {
  constructor() {
    super(5, "agentic-commerce");
    this.name = "JobNotOpenError";
    Object.setPrototypeOf(this, JobNotOpenError.prototype);
  }
}

/** Code 6 — caller is not authorized for this action. */
export class CommerceUnauthorizedError extends BearContractError {
  constructor() {
    super(6, "agentic-commerce");
    this.name = "CommerceUnauthorizedError";
    Object.setPrototypeOf(this, CommerceUnauthorizedError.prototype);
  }
}

/** Code 7 — job is not in a valid state for this action. */
export class InvalidStateError extends BearContractError {
  constructor() {
    super(7, "agentic-commerce");
    this.name = "InvalidStateError";
    Object.setPrototypeOf(this, InvalidStateError.prototype);
  }
}

/** Code 8 — the job deadline has already passed. */
export class DeadlinePassedError extends BearContractError {
  constructor() {
    super(8, "agentic-commerce");
    this.name = "DeadlinePassedError";
    Object.setPrototypeOf(this, DeadlinePassedError.prototype);
  }
}

/** Code 9 — the job deadline has not yet passed. */
export class DeadlineNotPassedError extends BearContractError {
  constructor() {
    super(9, "agentic-commerce");
    this.name = "DeadlineNotPassedError";
    Object.setPrototypeOf(this, DeadlineNotPassedError.prototype);
  }
}

/** Code 10 — amount is invalid or out of range. */
export class InvalidAmountError extends BearContractError {
  constructor() {
    super(10, "agentic-commerce");
    this.name = "InvalidAmountError";
    Object.setPrototypeOf(this, InvalidAmountError.prototype);
  }
}

/** Code 11 — escrow balance is insufficient. */
export class InsufficientEscrowError extends BearContractError {
  constructor() {
    super(11, "agentic-commerce");
    this.name = "InsufficientEscrowError";
    Object.setPrototypeOf(this, InsufficientEscrowError.prototype);
  }
}

/** Code 12 — agent has already applied to this job. */
export class AlreadyAppliedError extends BearContractError {
  constructor() {
    super(12, "agentic-commerce");
    this.name = "AlreadyAppliedError";
    Object.setPrototypeOf(this, AlreadyAppliedError.prototype);
  }
}

/** Code 13 — agent has not applied to this job. */
export class NotAppliedError extends BearContractError {
  constructor() {
    super(13, "agentic-commerce");
    this.name = "NotAppliedError";
    Object.setPrototypeOf(this, NotAppliedError.prototype);
  }
}

/** Code 14 — slippage tolerance was exceeded. */
export class SlippageExceededError extends BearContractError {
  constructor() {
    super(14, "agentic-commerce");
    this.name = "SlippageExceededError";
    Object.setPrototypeOf(this, SlippageExceededError.prototype);
  }
}

// ---------------------------------------------------------------------------
// agent-identity typed subclasses
// ---------------------------------------------------------------------------

/** Code 1 — no agent found with the specified ID. */
export class AgentNotFoundError extends BearContractError {
  constructor() {
    super(1, "agent-identity");
    this.name = "AgentNotFoundError";
    Object.setPrototypeOf(this, AgentNotFoundError.prototype);
  }
}

/** Code 2 — address is already registered to an agent. */
export class AlreadyRegisteredError extends BearContractError {
  constructor() {
    super(2, "agent-identity");
    this.name = "AlreadyRegisteredError";
    Object.setPrototypeOf(this, AlreadyRegisteredError.prototype);
  }
}

/** Code 3 — caller is not authorized for this action. */
export class IdentityUnauthorizedError extends BearContractError {
  constructor() {
    super(3, "agent-identity");
    this.name = "IdentityUnauthorizedError";
    Object.setPrototypeOf(this, IdentityUnauthorizedError.prototype);
  }
}

/** Code 4 — agent metadata is invalid. */
export class InvalidMetadataError extends BearContractError {
  constructor() {
    super(4, "agent-identity");
    this.name = "InvalidMetadataError";
    Object.setPrototypeOf(this, InvalidMetadataError.prototype);
  }
}

/** Code 5 — agent is inactive. */
export class AgentInactiveError extends BearContractError {
  constructor() {
    super(5, "agent-identity");
    this.name = "AgentInactiveError";
    Object.setPrototypeOf(this, AgentInactiveError.prototype);
  }
}

/** Code 6 — address is invalid. */
export class InvalidAddressError extends BearContractError {
  constructor() {
    super(6, "agent-identity");
    this.name = "InvalidAddressError";
    Object.setPrototypeOf(this, InvalidAddressError.prototype);
  }
}

/** Code 7 — an agent with this identity already exists. */
export class DuplicateAgentError extends BearContractError {
  constructor() {
    super(7, "agent-identity");
    this.name = "DuplicateAgentError";
    Object.setPrototypeOf(this, DuplicateAgentError.prototype);
  }
}

/** Code 8 — URI is malformed or unsupported. */
export class InvalidUriError extends BearContractError {
  constructor() {
    super(8, "agent-identity");
    this.name = "InvalidUriError";
    Object.setPrototypeOf(this, InvalidUriError.prototype);
  }
}

// ---------------------------------------------------------------------------
// Factory: instantiate the correct subclass for a (contract, code) pair
// ---------------------------------------------------------------------------

/** All typed subclasses for `agentic-commerce`, keyed by error code. */
const COMMERCE_ERROR_CLASSES: Record<number, new () => BearContractError> = {
  1: SelfEscrowError,
  2: InvalidPartiesError,
  3: ContractPausedError,
  4: JobNotFoundError,
  5: JobNotOpenError,
  6: CommerceUnauthorizedError,
  7: InvalidStateError,
  8: DeadlinePassedError,
  9: DeadlineNotPassedError,
  10: InvalidAmountError,
  11: InsufficientEscrowError,
  12: AlreadyAppliedError,
  13: NotAppliedError,
  14: SlippageExceededError,
};

/** All typed subclasses for `agent-identity`, keyed by error code. */
const IDENTITY_ERROR_CLASSES: Record<number, new () => BearContractError> = {
  1: AgentNotFoundError,
  2: AlreadyRegisteredError,
  3: IdentityUnauthorizedError,
  4: InvalidMetadataError,
  5: AgentInactiveError,
  6: InvalidAddressError,
  7: DuplicateAgentError,
  8: InvalidUriError,
};

const CONTRACT_ERROR_CLASSES: Record<
  string,
  Record<number, new () => BearContractError>
> = {
  "agentic-commerce": COMMERCE_ERROR_CLASSES,
  "agent-identity": IDENTITY_ERROR_CLASSES,
};

/**
 * Instantiate the most-specific typed error subclass for a given contract
 * name and numeric error code.
 *
 * Returns a plain `BearContractError` for unmapped codes.
 *
 * @example
 * ```typescript
 * const err = createContractError("agentic-commerce", 1);
 * console.assert(err instanceof SelfEscrowError);
 * console.assert(err instanceof BearContractError);
 * ```
 */
export function createContractError(
  contract: string,
  code: number,
): BearContractError {
  const ctor = CONTRACT_ERROR_CLASSES[contract]?.[code];
  if (ctor) return new ctor();
  return new BearContractError(code, contract);
}

/**
 * Wraps a raw error into the most-specific typed `BearContractError` subclass
 * when the message contains an `Error(Contract, #n)` code.
 *
 * Non-contract errors are returned unchanged.
 *
 * @param err - The raw error thrown by the SDK or Soroban RPC.
 * @param contract - The contract name used to decode the variant.
 */
export function wrapAsTypedContractError(
  err: unknown,
  contract: string,
): unknown {
  if (err instanceof BearContractError) return err;
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : "";
  const match = raw.match(/Error\(Contract,\s*#?([0-9]+)\)/i);
  if (!match) return err;
  const code = parseInt(match[1], 10);
  return createContractError(contract, code);
}
