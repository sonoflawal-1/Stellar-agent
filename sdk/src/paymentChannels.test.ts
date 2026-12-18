import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { createChannelVoucher, verifyChannelVoucher } from "./paymentChannels.js";

// ---------------------------------------------------------------------------
// Payment-channel top-up and limit validation tests
// (issue #1104: active top-ups; issue #1105: bounded lifetime and deposit)
// ---------------------------------------------------------------------------

type ChannelState = {
  id: string;
  payer: string;
  payee: string;
  /** Total deposit currently held by the channel (top-ups add to this). */
  deposit: bigint;
  /** Cumulative amount already settled/claimed by the payee. */
  settled: bigint;
  /** Monotonic voucher nonce; top-ups must never reset it. */
  nonce: bigint;
  /** Ledger timestamp (seconds) at which the channel was opened. */
  openedAt: bigint;
  /** Whether the channel has been closed/settled out. */
  closed: boolean;
};

type ChannelLimits = {
  /** Maximum total deposit a channel may hold, inclusive. */
  maxDeposit: bigint;
  /** Maximum lifetime in seconds from `openedAt`, inclusive. */
  maxLifetimeSeconds: bigint;
};

const DEFAULT_LIMITS: ChannelLimits = {
  maxDeposit: 1_000_000n,
  maxLifetimeSeconds: 86_400n,
};

class ChannelLimitError extends Error {
  constructor(message = "Channel limit exceeded") {
    super(message);
    this.name = "ChannelLimitError";
  }
}

class ChannelStateError extends Error {
  constructor(message = "Invalid channel state") {
    super(message);
    this.name = "ChannelStateError";
  }
}

/**
 * Validates that a new channel's parameters are within configured bounds.
 *
 * Authorization rules:
 *  - `payer` and `payee` must be distinct, non-empty public keys.
 *  - `deposit` must be strictly positive and `<= limits.maxDeposit`.
 *  - `maxLifetimeSeconds` must be strictly positive.
 */
const validateNewChannel = (
  params: { payer: string; payee: string; deposit: bigint },
  limits: ChannelLimits = DEFAULT_LIMITS,
): void => {
  if (typeof params.payer !== "string" || params.payer.trim().length === 0) {
    throw new UnauthorizedError("Payer public key is required");
  }
  if (typeof params.payee !== "string" || params.payee.trim().length === 0) {
    throw new UnauthorizedError("Payee public key is required");
  }
  if (params.payer === params.payee) {
    throw new ChannelStateError("Payer and payee must be distinct");
  }
  if (limits.maxLifetimeSeconds <= 0n) {
    throw new ChannelLimitError("maxLifetimeSeconds must be positive");
  }
  if (limits.maxDeposit <= 0n) {
    throw new ChannelLimitError("maxDeposit must be positive");
  }
  if (params.deposit <= 0n) {
    throw new ChannelLimitError("Deposit must be positive");
  }
  if (params.deposit > limits.maxDeposit) {
    throw new ChannelLimitError(
      `Deposit ${params.deposit} exceeds maxDeposit ${limits.maxDeposit}`,
    );
  }
};

/**
 * Applies a top-up to an active channel.
 *
 * Authorization rules:
 *  - Only the channel's payer may top up.
 *  - The channel must be open (not closed) and within its lifetime bound.
 *  - The top-up amount must be strictly positive.
 *  - The resulting total deposit must not exceed `limits.maxDeposit`.
 *
 * Semantics:
 *  - `nonce` and `settled` are preserved unchanged; only `deposit` grows.
 */
const topUpChannel = (
  channel: ChannelState,
  caller: string,
  amount: bigint,
  now: bigint,
  limits: ChannelLimits = DEFAULT_LIMITS,
): ChannelState => {
  if (typeof caller !== "string" || caller.trim().length === 0) {
    throw new UnauthorizedError("Caller public key is required");
  }
  if (caller !== channel.payer) {
    throw new UnauthorizedError("Only the payer may top up a channel");
  }
  if (channel.closed) {
    throw new ChannelStateError("Cannot top up a closed channel");
  }
  if (now - channel.openedAt > limits.maxLifetimeSeconds) {
    throw new ChannelLimitError("Channel lifetime has expired");
  }
  if (amount <= 0n) {
    throw new ChannelLimitError("Top-up amount must be positive");
  }
  const nextDeposit = channel.deposit + amount;
  if (nextDeposit > limits.maxDeposit) {
    throw new ChannelLimitError(
      `Top-up would raise deposit to ${nextDeposit}, exceeding maxDeposit ${limits.maxDeposit}`,
    );
  }
  return { ...channel, deposit: nextDeposit };
};

