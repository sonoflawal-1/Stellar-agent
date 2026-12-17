import { Address, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  CommerceEvents,
  IdentityEvents,
  type AgentDeregisteredEvent,
  type BadgeIssuedEvent,
  type BadgeRevokedEvent,
  type BatchJobsCreatedEvent,
  type IdentityEvent,
  type JobCancelledEvent,
  type JobCompletedEvent,
  type JobCreatedEvent,
  type JobDisputedEvent,
  type JobEvent,
  type JobExpiredEvent,
  type JobRefundedEvent,
  type JobSubmittedEvent,
  type OwnerTransferredEvent,
  type PageResult,
  type PaginationOptions,
  type RegisteredEvent,
  type UriUpdatedEvent,
} from "./types.js";

/**
 * Discriminated union of every decoded contract event.
 *
 * Consumers can switch on `event.type` and rely on the compiler to flag any
 * unhandled case (see {@link assertNever}). This union is kept in sync with
 * `docs/EVENTS.md`; the drift test in `events.test.ts` fails when a contract
 * event is missing here.
 */
export type BearEvent =
  | RegisteredEvent
  | UriUpdatedEvent
  | AgentDeregisteredEvent
  | OwnerTransferredEvent
  | BadgeIssuedEvent
  | BadgeRevokedEvent
  | JobCreatedEvent
  | JobSubmittedEvent
  | JobCompletedEvent
  | JobCancelledEvent
  | JobDisputedEvent
  | JobRefundedEvent
  | JobExpiredEvent
  | BatchJobsCreatedEvent;

/**
 * Compile-time exhaustiveness guard for `switch` statements over `BearEvent`.
 *
 * ```ts
 * switch (event.type) {
 *   case IdentityEvents.Registered: ...
 *   // ...
 *   default:
 *     return assertNever(event);
 * }
 * ```
 *
 * @param value - A value that must be `never`; passing anything else is a type error.
 * @throws Always throws at runtime if reached with an unexpected value.
 */
export function assertNever(value: never): never {
  throw new Error(`Unhandled BearEvent: ${JSON.stringify(value)}`);
}

/** Event response shape accepted by event decoders. */
export type EventPayload =
  | rpc.Api.RawEventResponse
  | {
      topic: unknown[];
      value: unknown;
      [key: string]: unknown;
    };

/**
 * Safely parse an unknown value into an `xdr.ScVal`.
 */
function parseScVal(val: unknown): xdr.ScVal {
  if (val instanceof xdr.ScVal) {
    return val;
  }
  if (
    typeof val === "object" &&
    val !== null &&
    "xdr" in val &&
    typeof (val as { xdr: unknown }).xdr === "string"
  ) {
    return xdr.ScVal.fromXDR((val as { xdr: string }).xdr, "base64");
  }
  if (typeof val === "string") {
    for (const enc of ["base64", "hex"] as const) {
      try {
        return xdr.ScVal.fromXDR(val, enc);
      } catch {
        /* try next encoding */
      }
    }
  }
  throw new Error("Unable to parse ScVal from input");
}

/**
 * Safely converts an ScVal, XDR string, or native value to a JavaScript native structure.
 */
function toNative(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (
    typeof val === "bigint" ||
    typeof val === "number" ||
    typeof val === "boolean"
  ) {
    return val;
  }
  if (val instanceof xdr.ScVal) {
    return scValToNative(val);
  }
  if (typeof val === "string") {
    // If it's a Stellar StrKey address, preserve it
    if (/^[GC][A-Z0-9]{55}$/.test(val)) {
      return val;
    }
    try {
      const parsed = parseScVal(val);
      return scValToNative(parsed);
    } catch {
      return val;
    }
  }
  if (
    typeof val === "object" &&
    val !== null &&
    "xdr" in val &&
    typeof (val as { xdr: unknown }).xdr === "string"
  ) {
    try {
      const parsed = parseScVal((val as { xdr: string }).xdr);
      return scValToNative(parsed);
    } catch {
      return val;
    }
  }
  return val;
}

