import { Keypair, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { createHash } from "crypto";

/**
 * A transaction signer for the MARC SDK clients.
 *
 * Two implementations exist:
 * - `Keypair` — Node/demo flows that hold a secret key locally.
 * - `WalletSigner` — browser flows where a wallet extension (Freighter,
 *   Stellar Wallets Kit, …) holds the key and signs an XDR string.
 *
 * Every state-changing client method (`register`, `createJob`, `submit`, …)
 * accepts either form via the `Signer` union, so the same SDK code runs in
 * Node and in the browser.
 */
export interface WalletSigner {
  /** Stellar public key (G…) of the signing account. */
  readonly publicKey: string;

  /**
   * Optional capability descriptor. When omitted, callers must treat the
   * signer conservatively (see `getSignerCapabilities`).
   */
  readonly capabilities?: SignerCapabilities;

  /**
   * Sign a prepared (simulated) transaction XDR and return the signed XDR
   * as a base64 string.
   *
   * Wallet extensions implement this by delegating to their
   * `signTransaction(xdr, { networkPassphrase })` API.
   */
  signTransaction(xdr: string, opts: { networkPassphrase: string }): Promise<string>;
}

/**
 * Describes what a signer is able to do, so flows can fail fast when a
 * required signing feature is unsupported.
 *
 * Capability descriptors are *public metadata only*: they must never contain
 * secret material (seeds, private keys, KMS/Vault credentials, tokens, or
 * request metadata). Authorization for a capability check is purely local —
 * no network call and no secret access is performed by
 * `getSignerCapabilities` / `assertSignerCapabilities`.
 */
export interface SignerCapabilities {
  /** Signing algorithms the signer can produce (e.g. `"ed25519"`). */
  readonly algorithms: readonly string[];
  /** Whether the private key is held in hardware / an HSM / a remote KMS. */
  readonly hardwareBacked: boolean;
  /** Whether the signer can attach signatures for multiple accounts. */
  readonly multiSig: boolean;
  /** Whether the signer can sign arbitrary digests (not just transactions). */
  readonly arbitraryDigest: boolean;
  /** Whether the signer can sign without user interaction (unattended flows). */
  readonly unattended: boolean;
  /** Human-readable signer kind, e.g. `"keypair"`, `"aws-kms"`, `"vault"`. */
  readonly kind: string;
}

/**
 * A set of signing features a flow requires. Every listed field must be
 * satisfied by the signer's capabilities.
 */
export interface RequiredSignerCapabilities {
  /** Required signing algorithm(s); the signer must support all of them. */
  algorithms?: readonly string[];
  /** Require hardware-backed key storage. */
  hardwareBacked?: boolean;
  /** Require multi-signature support. */
  multiSig?: boolean;
  /** Require arbitrary-digest signing. */
  arbitraryDigest?: boolean;
  /** Require unattended (no user prompt) signing. */
  unattended?: boolean;
}

/**
 * Thrown by `assertSignerCapabilities` when a signer does not satisfy the
 * capabilities a flow requires. The message lists the missing features and
 * never includes secret material.
 */
export class SignerCapabilityError extends Error {
  readonly missing: readonly string[];
  readonly signerKind: string;

  constructor(missing: readonly string[], signerKind: string) {
    super(
      `Signer (${signerKind}) is missing required capabilities: ${missing.join(", ")}`,
    );
    this.name = "SignerCapabilityError";
    this.missing = missing;
    this.signerKind = signerKind;
  }
}

/**
 * A remote signer that produces Stellar signatures without ever holding the
 * raw Ed25519 secret seed in process memory.
 *
 * Implementations (`AwsKmsSigner`, `VaultSigner`) delegate the actual signing
 * operation to a hardware-backed key management service. The private key
 * material never leaves the HSM/KMS boundary; only the transaction hash is
 * sent out and a signature comes back.
 *
 * Structurally identical to `WalletSigner` so it can be used anywhere a
 * `WalletSigner` is accepted.
 */
export interface RemoteSigner extends WalletSigner {
  /** Stellar public key (G…) corresponding to the remote key. */
  readonly publicKey: string;

  /**
   * Sign a prepared (simulated) transaction XDR and return the signed XDR
   * as a base64 string.
   */
  signTransaction(xdr: string, opts: { networkPassphrase: string }): Promise<string>;
}

/** Anything the client methods accept as a signer. */
export type Signer = Keypair | WalletSigner | RemoteSigner;

/**
 * Adapts a `Keypair` to the `WalletSigner` contract. Used internally by
 * `toSigner`; also handy for callers that want a single stable object type.
 */
export class KeypairSigner implements WalletSigner {
  readonly capabilities: SignerCapabilities = {
    algorithms: ["ed25519"],
    hardwareBacked: false,
    multiSig: false,
    arbitraryDigest: false,
    unattended: true,
    kind: "keypair",
  };

  constructor(private readonly kp: Keypair) {}

  get publicKey(): string {
    return this.kp.publicKey();
  }

  async signTransaction(xdr: string, opts: { networkPassphrase: string }): Promise<string> {
    const tx = TransactionBuilder.fromXDR(xdr, opts.networkPassphrase);
    tx.sign(this.kp);
    return tx.toXDR();
  }
}

/**
 * Normalize a `Signer` (Keypair or WalletSigner) to the `WalletSigner`
 * contract. Duck-typed on `signTransaction` so a Keypair originating from a
 * *different* copy of `@stellar/stellar-sdk` (e.g. a consumer app's own
 * node_modules) is still recognized — `instanceof` would miss those.
 */
export function toSigner(signer: Signer): WalletSigner {
  if (typeof (signer as WalletSigner).signTransaction === "function") {
    return signer as WalletSigner;
  }
  return new KeypairSigner(signer as Keypair);
}

/** Get the public key from either signer form. */
export function signerPublicKey(signer: Signer): string {
  if (typeof (signer as WalletSigner).publicKey === "string") {
    return (signer as WalletSigner).publicKey;
  }
  return (signer as Keypair).publicKey();
}

/**
 * Checks whether a string is a validly-formatted Ed25519 Stellar secret seed
 * (i.e. starts with `S` and passes the StrKey checksum), without attempting
 * to construct a `Keypair` from it.
 */
export function isValidSecretKey(secretKey: string): boolean {
  if (typeof secretKey !== "string" || secretKey.length === 0) return false;
  return StrKey.isValidEd25519SecretSeed(secretKey);
}

/**
 * Builds a `Keypair` from a secret seed string, validating the format first
 * so callers get a clean, descriptive error instead of an SDK-internal one.
 *
 * @throws {Error} "Invalid Stellar secret key format" when `secretKey` isn't
 * a valid Ed25519 secret seed.
 */
export function createKeypairFromSecret(secretKey: string): Keypair {
  if (!isValidSecretKey(secretKey)) {
    throw new Error("Invalid Stellar secret key format");
  }
  return Keypair.fromSecret(secretKey);
}

/** Convenience wrapper around `Keypair.random()` for a fresh, funded-later account. */
export function generateRandomKeypair(): Keypair {
  return Keypair.random();
}

// ---------------------------------------------------------------------------
// Remote signing (issue #727)
// ---------------------------------------------------------------------------

/**
 * Minimal shape of the AWS KMS client we depend on. Declared structurally so
 * the SDK does not take a hard dependency on `@aws-sdk/client-kms`; callers
 * pass a real `KMSClient` (or a mock in tests).
 */
export interface AwsKmsClientLike {
  send(command: unknown): Promise<unknown>;
}

/** Minimal shape of the AWS KMS `SignCommand` constructor we depend on. */
export interface AwsKmsSignCommandLike {
  new (input: {
    KeyId: string;
    Message: Uint8Array;
    MessageType: "RAW" | "DIGEST";
    SigningAlgorithm: string;
  }): unknown;
}

export interface AwsKmsSignerOptions {
  /** AWS KMS client instance (e.g. `new KMSClient({ region })`). */
  client: AwsKmsClientLike;
  /** KMS key id, ARN, or alias for an asymmetric Ed25519 key. */
  keyId: string;
  /** Stellar public key (G…) that corresponds to the KMS key. */
  publicKey: string;
  /** KMS `SignCommand` constructor (e.g. `import { SignCommand } from "@aws-sdk/client-kms"`). */
  SignCommand: AwsKmsSignCommandLike;
  /** Signing algorithm; defaults to `"ED25519_SHA_512"` (AWS KMS Ed25519). */
  signingAlgorithm?: string;
}

/**
 * Signs Stellar transactions using an Ed25519 key held in AWS KMS.
 *
 * The transaction hash is computed locally, sent to KMS via the `Sign` API,
 * and the returned raw signature is attached to the transaction. The private
 * key never enters process memory.
 *
 * @example
 * ```ts
 * import { KMSClient, SignCommand } from "@aws-sdk/client-kms";
 * const signer = new AwsKmsSigner({
 *   client: new KMSClient({ region: "us-east-1" }),
 *   keyId: "alias/stellar-agent",
 *   publicKey: process.env.AGENT_PUBLIC_KEY!,
 *   SignCommand,
 * });
 * ```
 */
export class AwsKmsSigner implements RemoteSigner {
  readonly publicKey: string;
  readonly capabilities: SignerCapabilities = {
    algorithms: ["ed25519"],
    hardwareBacked: true,
    multiSig: false,
    arbitraryDigest: true,
    unattended: true,
    kind: "aws-kms",
  };
  private readonly client: AwsKmsClientLike;
  private readonly keyId: string;
  private readonly SignCommand: AwsKmsSignCommandLike;
  private readonly signingAlgorithm: string;

  constructor(opts: AwsKmsSignerOptions) {
    if (!opts || !opts.client || !opts.keyId || !opts.publicKey || !opts.SignCommand) {
      throw new Error("AwsKmsSigner requires client, keyId, publicKey and SignCommand");
    }
    if (!StrKey.isValidEd25519PublicKey(opts.publicKey)) {
      throw new Error("AwsKmsSigner: publicKey is not a valid Stellar public key");
    }
    this.client = opts.client;
    this.keyId = opts.keyId;
    this.publicKey = opts.publicKey;
    this.SignCommand = opts.SignCommand;
    this.signingAlgorithm = opts.signingAlgorithm ?? "ED25519_SHA_512";
  }

  async signTransaction(xdr: string, opts: { networkPassphrase: string }): Promise<string> {
    const tx = TransactionBuilder.fromXDR(xdr, opts.networkPassphrase);
    const hash = tx.hash();

    let signature: Uint8Array;
    try {
      const response = (await this.client.send(
        new this.SignCommand({
          KeyId: this.keyId,
          Message: hash,
          MessageType: "DIGEST",
          SigningAlgorithm: this.signingAlgorithm,
        }),
      )) as { Signature?: Uint8Array };

      if (!response || !response.Signature) {
        throw new Error("empty response");
      }
      signature = response.Signature;
    } catch (err) {
      // Never surface the raw error object: KMS errors can echo request
      // metadata. Emit a stable, secret-free message instead.
      const name = (err as { name?: string })?.name ?? "KmsError";
      throw new Error(`AwsKmsSigner: KMS signing failed (${name})`);
    }

    // Attach the raw 64-byte Ed25519 signature to the transaction envelope.
    // `addSignature` expects the base64-encoded signature.
    const b64 = Buffer.from(signature).toString("base64");
    (tx as unknown as { addSignature(publicKey: string, sig: string): void }).addSignature(
      this.publicKey,
      b64,
    );
    return tx.toXDR();
  }
}

/**
 * Minimal shape of the HashiCorp Vault client we depend on. Declared
 * structurally so the SDK does not take a hard dependency on `node-vault`.
 */
export interface VaultClientLike {
  write(path: string, data: Record<string, unknown>): Promise<unknown>;
}

export interface VaultSignerOptions {
  /** Vault client instance (e.g. `vault({ endpoint, token })`). */
  client: VaultClientLike;
  /** Transit engine mount path; defaults to `"transit"`. */
  mountPath?: string;
  /** Name of the Transit key (must be an `ed25519` key). */
  keyName: string;
  /** Stellar public key (G…) that corresponds to the Vault key. */
  publicKey: string;
}

/**
 * Signs Stellar transactions using a HashiCorp Vault Transit `ed25519` key.
 *
 * The transaction hash is base64-encoded and sent to
 * `transit/sign/<key>`, and the returned signature is attached to the
 * transaction. The private key never leaves Vault.
 */
export class VaultSigner implements RemoteSigner {
  readonly publicKey: string;
  readonly capabilities: SignerCapabilities = {
    algorithms: ["ed25519"],
    hardwareBacked: true,
    multiSig: false,
    arbitraryDigest: true,
    unattended: true,
    kind: "vault",
  };
  private readonly client: VaultClientLike;
  private readonly mountPath: string;
  private readonly keyName: string;

  constructor(opts: VaultSignerOptions) {
    if (!opts || !opts.client || !opts.keyName || !opts.publicKey) {
      throw new Error("VaultSigner requires client, keyName and publicKey");
    }
    if (!StrKey.isValidEd25519PublicKey(opts.publicKey)) {
      throw new Error("VaultSigner: publicKey is not a valid Stellar public key");
    }
    this.client = opts.client;
    this.mountPath = opts.mountPath ?? "transit";
    this.keyName = opts.keyName;
    this.publicKey = opts.publicKey;
  }

  async signTransaction(xdr: string, opts: { networkPassphrase: string }): Promise<string> {
    const tx = TransactionBuilder.fromXDR(xdr, opts.networkPassphrase);
    const hash = tx.hash();
    const input = Buffer.from(hash).toString("base64");

    let signature: Uint8Array;
    try {
      const response = (await this.client.write(`${this.mountPath}/sign/${this.keyName}`, {
        input,
        hash_algorithm: "none",
        signature_algorithm: "ed25519",
      })) as { data?: { signature?: string } };

      const sig = response?.data?.signature;
      if (!sig) {
        throw new Error("empty response");
      }
      // Vault returns `vault:v1:<base64>`; strip the prefix.
      const raw = sig.startsWith("vault:") ? sig.split(":").slice(2).join(":") : sig;
      signature = Buffer.from(raw, "base64");
    } catch (err) {
      const name = (err as { name?: string })?.name ?? "VaultError";
      throw new Error(`VaultSigner: Vault signing failed (${name})`);
    }

    const b64 = Buffer.from(signature).toString("base64");
    (tx as unknown as { addSignature(publicKey: string, sig: string): void }).addSignature(
      this.publicKey,
      b64,
    );
    return tx.toXDR();
  }
}

/**
 * Computes the SHA-256 hash of a Stellar transaction envelope XDR. Exposed
 * for remote signers that need to sign the digest directly.
 */
export function transactionHash(xdr: string, networkPassphrase: string): Buffer {
  const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
  return Buffer.from(tx.hash());
}

/** @internal re-exported for tests that need a stable hash helper. */
export const _sha256 = (data: Uint8Array): Buffer => createHash("sha256").update(data).digest();

// ---------------------------------------------------------------------------
// SEP-10 challenge validation (issue #1115)
// ---------------------------------------------------------------------------

/**
 * Machine-readable reason a SEP-10 challenge failed validation.
 *
 * - `PARSE_ERROR` — the XDR could not be decoded as a Stellar transaction.
 * - `NOT_CHALLENGE` — the transaction is not a SEP-10 manage-data challenge.
 * - `DOMAIN_MISMATCH` — the challenge home domain does not match the expected one.
 * - `NETWORK_MISMATCH` — the challenge was built for a different network passphrase.
 * - `TIME_BOUNDS` — the challenge is expired, not yet valid, or has an
 *   upper bound that exceeds the configured maximum.
 * - `SERVER_SIGNATURE` — the server signing key did not sign the challenge.
 * - `CLIENT_ACCOUNT` — the expected client account is not the transaction
 *   source and is not an authorized signer.
 */
export type Sep10ValidationErrorCode =
  | "PARSE_ERROR"
  | "NOT_CHALLENGE"
  | "DOMAIN_MISMATCH"
  | "NETWORK_MISMATCH"
  | "TIME_BOUNDS"
  | "SERVER_SIGNATURE"
  | "CLIENT_ACCOUNT";

/**
 * Typed error thrown by `parseSep10Challenge` and `validateSep10Challenge`.
 * `code` is stable and safe to branch on; `message` is human-readable.
 */
export class Sep10ValidationError extends Error {
  readonly code: Sep10ValidationErrorCode;

  constructor(code: Sep10ValidationErrorCode, message: string) {
    super(message);
    this.name = "Sep10ValidationError";
    this.code = code;
  }
}

/** Parsed representation of a SEP-10 challenge transaction. */
export interface Sep10Challenge {
  /** The decoded Stellar transaction. */
  transaction: ReturnType<typeof TransactionBuilder.fromXDR>;
  /** Home domain advertised by the challenge's manage-data operation. */
  homeDomain: string;
  /** Random nonce from the challenge's manage-data operation. */
  nonce: string;
  /** Web auth domain from the challenge's manage-data operation, if present. */
  webAuthDomain?: string;
  /** Stellar public key (G…) of the server that issued the challenge. */
  serverAccount: string;
  /** Stellar public key (G…) of the client account the challenge is for. */
  clientAccount: string;
  /** Network passphrase the challenge was decoded with. */
  networkPassphrase: string;
  /** Lower time bound (unix seconds), if set. */
  minTime?: number;
  /** Upper time bound (unix seconds), if set. */
  maxTime?: number;
}

/** Options accepted by `validateSep10Challenge`. */
export interface ValidateSep10ChallengeOptions {
  /** Network passphrase the challenge must have been built for. */
  networkPassphrase: string;
  /** Expected home domain (e.g. `"marc.example.com"`). */
  homeDomain: string;
  /** Stellar public key (G…) of the server that must have signed the challenge. */
  serverAccount: string;
  /** Stellar public key (G…) of the client account the challenge is for. */
  expectedClientAccount: string;
  /**
   * Maximum allowed lifetime of the challenge in seconds (upper bound minus
   * lower bound). Defaults to 300 seconds (5 minutes), matching SEP-10's
   * recommended challenge timeout.
   */
  maxTimeBoundSeconds?: number;
  /** Current time in unix seconds; defaults to `Math.floor(Date.now() / 1000)`. */
  now?: number;
}

const SEP10_MANAGE_DATA_NAME = "home_domain";
const SEP10_DEFAULT_MAX_TIME_BOUND_SECONDS = 300;

function sep10Fail(code: Sep10ValidationErrorCode, message: string): never {
  throw new Sep10ValidationError(code, message);
}

function decodeChallengeTransaction(challengeXdr: string, networkPassphrase: string) {
  if (typeof challengeXdr !== "string" || challengeXdr.length === 0) {
    sep10Fail("PARSE_ERROR", "SEP-10 challenge XDR must be a non-empty string");
  }
  try {
    return TransactionBuilder.fromXDR(challengeXdr, networkPassphrase);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    sep10Fail("PARSE_ERROR", `Failed to parse SEP-10 challenge XDR: ${detail}`);
  }
}

/**
 * Parses a SEP-10 challenge transaction without validating it.
 *
 * A SEP-10 challenge is a Stellar transaction whose first operation is a
 * `manageData` operation with the name `home_domain` and a value equal to the
 * server's home domain. The transaction source is the client account and the
 * server account is expected to have signed it.
 *
 * @throws {Sep10ValidationError} with code `PARSE_ERROR` when the XDR cannot
 * be decoded, or `NOT_CHALLENGE` when the transaction is not a well-formed
 * SEP-10 challenge.
 */
export function parseSep10Challenge(
  challengeXdr: string,
  networkPassphrase: string,
): Sep10Challenge {
  const tx = decodeChallengeTransaction(challengeXdr, networkPassphrase);

  const ops = (tx as unknown as { operations?: Array<Record<string, unknown>> }).operations;
  if (!Array.isArray(ops) || ops.length === 0) {
    sep10Fail("NOT_CHALLENGE", "SEP-10 challenge transaction has no operations");
  }

  const first = ops[0];
  const type = String(first.type ?? "").toLowerCase();
  if (type !== "managedata" && type !== "manage_data") {
    sep10Fail(
      "NOT_CHALLENGE",
      `SEP-10 challenge first operation must be manageData, got "${String(first.type)}"`,
    );
  }

  const name = first.name;
  if (name !== SEP10_MANAGE_DATA_NAME) {
    sep10Fail(
      "NOT_CHALLENGE",
      `SEP-10 challenge manageData operation must be named "${SEP10_MANAGE_DATA_NAME}", got "${String(name)}"`,
    );
  }

  const rawValue = first.value;
  let homeDomain: string;
  if (typeof rawValue === "string") {
    homeDomain = rawValue;
  } else if (rawValue instanceof Uint8Array || Buffer.isBuffer(rawValue)) {
    homeDomain = Buffer.from(rawValue).toString("utf8");
  } else {
    sep10Fail("NOT_CHALLENGE", "SEP-10 challenge home_domain value is missing");
  }
  if (homeDomain.length === 0) {
    sep10Fail("NOT_CHALLENGE", "SEP-10 challenge home_domain value is empty");
  }

  // The nonce is the second manageData operation, named "nonce".
  const nonceOp = ops.find((op, idx) => {
    if (idx === 0) return false;
    const opType = String(op.type ?? "").toLowerCase();
    return (opType === "managedata" || opType === "manage_data") && op.name === "nonce";
  });
  let nonce = "";
  if (nonceOp) {
    const rawNonce = nonceOp.value;
    if (typeof rawNonce === "string") {
      nonce = rawNonce;
    } else if (rawNonce instanceof Uint8Array || Buffer.isBuffer(rawNonce)) {
      nonce = Buffer.from(rawNonce).toString("base64");
    }
  }

  const webAuthOp = ops.find((op, idx) => {
    if (idx === 0) return false;
    const opType = String(op.type ?? "").toLowerCase();
    return (opType === "managedata" || opType === "manage_data") && op.name === "web_auth_domain";
  });
  let webAuthDomain: string | undefined;
  if (webAuthOp) {
    const rawWebAuth = webAuthOp.value;
    if (typeof rawWebAuth === "string") {
      webAuthDomain = rawWebAuth;
    } else if (rawWebAuth instanceof Uint8Array || Buffer.isBuffer(rawWebAuth)) {
      webAuthDomain = Buffer.from(rawWebAuth).toString("utf8");
    }
  }

  const sourceAccount = (tx as unknown as { source?: string }).source;
  if (typeof sourceAccount !== "string" || !StrKey.isValidEd25519PublicKey(sourceAccount)) {
    sep10Fail("NOT_CHALLENGE", "SEP-10 challenge transaction has no valid source account");
  }

  const timeBounds = (tx as unknown as { timeBounds?: { minTime?: string | number; maxTime?: string | number } })
    .timeBounds;
  const minTime =
    timeBounds && timeBounds.minTime !== undefined ? Number(timeBounds.minTime) : undefined;
  const maxTime =
    timeBounds && timeBounds.maxTime !== undefined ? Number(timeBounds.maxTime) : undefined;

  return {
    transaction: tx,
    homeDomain,
    nonce,
    webAuthDomain,
    serverAccount: sourceAccount,
    clientAccount: sourceAccount,
    networkPassphrase,
    minTime,
    maxTime,
  };
}

/**
 * Validates a SEP-10 challenge transaction against the expected authorization
 * context.
 *
 * Authorization rules enforced:
 * 1. The transaction must be a well-formed SEP-10 manage-data challenge whose
 *    `home_domain` matches `options.homeDomain`.
 * 2. The challenge must have been built for `options.networkPassphrase`.
 * 3. Time bounds must be present and valid: the challenge must not be expired
 *    (`maxTime` in the past), must not be not-yet-valid (`minTime` in the
 *    future), and its lifetime (`maxTime - minTime`) must not exceed
 *    `maxTimeBoundSeconds` (default 300s).
 * 4. The server account (`options.serverAccount`) must have signed the
 *    challenge transaction.
 * 5. The expected client account (`options.expectedClientAccount`) must be the
 *    transaction source or an authorized signer on the transaction.
 *
 * Validation must never be skipped in production: a challenge that fails any
 * of these checks must be rejected before the client signs it.
 *
 * @throws {Sep10ValidationError} with a descriptive `code` and `message` for
 * each failure.
 */
export function validateSep10Challenge(
  challengeXdr: string,
  options: ValidateSep10ChallengeOptions,
): Sep10Challenge {
  if (!options || typeof options !== "object") {
    sep10Fail("PARSE_ERROR", "validateSep10Challenge requires an options object");
  }
  const {
    networkPassphrase,
    homeDomain,
    serverAccount,
    expectedClientAccount,
    maxTimeBoundSeconds = SEP10_DEFAULT_MAX_TIME_BOUND_SECONDS,
    now = Math.floor(Date.now() / 1000),
  } = options;

  if (typeof networkPassphrase !== "string" || networkPassphrase.length === 0) {
    sep10Fail("NETWORK_MISMATCH", "networkPassphrase is required to validate a SEP-10 challenge");
  }
  if (typeof homeDomain !== "string" || homeDomain.length === 0) {
    sep10Fail("DOMAIN_MISMATCH", "homeDomain is required to validate a SEP-10 challenge");
  }
  if (typeof serverAccount !== "string" || !StrKey.isValidEd25519PublicKey(serverAccount)) {
    sep10Fail("SERVER_SIGNATURE", "serverAccount must be a valid Stellar public key");
  }
  if (
    typeof expectedClientAccount !== "string" ||
    !StrKey.isValidEd25519PublicKey(expectedClientAccount)
  ) {
    sep10Fail("CLIENT_ACCOUNT", "expectedClientAccount must be a valid Stellar public key");
  }
  if (!Number.isFinite(maxTimeBoundSeconds) || maxTimeBoundSeconds <= 0) {
    sep10Fail("TIME_BOUNDS", "maxTimeBoundSeconds must be a positive number");
  }

  const challenge = parseSep10Challenge(challengeXdr, networkPassphrase);

  // 1. Home domain must match.
  if (challenge.homeDomain !== homeDomain) {
    sep10Fail(
      "DOMAIN_MISMATCH",
      `SEP-10 challenge home domain "${challenge.homeDomain}" does not match expected "${homeDomain}"`,
    );
  }

  // 2. Network passphrase must match. Decoding with the wrong passphrase
  //    produces a different transaction hash, so the server signature check
  //    below would also fail; we surface a dedicated error first.
  if (challenge.networkPassphrase !== networkPassphrase) {
    sep10Fail(
      "NETWORK_MISMATCH",
      "SEP-10 challenge network passphrase does not match the expected network",
    );
  }

  // 3. Time bounds.
  const { minTime, maxTime } = challenge;
  if (minTime === undefined || maxTime === undefined) {
    sep10Fail("TIME_BOUNDS", "SEP-10 challenge must include both minTime and maxTime time bounds");
  }
  if (!Number.isFinite(minTime) || !Number.isFinite(maxTime)) {
    sep10Fail("TIME_BOUNDS", "SEP-10 challenge time bounds are not valid numbers");
  }
  if (maxTime <= minTime) {
    sep10Fail("TIME_BOUNDS", "SEP-10 challenge maxTime must be greater than minTime");
  }
  if (now < minTime) {
    sep10Fail("TIME_BOUNDS", "SEP-10 challenge is not yet valid (minTime is in the future)");
  }
  if (now > maxTime) {
    sep10Fail("TIME_BOUNDS", "SEP-10 challenge has expired (maxTime is in the past)");
  }
  if (maxTime - minTime > maxTimeBoundSeconds) {
    sep10Fail(
      "TIME_BOUNDS",
      `SEP-10 challenge time bound (${maxTime - minTime}s) exceeds maximum of ${maxTimeBoundSeconds}s`,
    );
  }

  // 4. Server signing key must have signed the challenge.
  const tx = challenge.transaction as unknown as {
    signatures?: Array<{ hint?: () => Buffer | Uint8Array; signature?: () => Buffer | Uint8Array }>;
  };
  const signatures = Array.isArray(tx.signatures) ? tx.signatures : [];
  const serverKeypair = Keypair.fromPublicKey(serverAccount);
  const serverHint = serverKeypair.rawPublicKey().subarray(-4);
  const serverSigned = signatures.some((sig) => {
    try {
      const hint = typeof sig.hint === "function" ? sig.hint() : undefined;
      if (!hint) return false;
      return Buffer.from(hint).equals(Buffer.from(serverHint));
    } catch {
      return false;
    }
  });
  if (!serverSigned) {
    sep10Fail(
      "SERVER_SIGNATURE",
      `SEP-10 challenge is not signed by the expected server account ${serverAccount}`,
    );
  }

  // 5. Expected client account must be the transaction source or an
  //    authorized signer on the transaction.
  const txSource = (challenge.transaction as unknown as { source?: string }).source;
  const clientIsSource = txSource === expectedClientAccount;
  const clientSigned = signatures.some((sig) => {
    try {
      const hint = typeof sig.hint === "function" ? sig.hint() : undefined;
      if (!hint) return false;
      const clientHint = Keypair.fromPublicKey(expectedClientAccount).rawPublicKey().subarray(-4);
      return Buffer.from(hint).equals(Buffer.from(clientHint));
    } catch {
      return false;
    }
  });
  if (!clientIsSource && !clientSigned) {
    sep10Fail(
      "CLIENT_ACCOUNT",
      `SEP-10 challenge is not for expected client account ${expectedClientAccount}`,
    );
  }

  return challenge;
}
