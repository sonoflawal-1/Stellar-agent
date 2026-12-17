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