/**
 * Extract an Address string from an ScVal, string, or object.
 */
function toAddress(val: unknown): string {
  if (typeof val === "string" && /^[GC][A-Z0-9]{55}$/.test(val)) {
    return val;
  }
  if (val instanceof xdr.ScVal) {
    try {
      return Address.fromScVal(val).toString();
    } catch {
      const native = scValToNative(val);
      return typeof native === "string" ? native : String(native);
    }
  }
  const native = toNative(val);
  if (typeof native === "string") return native;
  if (typeof native === "object" && native !== null && "address" in native) {
    return String((native as { address: unknown }).address);
  }
  return String(native);
}

/**
 * Extract a BigInt from an ScVal, string, or number.
 */
function toBigInt(val: unknown): bigint {
  if (typeof val === "bigint") return val;
  if (typeof val === "number") return BigInt(Math.trunc(val));
  if (typeof val === "string") {
    try {
      return BigInt(val);
    } catch {
      const native = toNative(val);
      return BigInt(native as string | number | bigint);
    }
  }
  const native = toNative(val);
  return BigInt(native as string | number | bigint);
}

/**
 * Extract the event symbol/topic name from topic[0].
 */
function getEventTopicName(event: EventPayload): string {
  if (!event || !Array.isArray(event.topic) || event.topic.length === 0) {
    throw new Error("Event has no topics");
  }
  const raw = event.topic[0];
  const native = toNative(raw);
  return String(native);
}

// ===========================================================================
// Agent Identity Event Decoders (#544)
// ===========================================================================

/**
 * Decode a `Registered` contract event emitted by `agent_identity`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `RegisteredEvent` with typed `owner` and `agentId`.
 */
export function decodeRegisteredEvent(event: EventPayload): RegisteredEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== IdentityEvents.Registered) {
    throw new Error(
      `Expected ${IdentityEvents.Registered} event, got ${topicName}`,
    );
  }

  const owner = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let agentId: bigint;
  if (Array.isArray(body)) {
    agentId = toBigInt(body[0]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    agentId = toBigInt(obj.agent_id ?? obj.agentId ?? obj.id);
  } else {
    agentId = toBigInt(body);
  }

  return {
    type: IdentityEvents.Registered,
    owner,
    agentId,
  };
}

/**
 * Decode a `UriUpdated` contract event emitted by `agent_identity`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `UriUpdatedEvent` with typed `owner` and `agentId`.
 */
export function decodeUriUpdatedEvent(event: EventPayload): UriUpdatedEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== IdentityEvents.UriUpdated) {
    throw new Error(
      `Expected ${IdentityEvents.UriUpdated} event, got ${topicName}`,
    );
  }

  const owner = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let agentId: bigint;
  if (Array.isArray(body)) {
    agentId = toBigInt(body[0]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    agentId = toBigInt(obj.agent_id ?? obj.agentId ?? obj.id);
  } else {
    agentId = toBigInt(body);
  }

  return {
    type: IdentityEvents.UriUpdated,
    owner,
    agentId,
  };
}

/**
 * Decode an `AgentDeregistered` contract event emitted by `agent_identity`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `AgentDeregisteredEvent` with typed `owner` and `agentId`.
 */
export function decodeAgentDeregisteredEvent(
  event: EventPayload,
): AgentDeregisteredEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== IdentityEvents.AgentDeregistered) {
    throw new Error(
      `Expected ${IdentityEvents.AgentDeregistered} event, got ${topicName}`,
    );
  }

  const owner = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let agentId: bigint;
  if (Array.isArray(body)) {
    agentId = toBigInt(body[0]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    agentId = toBigInt(obj.agent_id ?? obj.agentId ?? obj.id);
  } else {
    agentId = toBigInt(body);
  }

  return {
    type: IdentityEvents.AgentDeregistered,
    owner,
    agentId,
  };
}

