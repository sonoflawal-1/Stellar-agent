import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { createChannelVoucher, verifyChannelVoucher } from "./paymentChannels.js";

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