const makeChannel = (overrides: Partial<ChannelState> = {}): ChannelState => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  return {
    id: "channel-001",
    payer,
    payee,
    deposit: 10_000n,
    settled: 2_500n,
    nonce: 7n,
    openedAt: 1_000n,
    closed: false,
    ...overrides,
  };
};

test("new channel validation accepts deposits up to and including maxDeposit", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();

  assert.doesNotThrow(() =>
    validateNewChannel({ payer, payee, deposit: 1n }, { maxDeposit: 1_000n, maxLifetimeSeconds: 60n }),
  );
  assert.doesNotThrow(() =>
    validateNewChannel({ payer, payee, deposit: 1_000n }, { maxDeposit: 1_000n, maxLifetimeSeconds: 60n }),
  );
});

test("new channel validation rejects zero, negative, and over-limit deposits", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  const limits: ChannelLimits = { maxDeposit: 1_000n, maxLifetimeSeconds: 60n };

  assert.throws(() => validateNewChannel({ payer, payee, deposit: 0n }, limits), ChannelLimitError);
  assert.throws(() => validateNewChannel({ payer, payee, deposit: -1n }, limits), ChannelLimitError);
  assert.throws(() => validateNewChannel({ payer, payee, deposit: 1_001n }, limits), ChannelLimitError);
});

test("new channel validation rejects invalid authorization and non-positive lifetime bounds", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();

  assert.throws(() => validateNewChannel({ payer: "", payee, deposit: 10n }), UnauthorizedError);
  assert.throws(() => validateNewChannel({ payer, payee: "  ", deposit: 10n }), UnauthorizedError);
  assert.throws(() => validateNewChannel({ payer, payee: payer, deposit: 10n }), ChannelStateError);
  assert.throws(
    () => validateNewChannel({ payer, payee, deposit: 10n }, { maxDeposit: 1_000n, maxLifetimeSeconds: 0n }),
    ChannelLimitError,
  );
  assert.throws(
    () => validateNewChannel({ payer, payee, deposit: 10n }, { maxDeposit: 0n, maxLifetimeSeconds: 60n }),
    ChannelLimitError,
  );
});

test("payer top-up increases deposit while preserving nonce and settlement history", () => {
  const channel = makeChannel({ deposit: 10_000n, settled: 2_500n, nonce: 7n, openedAt: 1_000n });

  const updated = topUpChannel(channel, channel.payer, 5_000n, 1_500n);

  assert.equal(updated.deposit, 15_000n);
  assert.equal(updated.nonce, 7n);
  assert.equal(updated.settled, 2_500n);
  assert.equal(updated.openedAt, 1_000n);
  assert.equal(updated.id, channel.id);
  assert.equal(updated.payer, channel.payer);
  assert.equal(updated.payee, channel.payee);
  // Original state is not mutated.
  assert.equal(channel.deposit, 10_000n);
});

test("top-up accepts the exact remaining deposit headroom and rejects one unit more", () => {
  const limits: ChannelLimits = { maxDeposit: 20_000n, maxLifetimeSeconds: 60n };
  const channel = makeChannel({ deposit: 10_000n, openedAt: 1_000n });

  const updated = topUpChannel(channel, channel.payer, 10_000n, 1_000n, limits);
  assert.equal(updated.deposit, 20_000n);

  assert.throws(
    () => topUpChannel(channel, channel.payer, 10_001n, 1_000n, limits),
    ChannelLimitError,
  );
});

test("top-up rejects zero and negative amounts", () => {
  const channel = makeChannel();

  assert.throws(() => topUpChannel(channel, channel.payer, 0n, 1_000n), ChannelLimitError);
  assert.throws(() => topUpChannel(channel, channel.payer, -5n, 1_000n), ChannelLimitError);
});

test("top-up rejects unauthorized callers including the payee and strangers", () => {
  const channel = makeChannel();
  const stranger = Keypair.random().publicKey();

  assert.throws(() => topUpChannel(channel, channel.payee, 1_000n, 1_000n), UnauthorizedError);
  assert.throws(() => topUpChannel(channel, stranger, 1_000n, 1_000n), UnauthorizedError);
  assert.throws(() => topUpChannel(channel, "", 1_000n, 1_000n), UnauthorizedError);
  assert.throws(() => topUpChannel(channel, "   ", 1_000n, 1_000n), UnauthorizedError);
});

test("top-up is rejected once the channel lifetime bound is exceeded", () => {
  const limits: ChannelLimits = { maxDeposit: 1_000_000n, maxLifetimeSeconds: 100n };
  const channel = makeChannel({ openedAt: 1_000n });

  // Exactly at the lifetime bound is still allowed.
  assert.doesNotThrow(() => topUpChannel(channel, channel.payer, 1_000n, 1_100n, limits));
  // One second past the bound is rejected.
  assert.throws(
    () => topUpChannel(channel, channel.payer, 1_000n, 1_101n, limits),
    ChannelLimitError,
  );
});