/**
 * Decode an `OwnerTransferred` contract event emitted by `agent_identity`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `OwnerTransferredEvent` with typed `oldOwner`, `newOwner`, and `agentId`.
 */
export function decodeOwnerTransferredEvent(
  event: EventPayload,
): OwnerTransferredEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== IdentityEvents.OwnerTransferred) {
    throw new Error(
      `Expected ${IdentityEvents.OwnerTransferred} event, got ${topicName}`,
    );
  }

  const oldOwner = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let newOwner: string;
  let agentId: bigint;

  if (event.topic.length >= 3) {
    newOwner = toAddress(event.topic[2]);
    if (Array.isArray(body)) {
      agentId = toBigInt(body[0]);
    } else if (typeof body === "object" && body !== null) {
      const obj = body as Record<string, unknown>;
      agentId = toBigInt(obj.agent_id ?? obj.agentId ?? obj.id);
    } else {
      agentId = toBigInt(body);
    }
  } else if (Array.isArray(body)) {
    newOwner = toAddress(body[0]);
    agentId = toBigInt(body[1]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    newOwner = toAddress(obj.new_owner ?? obj.newOwner);
    agentId = toBigInt(obj.agent_id ?? obj.agentId ?? obj.id);
  } else {
    throw new Error("Unable to parse OwnerTransferred data body");
  }

  return {
    type: IdentityEvents.OwnerTransferred,
    oldOwner,
    newOwner,
    agentId,
  };
}

/**
 * Decode a `BadgeIssued` contract event emitted by `agent_identity`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `BadgeIssuedEvent` with typed `owner`, `agentId`, and `badgeId`.
 */
export function decodeBadgeIssuedEvent(event: EventPayload): BadgeIssuedEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== IdentityEvents.BadgeIssued) {
    throw new Error(
      `Expected ${IdentityEvents.BadgeIssued} event, got ${topicName}`,
    );
  }

  const owner = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let agentId: bigint;
  let badgeId: bigint;

  if (Array.isArray(body)) {
    agentId = toBigInt(body[0]);
    badgeId = toBigInt(body[1]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    agentId = toBigInt(obj.agent_id ?? obj.agentId ?? obj.id);
    badgeId = toBigInt(obj.badge_id ?? obj.badgeId);
  } else {
    throw new Error("Unable to parse BadgeIssued data body");
  }

  return {
    type: IdentityEvents.BadgeIssued,
    owner,
    agentId,
    badgeId,
  };
}

/**
 * Decode a `BadgeRevoked` contract event emitted by `agent_identity`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `BadgeRevokedEvent` with typed `owner`, `agentId`, and `badgeId`.
 */
export function decodeBadgeRevokedEvent(event: EventPayload): BadgeRevokedEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== IdentityEvents.BadgeRevoked) {
    throw new Error(
      `Expected ${IdentityEvents.BadgeRevoked} event, got ${topicName}`,
    );
  }

  const owner = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let agentId: bigint;
  let badgeId: bigint;

  if (Array.isArray(body)) {
    agentId = toBigInt(body[0]);
    badgeId = toBigInt(body[1]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    agentId = toBigInt(obj.agent_id ?? obj.agentId ?? obj.id);
    badgeId = toBigInt(obj.badge_id ?? obj.badgeId);
  } else {
    throw new Error("Unable to parse BadgeRevoked data body");
  }

  return {
    type: IdentityEvents.BadgeRevoked,
    owner,
    agentId,
    badgeId,
  };
}

/**
 * Decode any `agent_identity` contract event dynamically.
 */
