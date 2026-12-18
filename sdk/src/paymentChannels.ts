import { Keypair } from "@stellar/stellar-sdk";

/**
 * Standardized pagination cursor. Cursors are opaque, base64url-encoded
 * strings produced by the SDK; callers must treat them as opaque tokens and
 * never construct them manually.
 */
export type PaginationCursor = string;

/**
 * Standardized pagination options shared by all SDK list operations.
 *
 * - `cursor`: opaque cursor returned by a previous page (exclusive start).
 * - `limit`: maximum number of items to return. Must be an integer between
 *   `1` and `MAX_PAGE_LIMIT` (inclusive). Defaults to `DEFAULT_PAGE_LIMIT`.
 */
export interface PaginationOptions {
  cursor?: PaginationCursor;
  limit?: number;
}

/**
 * Standardized page result shared by all SDK list operations.
 *
 * - `items`: the items in this page, in stable order.
 * - `nextCursor`: cursor to pass to fetch the next page, or `null` when the
 *   current page is the last one.
 * - `hasMore`: `true` when `nextCursor` is non-null.
 */
export interface PageResult<T> {
  items: T[];
  nextCursor: PaginationCursor | null;
  hasMore: boolean;
}

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

const CURSOR_PREFIX = "pcv1:";

/**
 * Validates pagination options and returns normalized values.
 *
 * Throws when `limit` is not an integer within `[1, MAX_PAGE_LIMIT]` or when
 * `cursor` is not a well-formed cursor produced by this SDK.
 */
export function normalizePaginationOptions(options: PaginationOptions = {}): {
  cursor: PaginationCursor | null;
  limit: number;
} {
  const limit = options.limit ?? DEFAULT_PAGE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new Error(`pagination limit must be an integer between 1 and ${MAX_PAGE_LIMIT}`);
  }
  const cursor = options.cursor ?? null;
  if (cursor !== null) {
    decodeCursor(cursor);
  }
  return { cursor, limit };
}

/**
 * Encodes an offset into an opaque pagination cursor.
 */
export function encodeCursor(offset: number): PaginationCursor {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error("cursor offset must be a non-negative integer");
  }
  const raw = `${CURSOR_PREFIX}${offset}`;
  return typeof Buffer !== "undefined"
    ? Buffer.from(raw, "utf8").toString("base64url")
    : btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Decodes and validates an opaque pagination cursor, returning its offset.
 * Throws when the cursor is malformed or was not produced by this SDK.
 */
export function decodeCursor(cursor: PaginationCursor): number {
  if (typeof cursor !== "string" || cursor.length === 0) {
    throw new Error("invalid pagination cursor");
  }
  let raw: string;
  try {
    raw = typeof Buffer !== "undefined"
      ? Buffer.from(cursor, "base64url").toString("utf8")
      : atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    throw new Error("invalid pagination cursor");
  }
  if (!raw.startsWith(CURSOR_PREFIX)) {
    throw new Error("invalid pagination cursor");
  }
  const offsetText = raw.slice(CURSOR_PREFIX.length);
  if (!/^\d+$/.test(offsetText)) {
    throw new Error("invalid pagination cursor");
  }
  const offset = Number(offsetText);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("invalid pagination cursor");
  }
  return offset;
}

export interface ChannelVoucher {
  channelId: bigint;
  amount: bigint;
  nonce: bigint;
  signature: Uint8Array;
}

export function channelVoucherPayload(channelId: bigint, amount: bigint, nonce: bigint): Uint8Array {
  const maxU64 = (1n << 64n) - 1n;
  if (
    channelId < 0n || channelId > maxU64 ||
    amount < 0n || amount > (1n << 127n) - 1n ||
    nonce < 0n || nonce > maxU64
  ) {
    throw new Error("channel voucher fields are out of range");
  }
  const domain = new TextEncoder().encode("BEAR_CHANNEL_V1");
  const payload = new Uint8Array(domain.length + 8 + 16 + 8);
  payload.set(domain);
  const view = new DataView(payload.buffer);
  let offset = domain.length;
  view.setBigUint64(offset, channelId, false);
  offset += 8;
  let remainingAmount = amount;
  for (let index = 15; index >= 0; index -= 1) {
    view.setUint8(offset + index, Number(remainingAmount & 0xffn));
    remainingAmount >>= 8n;
  }
  offset += 16;
  view.setBigUint64(offset, nonce, false);
  return payload;
}

export function createChannelVoucher(
  channelId: bigint,
  amount: bigint,
  nonce: bigint,
  voucherKeypair: Keypair,
): ChannelVoucher {
  const payload = channelVoucherPayload(channelId, amount, nonce);
  return {
    channelId,
    amount,
    nonce,
    signature: new Uint8Array(voucherKeypair.sign(payload as Buffer)),
  };
}

export function verifyChannelVoucher(voucher: ChannelVoucher, voucherPublicKey: string): boolean {
  try {
    return Keypair.fromPublicKey(voucherPublicKey).verify(
      channelVoucherPayload(voucher.channelId, voucher.amount, voucher.nonce) as Buffer,
      voucher.signature as Buffer,
    );
  } catch {
    return false;
  }
}

/**
 * Summary of a payment channel, used by paginated listing helpers.
 */
export interface ChannelSummary {
  channelId: bigint;
  voucherPublicKey: string;
  latestNonce: bigint;
  latestAmount: bigint;
  /** Total amount deposited into the channel, including top-ups. */
  totalDeposit?: bigint;
  /** Ledger timestamp (seconds) at which the channel was opened. */
  openedAt?: bigint;
  /** Ledger timestamp (seconds) after which the channel can no longer be used. */
  expiresAt?: bigint;
}