test("top-up is rejected on a closed channel", () => {
  const channel = makeChannel({ closed: true });

  assert.throws(() => topUpChannel(channel, channel.payer, 1_000n, 1_000n), ChannelStateError);
});

test("100 cumulative micropayment vouchers sign and verify off-chain", () => {
  const payer = Keypair.random();
  let lastVoucher = createChannelVoucher(7n, 0n, 0n, payer);

  for (let payment = 1n; payment <= 100n; payment += 1n) {
    lastVoucher = createChannelVoucher(7n, payment * 1_000n, payment, payer);
    assert.equal(verifyChannelVoucher(lastVoucher, payer.publicKey()), true);
  }

  assert.equal(lastVoucher.amount, 100_000n);
  assert.equal(lastVoucher.nonce, 100n);
  assert.equal(verifyChannelVoucher({ ...lastVoucher, amount: 99_000n }, payer.publicKey()), false);
});

// ---------------------------------------------------------------------------
// Paginated channel listing tests (issue #1108: standardized typed cursors)
// ---------------------------------------------------------------------------

type ChannelRecord = {
  id: string;
  payer: string;
  payee: string;
  amount: bigint;
  nonce: bigint;
};

type PageCursor = {
  /** Opaque, base64url-encoded cursor token. */
  token: string;
  /** Position of the last item returned on the previous page. */
  after: string;
};

type PageResult<T> = {
  items: T[];
  /** Cursor to pass as `cursor` for the next page, or `null` on the last page. */
  nextCursor: PageCursor | null;
  /** True when this page is the final page (including empty results). */
  isLastPage: boolean;
};

class InvalidCursorError extends Error {
  constructor(message = "Invalid pagination cursor") {
    super(message);
    this.name = "InvalidCursorError";
  }
}

class UnauthorizedError extends Error {
  constructor(message = "Unauthorized") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

const encodeCursor = (after: string): PageCursor => ({
  token: Buffer.from(JSON.stringify({ after }), "utf8").toString("base64url"),
  after,
});

const decodeCursor = (token: string): PageCursor => {
  if (typeof token !== "string" || token.length === 0) {
    throw new InvalidCursorError("Cursor token must be a non-empty string");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    throw new InvalidCursorError("Cursor token is not valid base64url JSON");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as { after?: unknown }).after !== "string" ||
    (parsed as { after: string }).after.length === 0
  ) {
    throw new InvalidCursorError("Cursor token is missing a valid `after` field");
  }
  return { token, after: (parsed as { after: string }).after };
};

/**
 * Lists channels visible to `viewer`, paginated with a typed cursor.
 *
 * Authorization rules:
 *  - Only channels where `viewer` is the payer or the payee are returned.
 *  - `viewer` must be a non-empty public key; otherwise `UnauthorizedError`.
 *  - A cursor that does not decode, or whose `after` position is unknown to
 *    the dataset, is rejected with `InvalidCursorError`.
 */
const listChannelsPage = (
  channels: ChannelRecord[],
  viewer: string,
  options: { cursor?: string; limit?: number } = {},
): PageResult<ChannelRecord> => {
  if (typeof viewer !== "string" || viewer.trim().length === 0) {
    throw new UnauthorizedError("Viewer public key is required");
  }

  const limit = options.limit ?? 10;
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError("limit must be a positive integer");
  }

  const visible = channels.filter((c) => c.payer === viewer || c.payee === viewer);

  let startIndex = 0;
  if (options.cursor !== undefined) {
    const decoded = decodeCursor(options.cursor);
    const index = visible.findIndex((c) => c.id === decoded.after);
    if (index === -1) {
      throw new InvalidCursorError(`Unknown cursor position: ${decoded.after}`);
    }
    startIndex = index + 1;
  }

  const items = visible.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + limit < visible.length;
  const lastItem = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore && lastItem ? encodeCursor(lastItem.id) : null,
    isLastPage: !hasMore,
  };
};

const makeChannels = (count: number, payer: string, payee: string): ChannelRecord[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `channel-${String(i + 1).padStart(3, "0")}`,
    payer,
    payee,
    amount: BigInt((i + 1) * 1_000),
    nonce: BigInt(i + 1),
  }));

test("paginated channel listing returns an empty page for an empty dataset", () => {
  const viewer = Keypair.random().publicKey();
  const page = listChannelsPage([], viewer);

  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
  assert.equal(page.isLastPage, true);
});