export function decodeIdentityEvent(event: EventPayload): IdentityEvent {
  const topicName = getEventTopicName(event);
  switch (topicName) {
    case IdentityEvents.Registered:
      return decodeRegisteredEvent(event);
    case IdentityEvents.UriUpdated:
      return decodeUriUpdatedEvent(event);
    case IdentityEvents.AgentDeregistered:
      return decodeAgentDeregisteredEvent(event);
    case IdentityEvents.OwnerTransferred:
      return decodeOwnerTransferredEvent(event);
    case IdentityEvents.BadgeIssued:
      return decodeBadgeIssuedEvent(event);
    case IdentityEvents.BadgeRevoked:
      return decodeBadgeRevokedEvent(event);
    default:
      throw new Error(`Unknown identity event type: ${topicName}`);
  }
}

// ===========================================================================
// Agentic Commerce Event Decoders (#545)
// ===========================================================================

/**
 * Decode a `JobCreated` contract event emitted by `agentic_commerce`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `JobCreatedEvent`.
 */
export function decodeJobCreatedEvent(event: EventPayload): JobCreatedEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== CommerceEvents.JobCreated) {
    throw new Error(
      `Expected ${CommerceEvents.JobCreated} event, got ${topicName}`,
    );
  }

  const client = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let jobId: bigint;
  let budget: bigint;

  if (Array.isArray(body)) {
    jobId = toBigInt(body[0]);
    budget = toBigInt(body[1]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    jobId = toBigInt(obj.job_id ?? obj.jobId ?? obj.id);
    budget = toBigInt(obj.budget);
  } else {
    throw new Error("Unable to parse JobCreated data body");
  }

  return {
    type: CommerceEvents.JobCreated,
    client,
    jobId,
    budget,
  };
}

/**
 * Decode a `JobSubmitted` contract event emitted by `agentic_commerce`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `JobSubmittedEvent`.
 */
export function decodeJobSubmittedEvent(event: EventPayload): JobSubmittedEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== CommerceEvents.JobSubmitted) {
    throw new Error(
      `Expected ${CommerceEvents.JobSubmitted} event, got ${topicName}`,
    );
  }

  const provider = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let jobId: bigint;
  if (Array.isArray(body)) {
    jobId = toBigInt(body[0]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    jobId = toBigInt(obj.job_id ?? obj.jobId ?? obj.id);
  } else {
    jobId = toBigInt(body);
  }

  return {
    type: CommerceEvents.JobSubmitted,
    provider,
    jobId,
  };
}

/**
 * Decode a `JobCompleted` contract event emitted by `agentic_commerce`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `JobCompletedEvent`.
 */
export function decodeJobCompletedEvent(event: EventPayload): JobCompletedEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== CommerceEvents.JobCompleted) {
    throw new Error(
      `Expected ${CommerceEvents.JobCompleted} event, got ${topicName}`,
    );
  }

  const evaluator = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let jobId: bigint;
  let payout: bigint;
  let fee: bigint;
  let timestamp: bigint;

  if (Array.isArray(body)) {
    // If the struct includes [job_id, provider, payout, fee, timestamp] (5 items)
    if (body.length >= 5) {
      jobId = toBigInt(body[0]);
      payout = toBigInt(body[2]);
      fee = toBigInt(body[3]);
      timestamp = toBigInt(body[4]);
    } else {
      jobId = toBigInt(body[0]);
      payout = toBigInt(body[1]);
      fee = toBigInt(body[2]);
      timestamp = toBigInt(body[3]);
    }
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    jobId = toBigInt(obj.job_id ?? obj.jobId ?? obj.id);
    payout = toBigInt(obj.payout);
    fee = toBigInt(obj.fee);
    timestamp = toBigInt(obj.timestamp);
  } else {
    throw new Error("Unable to parse JobCompleted data body");
  }

  return {
    type: CommerceEvents.JobCompleted,
    evaluator,
    jobId,
    payout,
    fee,
    timestamp,
  };
}

/**
 * Decode a `JobCancelled` contract event emitted by `agentic_commerce`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `JobCancelledEvent`.
 */
