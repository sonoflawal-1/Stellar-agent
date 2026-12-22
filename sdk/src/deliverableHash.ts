/**
 * SHA-256 deliverable payload content hash helpers (#706).
 *
 * Provides a cross-platform (Node, browser, Deno) SHA-256 hasher and
 * verifier for deliverable content submitted to the agentic-commerce contract.
 */

/** Accepted input types for {@link computeDeliverableHash}. */
export type DeliverableHashInput = Uint8Array | ArrayBuffer | string;

/**
 * Compute the SHA-256 digest of a deliverable payload.
 *
 * Uses the Web Crypto API when available and falls back to `node:crypto`.
 *
 * @param payload - The deliverable content to hash.
 * @returns A promise resolving to the 32-byte SHA-256 digest.
 */
export async function computeDeliverableHash(
  payload: DeliverableHashInput,
): Promise<Uint8Array> {
  let bytes: Uint8Array;
  if (typeof payload === "string") {
    bytes = new TextEncoder().encode(payload);
  } else if (payload instanceof Uint8Array) {
    bytes = payload;
  } else {
    bytes = new Uint8Array(payload);
  }

  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", bytes);
    return new Uint8Array(digest);
  }

  const nodeCrypto = await import("node:crypto");
  const digest = nodeCrypto.createHash("sha256").update(bytes).digest();
  return new Uint8Array(digest);
}

/**
 * Verify that a deliverable payload matches its expected SHA-256 hash.
 *
 * @param payload - The deliverable content to verify.
 * @param expected - The expected 32-byte SHA-256 digest.
 * @returns `true` when the hash matches, `false` otherwise.
 */
export async function verifyDeliverableHash(
  payload: DeliverableHashInput,
  expected: Uint8Array,
): Promise<boolean> {
  const actual = await computeDeliverableHash(payload);
  if (actual.length !== expected.length) return false;
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) return false;
  }
  return true;
}
