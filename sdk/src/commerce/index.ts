/**
 * commerce/index.ts — focused sub-module barrel (#871).
 *
 * Re-exports every public symbol from `../commerce.ts` so importers of
 * `"marc-stellar-sdk/commerce"` get the same surface as the root package
 * while each focused module stays under 400 lines.
 *
 * The original `../commerce.ts` is unchanged; this directory adds organisation
 * without touching the public API.
 */

// Core client
export { CommerceClient } from "../commerce.js";

// Shared types
export type {
  SimulationResult,
  InvocationMetadata,
  InvocationResult,
  InvocationOptions,
  IdempotentSubmitOptions,
  IdempotentSubmitResult,
  PaginationOptions,
  PageResult,
  ResourceBudgetOptions,
  ResourceBudgetEstimate,
  WatchJobOptions,
  JobEvent,
} from "../commerce.js";

export { MAX_PAGE_LIMIT, DEFAULT_PAGE_LIMIT } from "../commerce.js";

// Job types
export type {
  JobRequest,
  EvaluatorProgress,
  PaymentChannelSession,
} from "../commerce.js";

export { MAX_BATCH_JOBS } from "../commerce.js";

// Channel types
export type { ChannelVoucher } from "../paymentChannels.js";

// Milestone types
export type { Milestone, MilestoneInput } from "../types.js";

// Encoding helpers
export {
  i128ToScVal,
  u128ToScVal,
  u64ToScVal,
  u32ToScVal,
  strToScVal,
  addrToScVal,
  bytesToScVal,
  sha256ToScVal,
  i128FromScVal,
  u128FromScVal,
  u64FromScVal,
  u32FromScVal,
  strFromScVal,
  addrFromScVal,
  computeDeliverableHash,
} from "../commerce.js";