export function decodeJobCancelledEvent(event: EventPayload): JobCancelledEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== CommerceEvents.JobCancelled) {
    throw new Error(
      `Expected ${CommerceEvents.JobCancelled} event, got ${topicName}`,
    );
  }

  const client = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let jobId: bigint;
  if (Array.isArray(body)) {
    jobId = toBigInt(body[0]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    jobId = toBigInt(obj.job_id ?? obj.jobId ?? obj.id);
  } else {
    jobId = toBigInt(body);
  }

  return {
    type: CommerceEvents.JobCancelled,
    client,
    jobId,
  };
}

/**
 * Decode a `JobDisputed` contract event emitted by `agentic_commerce`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `JobDisputedEvent`.
 */
export function decodeJobDisputedEvent(event: EventPayload): JobDisputedEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== CommerceEvents.JobDisputed) {
    throw new Error(
      `Expected ${CommerceEvents.JobDisputed} event, got ${topicName}`,
    );
  }

  const client = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let jobId: bigint;
  let timestamp: bigint;

  if (Array.isArray(body)) {
    jobId = toBigInt(body[0]);
    timestamp = toBigInt(body[1]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    jobId = toBigInt(obj.job_id ?? obj.jobId ?? obj.id);
    timestamp = toBigInt(obj.timestamp);
  } else {
    throw new Error("Unable to parse JobDisputed data body");
  }

  return {
    type: CommerceEvents.JobDisputed,
    client,
    jobId,
    timestamp,
  };
}

/**
 * Decode a `JobRefunded` contract event emitted by `agentic_commerce`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `JobRefundedEvent`.
 */
export function decodeJobRefundedEvent(event: EventPayload): JobRefundedEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== CommerceEvents.JobRefunded) {
    throw new Error(
      `Expected ${CommerceEvents.JobRefunded} event, got ${topicName}`,
    );
  }

  const client = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let jobId: bigint;
  if (Array.isArray(body)) {
    jobId = toBigInt(body[0]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    jobId = toBigInt(obj.job_id ?? obj.jobId ?? obj.id);
  } else {
    jobId = toBigInt(body);
  }

  return {
    type: CommerceEvents.JobRefunded,
    client,
    jobId,
  };
}

/**
 * Decode a `JobExpired` contract event emitted by `agentic_commerce`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `JobExpiredEvent`.
 */
export function decodeJobExpiredEvent(event: EventPayload): JobExpiredEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== CommerceEvents.JobExpired) {
    throw new Error(
      `Expected ${CommerceEvents.JobExpired} event, got ${topicName}`,
    );
  }

  const provider = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let jobId: bigint;
  let payout: bigint;
  let fee: bigint;
  let timestamp: bigint;

  if (Array.isArray(body)) {
    jobId = toBigInt(body[0]);
    payout = toBigInt(body[1]);
    fee = toBigInt(body[2]);
    timestamp = toBigInt(body[3]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    jobId = toBigInt(obj.job_id ?? obj.jobId ?? obj.id);
    payout = toBigInt(obj.payout);
    fee = toBigInt(obj.fee);
    timestamp = toBigInt(obj.timestamp);
  } else {
    throw new Error("Unable to parse JobExpired data body");
  }

  return {
    type: CommerceEvents.JobExpired,
    provider,
    jobId,
    payout,
    fee,
    timestamp,
  };
}

/**
 * Decode a `BatchJobsCreated` contract event emitted by `agentic_commerce`.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns Decoded `BatchJobsCreatedEvent` with typed `client`, `batchId`, `jobIds`, and `budget`.
 */