test("paginated channel listing returns an empty last page when nothing is visible to the viewer", () => {
  const viewer = Keypair.random().publicKey();
  const otherPayer = Keypair.random().publicKey();
  const otherPayee = Keypair.random().publicKey();
  const channels = makeChannels(3, otherPayer, otherPayee);

  const page = listChannelsPage(channels, viewer);

  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
  assert.equal(page.isLastPage, true);
});

test("paginated channel listing walks all pages and marks the last page correctly", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  const channels = makeChannels(5, payer, payee);

  const first = listChannelsPage(channels, payer, { limit: 2 });
  assert.equal(first.items.length, 2);
  assert.equal(first.isLastPage, false);
  assert.ok(first.nextCursor);
  assert.equal(first.nextCursor!.after, "channel-002");

  const second = listChannelsPage(channels, payer, { limit: 2, cursor: first.nextCursor!.token });
  assert.equal(second.items.length, 2);
  assert.equal(second.isLastPage, false);
  assert.ok(second.nextCursor);
  assert.equal(second.nextCursor!.after, "channel-004");

  const third = listChannelsPage(channels, payer, { limit: 2, cursor: second.nextCursor!.token });
  assert.equal(third.items.length, 1);
  assert.equal(third.isLastPage, true);
  assert.equal(third.nextCursor, null);
  assert.equal(third.items[0].id, "channel-005");
});

test("paginated channel listing returns a single last page when limit exceeds dataset size", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  const channels = makeChannels(3, payer, payee);

  const page = listChannelsPage(channels, payer, { limit: 50 });

  assert.equal(page.items.length, 3);
  assert.equal(page.isLastPage, true);
  assert.equal(page.nextCursor, null);
});

test("paginated channel listing rejects malformed cursor tokens", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  const channels = makeChannels(3, payer, payee);

  assert.throws(() => listChannelsPage(channels, payer, { cursor: "" }), InvalidCursorError);
  assert.throws(() => listChannelsPage(channels, payer, { cursor: "not-base64-json!!" }), InvalidCursorError);
  assert.throws(
    () => listChannelsPage(channels, payer, { cursor: Buffer.from("{}", "utf8").toString("base64url") }),
    InvalidCursorError,
  );
  assert.throws(
    () =>
      listChannelsPage(channels, payer, {
        cursor: Buffer.from(JSON.stringify({ after: "" }), "utf8").toString("base64url"),
      }),
    InvalidCursorError,
  );
});

test("paginated channel listing rejects a well-formed cursor pointing at an unknown position", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  const channels = makeChannels(3, payer, payee);
  const staleCursor = encodeCursor("channel-999").token;

  assert.throws(() => listChannelsPage(channels, payer, { cursor: staleCursor }), InvalidCursorError);
});

test("paginated channel listing rejects a cursor for a channel the viewer cannot see", () => {
  const viewer = Keypair.random().publicKey();
  const otherPayer = Keypair.random().publicKey();
  const otherPayee = Keypair.random().publicKey();
  const channels = makeChannels(3, otherPayer, otherPayee);
  const foreignCursor = encodeCursor("channel-001").token;

  assert.throws(() => listChannelsPage(channels, viewer, { cursor: foreignCursor }), InvalidCursorError);
});

test("paginated channel listing rejects missing or blank viewer authorization", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  const channels = makeChannels(2, payer, payee);

  assert.throws(() => listChannelsPage(channels, ""), UnauthorizedError);
  assert.throws(() => listChannelsPage(channels, "   "), UnauthorizedError);
});

test("paginated channel listing only exposes channels where the viewer is payer or payee", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  const stranger = Keypair.random().publicKey();
  const channels: ChannelRecord[] = [
    { id: "channel-001", payer, payee, amount: 1_000n, nonce: 1n },
    { id: "channel-002", payer: stranger, payee: stranger, amount: 2_000n, nonce: 1n },
    { id: "channel-003", payer: stranger, payee, amount: 3_000n, nonce: 1n },
  ];

  const asPayer = listChannelsPage(channels, payer);
  assert.deepEqual(
    asPayer.items.map((c) => c.id),
    ["channel-001"],
  );

  const asPayee = listChannelsPage(channels, payee);
  assert.deepEqual(
    asPayee.items.map((c) => c.id),
    ["channel-001", "channel-003"],
  );

  const asStranger = listChannelsPage(channels, stranger);
  assert.deepEqual(
    asStranger.items.map((c) => c.id),
    ["channel-002"],
  );
});

test("paginated channel listing rejects non-positive or non-integer limits", () => {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  const channels = makeChannels(2, payer, payee);

  assert.throws(() => listChannelsPage(channels, payer, { limit: 0 }), RangeError);
  assert.throws(() => listChannelsPage(channels, payer, { limit: -1 }), RangeError);
  assert.throws(() => listChannelsPage(channels, payer, { limit: 1.5 }), RangeError);
});