/**
 * Configurable limits applied to newly opened payment channels.
 *
 * - `maxLifetimeSeconds`: maximum allowed lifetime of a new channel, measured
 *   from the opening ledger timestamp. Must be a positive integer.
 * - `maxDeposit`: maximum allowed initial deposit (and cumulative deposit) for
 *   a new channel, expressed in the channel asset's smallest unit. Must be a
 *   non-negative integer.
 */
export interface ChannelLimits {
  maxLifetimeSeconds: bigint;
  maxDeposit: bigint;
}

/**
 * Default channel limits used when the contract has not configured explicit
 * values. These mirror the contract defaults and are intentionally
 * conservative.
 */
export const DEFAULT_CHANNEL_LIMITS: ChannelLimits = {
  maxLifetimeSeconds: 30n * 24n * 60n * 60n, // 30 days
  maxDeposit: (1n << 63n) - 1n,
};

/**
 * Validates channel limit configuration.
 *
 * Throws when `maxLifetimeSeconds` is not a positive integer or when
 * `maxDeposit` is negative.
 */
export function validateChannelLimits(limits: ChannelLimits): ChannelLimits {
  if (limits.maxLifetimeSeconds <= 0n) {
    throw new Error("maxLifetimeSeconds must be a positive integer");
  }
  if (limits.maxDeposit < 0n) {
    throw new Error("maxDeposit must be a non-negative integer");
  }
  return limits;
}

/**
 * Validates that a new channel's lifetime and deposit satisfy the configured
 * limits.
 *
 * Authorization: this is a pure validation helper; the contract enforces the
 * same rules on-chain when a channel is opened. Callers should surface the
 * thrown error before submitting a transaction.
 */
export function assertChannelWithinLimits(
  openedAt: bigint,
  expiresAt: bigint,
  deposit: bigint,
  limits: ChannelLimits = DEFAULT_CHANNEL_LIMITS,
): void {
  validateChannelLimits(limits);
  if (expiresAt <= openedAt) {
    throw new Error("channel expiry must be after its opening time");
  }
  if (expiresAt - openedAt > limits.maxLifetimeSeconds) {
    throw new Error("channel lifetime exceeds configured maximum");
  }
  if (deposit < 0n) {
    throw new Error("channel deposit must be non-negative");
  }
  if (deposit > limits.maxDeposit) {
    throw new Error("channel deposit exceeds configured maximum");
  }
}

/**
 * Validates a top-up amount for an active payment channel.
 *
 * Top-ups increase the channel's total deposit without resetting the channel
 * nonce or settlement history. The amount must be a strictly positive integer
 * that keeps the cumulative deposit within the configured maximum.
 *
 * Authorization: only the channel payer may submit a top-up. This helper does
 * not check authorization; the contract verifies the payer signature on-chain.
 */
export function validateTopUpAmount(
  amount: bigint,
  currentDeposit: bigint,
  limits: ChannelLimits = DEFAULT_CHANNEL_LIMITS,
): bigint {
  validateChannelLimits(limits);
  if (amount <= 0n) {
    throw new Error("top-up amount must be a positive integer");
  }
  if (currentDeposit < 0n) {
    throw new Error("current deposit must be non-negative");
  }
  const nextDeposit = currentDeposit + amount;
  if (nextDeposit > limits.maxDeposit) {
    throw new Error("top-up would exceed configured maximum deposit");
  }
  return nextDeposit;
}

/**
 * Returns whether a channel is still active at the given ledger timestamp.
 *
 * A channel is active while `openedAt <= now < expiresAt`. Top-ups are only
 * permitted on active channels.
 */
export function isChannelActive(
  channel: Pick<ChannelSummary, "openedAt" | "expiresAt">,
  now: bigint,
): boolean {
  if (channel.openedAt === undefined || channel.expiresAt === undefined) {
    return true;
  }
  return now >= channel.openedAt && now < channel.expiresAt;
}

/**
 * Authorization rules for listing payment channels:
 *
 * - Listing is a read-only operation and requires no voucher signature.
 * - Callers may only list channels they are authorized to observe; the source
 *   provider is responsible for enforcing per-account access control before
 *   returning items. This helper never widens visibility beyond the provider.
 * - Cursors are opaque and bound to the listing operation; a cursor from one
 *   listing must not be reused against another. Malformed cursors are rejected
 *   with an error rather than silently restarting from the beginning.
 * - `limit` is validated on every call; out-of-range limits throw.
 */
export function paginateChannels<T>(
  source: readonly T[],
  options: PaginationOptions = {},
): PageResult<T> {
  const { cursor, limit } = normalizePaginationOptions(options);
  const offset = cursor === null ? 0 : decodeCursor(cursor);
  if (offset > source.length) {
    throw new Error("pagination cursor is out of range");
  }
  const items = source.slice(offset, offset + limit);
  const nextOffset = offset + items.length;
  const hasMore = nextOffset < source.length;
  return {
    items,
    nextCursor: hasMore ? encodeCursor(nextOffset) : null,
    hasMore,
  };
}

/**
 * Lists channel summaries with standardized pagination.
 *
 * Authorization: read-only; the caller must already be authorized to observe
 * the provided channels. No signature is required to list.
 */
export function listChannelSummaries(
  channels: readonly ChannelSummary[],
  options: PaginationOptions = {},
): PageResult<ChannelSummary> {
  return paginateChannels(channels, options);
}

/**
 * Lists channel vouchers with standardized pagination.
 *
 * Authorization: read-only; the caller must already be authorized to observe
 * the provided vouchers. No signature is required to list.
 */
export function listChannelVouchers(
  vouchers: readonly ChannelVoucher[],
  options: PaginationOptions = {},
): PageResult<ChannelVoucher> {
  return paginateChannels(vouchers, options);
}