export function decodeBatchJobsCreatedEvent(
  event: EventPayload,
): BatchJobsCreatedEvent {
  const topicName = getEventTopicName(event);
  if (topicName !== CommerceEvents.BatchJobsCreated) {
    throw new Error(
      `Expected ${CommerceEvents.BatchJobsCreated} event, got ${topicName}`,
    );
  }

  const client = toAddress(event.topic[1]);
  const body = toNative(event.value);

  let batchId: bigint;
  let jobIds: bigint[];
  let budget: bigint;

  if (Array.isArray(body)) {
    batchId = toBigInt(body[0]);
    const rawJobIds = body[1];
    jobIds = Array.isArray(rawJobIds)
      ? rawJobIds.map((id) => toBigInt(id))
      : [];
    budget = toBigInt(body[2]);
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    batchId = toBigInt(obj.batch_id ?? obj.batchId ?? obj.id);
    const rawJobIds = obj.job_ids ?? obj.jobIds;
    jobIds = Array.isArray(rawJobIds)
      ? rawJobIds.map((id) => toBigInt(id))
      : [];
    budget = toBigInt(obj.budget);
  } else {
    throw new Error("Unable to parse BatchJobsCreated data body");
  }

  return {
    type: CommerceEvents.BatchJobsCreated,
    client,
    batchId,
    jobIds,
    budget,
  };
}

/**
 * Decode any `agentic_commerce` contract event dynamically based on topic[0].
 */
export function decodeCommerceEvent(event: EventPayload): JobEvent {
  const topicName = getEventTopicName(event);
  switch (topicName) {
    case CommerceEvents.JobCreated:
      return decodeJobCreatedEvent(event);
    case CommerceEvents.JobSubmitted:
      return decodeJobSubmittedEvent(event);
    case CommerceEvents.JobCompleted:
      return decodeJobCompletedEvent(event);
    case CommerceEvents.JobCancelled:
      return decodeJobCancelledEvent(event);
    case CommerceEvents.JobDisputed:
      return decodeJobDisputedEvent(event);
    case CommerceEvents.JobRefunded:
      return decodeJobRefundedEvent(event);
    case CommerceEvents.JobExpired:
      return decodeJobExpiredEvent(event);
    case CommerceEvents.BatchJobsCreated:
      return decodeBatchJobsCreatedEvent(event);
    default:
      throw new Error(`Unknown commerce event type: ${topicName}`);
  }
}

// ===========================================================================
// Unified Event Decoding (#1048)
// ===========================================================================

/**
 * Decode any supported contract event into a `BearEvent` discriminated union.
 *
 * Dispatches to {@link decodeIdentityEvent} or {@link decodeCommerceEvent}
 * based on the event topic name.
 *
 * @param event - The raw event response from Soroban RPC or mock event payload.
 * @returns The decoded `BearEvent` variant.
 * @throws If the event topic is not a known identity or commerce event.
 */
export function decodeBearEvent(event: EventPayload): BearEvent {
  const topicName = getEventTopicName(event);

  const identityTopics: string[] = Object.values(IdentityEvents);
  if (identityTopics.includes(topicName)) {
    return decodeIdentityEvent(event);
  }

  const commerceTopics: string[] = Object.values(CommerceEvents);
  if (commerceTopics.includes(topicName)) {
    return decodeCommerceEvent(event);
  }

  throw new Error(`Unknown BearEvent type: ${topicName}`);
}

// ===========================================================================
// Paginated Event Listing (#1108)
// ===========================================================================

/**
 * Default page size used by {@link listEvents} when `limit` is omitted.
 */
export const DEFAULT_EVENT_PAGE_LIMIT = 20;

/**
 * Maximum page size accepted by {@link listEvents}.
 */
export const MAX_EVENT_PAGE_LIMIT = 100;

/**
 * Options for {@link listEvents}.
 *
 * Extends the shared {@link PaginationOptions} contract so event queries use
 * the same cursor semantics as every other SDK list operation.
 */
export interface ListEventsOptions extends PaginationOptions {
  /**
   * Optional topic filter. When provided, only events whose `topic[0]`
   * matches one of the listed topic names are returned.
   */
  topics?: string[];
}

