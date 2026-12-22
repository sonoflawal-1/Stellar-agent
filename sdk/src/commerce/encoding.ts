/**
 * ScVal encoding and decoding helpers for custom Soroban contract interactions.
 *
 * Split from commerce.ts (#871) to keep each module under 400 lines.
 * Everything here is re-exported from commerce/index.ts so the public
 * API is unchanged.
 */

import {
  nativeToScVal,
  scValToNative,
  Address,
  xdr,
} from "@stellar/stellar-sdk";

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

/**
 * Encode a `bigint` as a Soroban `i128` ScVal.
 *
 * @param v - The integer value to encode. Must fit in a signed 128-bit integer.
 * @returns An XDR ScVal of type `i128`.
 */
export const i128ToScVal = (v: bigint) => nativeToScVal(v, { type: "i128" });

/**
 * Encode a `bigint` as a Soroban `u128` ScVal.
 *
 * @param v - The integer value to encode. Must fit in an unsigned 128-bit integer.
 * @returns An XDR ScVal of type `u128`.
 */
export const u128ToScVal = (v: bigint) => nativeToScVal(v, { type: "u128" });

/**
 * Encode a `bigint` as a Soroban `u64` ScVal.
 *
 * @param v - The integer value to encode. Must fit in an unsigned 64-bit integer.
 * @returns An XDR ScVal of type `u64`.
 */
export const u64ToScVal = (v: bigint) => nativeToScVal(v, { type: "u64" });

/**
 * Encode a `number` as a Soroban `u32` ScVal.
 *
 * @param v - The integer value to encode. Must be a non-negative 32-bit integer.
 * @returns An XDR ScVal of type `u32`.
 */
export const u32ToScVal = (v: number) => nativeToScVal(v, { type: "u32" });

/**
 * Encode a `string` as a Soroban `Symbol` or `String` ScVal.
 *
 * @param v - The string value to encode.
 * @returns An XDR ScVal of type `string`.
 */
export const strToScVal = (v: string) => nativeToScVal(v, { type: "string" });

/**
 * Encode a Stellar address string (G... or C...) as a Soroban `Address` ScVal.
 *
 * @param v - The Stellar address in StrKey format.
 * @returns An XDR ScVal of type `address`.
 */
export const addrToScVal = (v: string) => new Address(v).toScVal();

/**
 * Encode a 32-byte hash (or any byte buffer) as a Soroban `BytesN<32>` ScVal.
 *
 * @param v - The raw bytes to encode. Must be exactly 32 bytes for `BytesN<32>`.
 * @returns An XDR ScVal of type `bytes`.
 */
export const bytesToScVal = (v: Uint8Array) => nativeToScVal(v, { type: "bytes" });

/**
 * Encode a 32-byte SHA-256 digest as a Soroban `BytesN<32>` ScVal.
 *
 * @param v - The 32-byte digest to encode.
 * @returns An XDR ScVal of type `bytes`.
 * @throws {Error} If `v` is not exactly 32 bytes.
 */
export const sha256ToScVal = (v: Uint8Array): xdr.ScVal => {
  if (v.length !== 32) throw new Error("SHA-256 hash must be exactly 32 bytes");
  return nativeToScVal(v, { type: "bytes" });
};

// ---------------------------------------------------------------------------
// Decoding helpers
// ---------------------------------------------------------------------------

/**
 * Decode a Soroban `i128` ScVal to a `bigint`.
 *
 * @param v - The XDR ScVal to decode.
 * @returns The decoded value as a `bigint` (signed 128-bit integer).
 */
export const i128FromScVal = (v: xdr.ScVal): bigint => BigInt(scValToNative(v) as string);

/**
 * Decode a Soroban `u128` ScVal to a `bigint`.
 *
 * @param v - The XDR ScVal to decode.
 * @returns The decoded value as a `bigint` (unsigned 128-bit integer).
 */
export const u128FromScVal = (v: xdr.ScVal): bigint => BigInt(scValToNative(v) as string);

/**
 * Decode a Soroban `u64` ScVal to a `bigint`.
 *
 * @param v - The XDR ScVal to decode.
 * @returns The decoded value as a `bigint` (unsigned 64-bit integer).
 */
export const u64FromScVal = (v: xdr.ScVal): bigint => BigInt(scValToNative(v) as string);

/**
 * Decode a Soroban `u32` ScVal to a `number`.
 *
 * @param v - The XDR ScVal to decode.
 * @returns The decoded value as a `number` (unsigned 32-bit integer).
 */
export const u32FromScVal = (v: xdr.ScVal): number => Number(scValToNative(v));

/**
 * Decode a Soroban `String` or `Symbol` ScVal to a JS `string`.
 *
 * @param v - The XDR ScVal to decode.
 * @returns The decoded value as a `string`.
 */
export const strFromScVal = (v: xdr.ScVal): string => scValToNative(v) as string;

/**
 * Decode a Soroban `Address` ScVal to a Stellar StrKey string (G... or C...).
 *
 * @param v - The XDR ScVal of type `address` to decode.
 * @returns The decoded Stellar address in StrKey format.
 */
export const addrFromScVal = (v: xdr.ScVal): string => Address.fromScVal(v).toString();

// ---------------------------------------------------------------------------
// Deliverable hash
// ---------------------------------------------------------------------------

/**
 * Compute the SHA-256 digest of a deliverable payload.
 *
 * Uses the Web Crypto API (`crypto.subtle.digest`) when available (browsers,
 * Deno, modern Node) and falls back to `node:crypto` otherwise.
 *
 * @param payload - The deliverable content to hash (buffer or string).
 * @returns A promise resolving to the 32-byte SHA-256 digest.
 */
export const computeDeliverableHash = async (
  payload: Uint8Array | ArrayBuffer | string,
): Promise<Uint8Array> => {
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
};