/**
 * Validate and normalize a pagination cursor.
 *
 * Cursors produced by {@link listEvents} are opaque, base64-encoded JSON
 * objects of the shape `{ offset: number }`. Callers must treat them as
 * opaque strings and pass them back verbatim.
 *
 * @param cursor - The cursor supplied by the caller, if any.
 * @returns The decoded offset, or `0` when no cursor was supplied.
 * @throws If the cursor is malformed or encodes a negative/non-integer offset.
 */
export function decodeEventCursor(cursor?: string): number {
  if (cursor === undefined || cursor === null || cursor === "") {
    return 0;
  }
  if (typeof cursor !== "string") {
    throw new Error("Invalid pagination cursor: expected a string");
  }

  let decoded: unknown;
  try {
    const json = Buffer.from(cursor, "base64").toString("utf8");
    decoded = JSON.parse(json);
  } catch {
    throw new Error("Invalid pagination cursor: unable to decode");
  }

  if (
    typeof decoded !== "object" ||
    decoded === null ||
    !("offset" in decoded) ||
    typeof (decoded as { offset: unknown }).offset !== "number"
  ) {
    throw new Error("Invalid pagination cursor: missing offset");
  }

  const offset = (decoded as { offset: number }).offset;
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(
      "Invalid pagination cursor: offset must be a non-negative integer",
    );
  }

  return offset;
}

/**
 * Encode an offset into an opaque pagination cursor.
 *
 * @param offset - Non-negative integer offset into the result set.
 * @returns An opaque cursor string.
 */
export function encodeEventCursor(offset: number): string {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error("Cursor offset must be a non-negative integer");
  }
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64");
}

/**
 * List decoded contract events with standardized cursor pagination.
 *
 * ### Behaviour
 * - `limit` defaults to {@link DEFAULT_EVENT_PAGE_LIMIT} and is clamped to
 *   {@link MAX_EVENT_PAGE_LIMIT}. Non-positive or non-integer limits throw.
 * - `cursor` is an opaque token previously returned as `nextCursor`. Passing a
 *   malformed cursor throws rather than silently restarting from offset 0.
 * - Events are decoded with {@link decodeBearEvent}; undecodable events are
 *   skipped so a single malformed log cannot break a page.
 * - `nextCursor` is `null` when there are no further results.
 *
 * ### Authorization
 * Event queries are read-only and require no signature or authorization from
 * the caller. Soroban RPC event endpoints are public, so callers are
 * responsible for filtering results to the accounts they care about; the SDK
 * does not enforce per-account visibility on event listings.
 *
 * @param events - Raw event payloads (e.g. from `getEvents` RPC responses).
 * @param options - Pagination and filtering options.
 * @returns A {@link PageResult} of decoded {@link BearEvent} values.
 * @throws If `limit` or `cursor` is invalid.
 */
export function listEvents(
  events: EventPayload[],
  options: ListEventsOptions = {},
): PageResult<BearEvent> {
  if (!Array.isArray(events)) {
    throw new Error("listEvents expects an array of event payloads");
  }

  const limit = options.limit ?? DEFAULT_EVENT_PAGE_LIMIT;
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error("Pagination limit must be a positive integer");
  }
  const effectiveLimit = Math.min(limit, MAX_EVENT_PAGE_LIMIT);

  const offset = decodeEventCursor(options.cursor);

  const topicFilter = options.topics;
  const filtered =
    topicFilter && topicFilter.length > 0
      ? events.filter((event) => {
          try {
            return topicFilter.includes(getEventTopicName(event));
          } catch {
            return false;
          }
        })
      : events;

  const slice = filtered.slice(offset, offset + effectiveLimit);
  const items: BearEvent[] = [];
  for (const event of slice) {
    try {
      items.push(decodeBearEvent(event));
    } catch {
      /* skip undecodable events */
    }
  }

  const nextOffset = offset + effectiveLimit;
  const nextCursor =
    nextOffset < filtered.length ? encodeEventCursor(nextOffset) : null;

  return {
    items,
    nextCursor,
    hasMore: nextCursor !== null,
  };
}
