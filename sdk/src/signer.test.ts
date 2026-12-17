import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  AwsKmsSigner,
  VaultSigner,
  assertSignerCapabilities,
  createKeypairFromSecret,
  generateRandomKeypair,
  isValidSecretKey,
} from "./signer.js";

/**
 * Builds a mock AWS KMS client that signs payloads with a locally-held Ed25519
 * keypair, emulating the shape of the KMS `Sign` API response.
 */
function createMockKmsClient(signingKeypair: Keypair) {
  const calls: Array<{ KeyId?: string; Message?: Uint8Array; MessageType?: string }> = [];
  return {
    calls,
    async send(command: any) {
      const input = command?.input ?? {};
      calls.push(input);
      const message: Uint8Array = input.Message;
      const signature = signingKeypair.sign(Buffer.from(message));
      return { Signature: signature, SigningAlgorithm: "ED25519_SHA_512" };
    },
  };
}

/**
 * Builds a mock Vault Transit client that signs payloads with a locally-held
 * Ed25519 keypair, emulating the Vault Transit `sign` response.
 */
function createMockVaultClient(signingKeypair: Keypair) {
  const calls: Array<{ path?: string; input?: string }> = [];
  return {
    calls,
    async write(path: string, data: { input: string }) {
      calls.push({ path, input: data.input });
      const signature = signingKeypair.sign(Buffer.from(data.input, "base64"));
      return {
        data: {
          signature: `vault:v1:${signature.toString("base64")}`,
        },
      };
    },
  };
}

test("isValidSecretKey returns true for a valid secret seed", () => {
  const kp = Keypair.random();
  assert.equal(isValidSecretKey(kp.secret()), true);
});

test("isValidSecretKey returns false for a malformed string", () => {
  assert.equal(isValidSecretKey("not-a-secret-key"), false);
});

test("isValidSecretKey returns false for an empty string", () => {
  assert.equal(isValidSecretKey(""), false);
});

test("isValidSecretKey returns false for a public key (wrong prefix)", () => {
  const kp = Keypair.random();
  assert.equal(isValidSecretKey(kp.publicKey()), false);
});

test("createKeypairFromSecret returns a matching Keypair for a valid secret", () => {
  const kp = Keypair.random();
  const rebuilt = createKeypairFromSecret(kp.secret());
  assert.equal(rebuilt.publicKey(), kp.publicKey());
  assert.equal(rebuilt.secret(), kp.secret());
});

test("createKeypairFromSecret throws a descriptive error for invalid input", () => {
  assert.throws(() => createKeypairFromSecret("bogus"), /Invalid Stellar secret key format/);
});

test("createKeypairFromSecret throws for an empty string", () => {
  assert.throws(() => createKeypairFromSecret(""), /Invalid Stellar secret key format/);
});

test("generateRandomKeypair returns a valid, usable Keypair", () => {
  const kp = generateRandomKeypair();
  assert.equal(isValidSecretKey(kp.secret()), true);
  assert.equal(typeof kp.publicKey(), "string");
  assert.equal(kp.publicKey().startsWith("G"), true);
});

test("generateRandomKeypair returns distinct keypairs on each call", () => {
  const a = generateRandomKeypair();
  const b = generateRandomKeypair();
  assert.notEqual(a.publicKey(), b.publicKey());
});

test("AwsKmsSigner produces a valid Stellar signature via mocked KMS", async () => {
  const kp = Keypair.random();
  const client = createMockKmsClient(kp);
  const signer = new AwsKmsSigner({
    keyId: "arn:aws:kms:us-east-1:000000000000:key/mock",
    publicKey: kp.publicKey(),
    client: client as any,
  });

  const payload = Buffer.from("x402 payment header payload");
  const signature = await signer.sign(payload);

  assert.equal(signature.length, 64);
  assert.equal(kp.verify(payload, signature), true);
  assert.equal(signer.publicKey(), kp.publicKey());
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0].KeyId, "arn:aws:kms:us-east-1:000000000000:key/mock");
});

test("AwsKmsSigner rejects payloads it did not sign", async () => {
  const kp = Keypair.random();
  const client = createMockKmsClient(kp);
  const signer = new AwsKmsSigner({
    keyId: "mock-key",
    publicKey: kp.publicKey(),
    client: client as any,
  });

  const signature = await signer.sign(Buffer.from("original"));
  assert.equal(kp.verify(Buffer.from("tampered"), signature), false);
});

test("AwsKmsSigner error messages never leak secret material", async () => {
  const secret = Keypair.random().secret();
  const failingClient = {
    async send() {
      throw new Error(`KMS failure for secret ${secret}`);
    },
  };
  const signer = new AwsKmsSigner({
    keyId: "mock-key",
    publicKey: Keypair.random().publicKey(),
    client: failingClient as any,
  });

  await assert.rejects(
    () => signer.sign(Buffer.from("payload")),
    (err: Error) => {
      assert.equal(err.message.includes(secret), false);
      assert.equal(err.message.includes("S"), false || !err.message.includes(secret));
      return true;
    },
  );
});

test("VaultSigner produces a valid Stellar signature via mocked Vault Transit", async () => {
  const kp = Keypair.random();
  const client = createMockVaultClient(kp);
  const signer = new VaultSigner({
    keyName: "agent-key",
    publicKey: kp.publicKey(),
    client: client as any,
  });

  const payload = Buffer.from("vault-signed x402 header");
  const signature = await signer.sign(payload);

  assert.equal(signature.length, 64);
  assert.equal(kp.verify(payload, signature), true);
  assert.equal(signer.publicKey(), kp.publicKey());
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0].path, "transit/sign/agent-key");
});

test("VaultSigner rejects payloads it did not sign", async () => {
  const kp = Keypair.random();
  const client = createMockVaultClient(kp);
  const signer = new VaultSigner({
    keyName: "agent-key",
    publicKey: kp.publicKey(),
    client: client as any,
  });

  const signature = await signer.sign(Buffer.from("original"));
  assert.equal(kp.verify(Buffer.from("tampered"), signature), false);
});

test("VaultSigner error messages never leak secret material", async () => {
  const secret = Keypair.random().secret();
  const failingClient = {
    async write() {
      throw new Error(`Vault failure for secret ${secret}`);
    },
  };
  const signer = new VaultSigner({
    keyName: "agent-key",
    publicKey: Keypair.random().publicKey(),
    client: failingClient as any,
  });

  await assert.rejects(
    () => signer.sign(Buffer.from("payload")),
    (err: Error) => {
      assert.equal(err.message.includes(secret), false);
      return true;
    },
  );
});

test("Remote signers expose a Stellar-compatible publicKey and sign interface", async () => {
  const kp = Keypair.random();
  const kmsSigner = new AwsKmsSigner({
    keyId: "mock-key",
    publicKey: kp.publicKey(),
    client: createMockKmsClient(kp) as any,
  });
  const vaultSigner = new VaultSigner({
    keyName: "agent-key",
    publicKey: kp.publicKey(),
    client: createMockVaultClient(kp) as any,
  });

  for (const signer of [kmsSigner, vaultSigner]) {
    assert.equal(typeof signer.publicKey, "function");
    assert.equal(typeof signer.sign, "function");
    assert.equal(signer.publicKey(), kp.publicKey());
  }
});

test("AwsKmsSigner advertises its signing capabilities", () => {
  const kp = Keypair.random();
  const signer = new AwsKmsSigner({
    keyId: "mock-key",
    publicKey: kp.publicKey(),
    client: createMockKmsClient(kp) as any,
  });

  const capabilities = signer.capabilities();
  assert.equal(typeof capabilities, "object");
  assert.equal(capabilities.algorithm, "ed25519");
  assert.equal(capabilities.signing, true);
  assert.equal(capabilities.remote, true);
  assert.equal(capabilities.deterministic, true);
  assert.equal(capabilities.supportsMessageSigning, true);
  assert.equal(capabilities.supportsTransactionSigning, true);
  assert.equal(capabilities.supportsFeeBumpSigning, true);
});

test("VaultSigner advertises its signing capabilities", () => {
  const kp = Keypair.random();
  const signer = new VaultSigner({
    keyName: "agent-key",
    publicKey: kp.publicKey(),
    client: createMockVaultClient(kp) as any,
  });

  const capabilities = signer.capabilities();
  assert.equal(typeof capabilities, "object");
  assert.equal(capabilities.algorithm, "ed25519");
  assert.equal(capabilities.signing, true);
  assert.equal(capabilities.remote, true);
  assert.equal(capabilities.deterministic, true);
  assert.equal(capabilities.supportsMessageSigning, true);
  assert.equal(capabilities.supportsTransactionSigning, true);
  assert.equal(capabilities.supportsFeeBumpSigning, true);
});

test("assertSignerCapabilities passes when the signer supports all required capabilities", () => {
  const kp = Keypair.random();
  const signer = new AwsKmsSigner({
    keyId: "mock-key",
    publicKey: kp.publicKey(),
    client: createMockKmsClient(kp) as any,
  });

  assert.doesNotThrow(() =>
    assertSignerCapabilities(signer, {
      algorithm: "ed25519",
      signing: true,
      supportsTransactionSigning: true,
    }),
  );
});

test("assertSignerCapabilities fails early with a typed error when a capability is missing", () => {
  const kp = Keypair.random();
  const signer = new AwsKmsSigner({
    keyId: "mock-key",
    publicKey: kp.publicKey(),
    client: createMockKmsClient(kp) as any,
  });

  assert.throws(
    () => assertSignerCapabilities(signer, { supportsFeeBumpSigning: true, supportsHardwareBacking: true }),
    (err: Error & { code?: string; missing?: string[] }) => {
      assert.equal(err.name, "SignerCapabilityError");
      assert.equal(err.code, "SIGNER_CAPABILITY_UNSUPPORTED");
      assert.deepEqual(err.missing, ["supportsHardwareBacking"]);
      assert.match(err.message, /supportsHardwareBacking/);
      return true;
    },
  );
});

test("assertSignerCapabilities reports every missing capability, not just the first", () => {
  const kp = Keypair.random();
  const signer = new VaultSigner({
    keyName: "agent-key",
    publicKey: kp.publicKey(),
    client: createMockVaultClient(kp) as any,
  });

  assert.throws(
    () =>
      assertSignerCapabilities(signer, {
        supportsHardwareBacking: true,
        supportsMultiSig: true,
        supportsFeeBumpSigning: true,
      }),
    (err: Error & { missing?: string[] }) => {
      assert.equal(err.name, "SignerCapabilityError");
      assert.deepEqual(err.missing, ["supportsHardwareBacking", "supportsMultiSig"]);
      return true;
    },
  );
});

test("assertSignerCapabilities rejects a signer that advertises partial support", () => {
  const partialSigner = {
    publicKey: () => Keypair.random().publicKey(),
    sign: async () => Buffer.alloc(64),
    capabilities: () => ({
      algorithm: "ed25519",
      signing: true,
      remote: false,
      deterministic: false,
      supportsMessageSigning: true,
      supportsTransactionSigning: false,
      supportsFeeBumpSigning: false,
    }),
  };

  assert.throws(
    () => assertSignerCapabilities(partialSigner as any, { supportsTransactionSigning: true }),
    (err: Error & { code?: string; missing?: string[] }) => {
      assert.equal(err.name, "SignerCapabilityError");
      assert.equal(err.code, "SIGNER_CAPABILITY_UNSUPPORTED");
      assert.deepEqual(err.missing, ["supportsTransactionSigning"]);
      return true;
    },
  );
});

test("assertSignerCapabilities rejects a signer advertising a mismatched algorithm", () => {
  const secpSigner = {
    publicKey: () => Keypair.random().publicKey(),
    sign: async () => Buffer.alloc(64),
    capabilities: () => ({
      algorithm: "secp256k1",
      signing: true,
      remote: false,
      deterministic: true,
      supportsMessageSigning: true,
      supportsTransactionSigning: true,
      supportsFeeBumpSigning: true,
    }),
  };

  assert.throws(
    () => assertSignerCapabilities(secpSigner as any, { algorithm: "ed25519" }),
    (err: Error & { code?: string; missing?: string[] }) => {
      assert.equal(err.name, "SignerCapabilityError");
      assert.equal(err.code, "SIGNER_CAPABILITY_UNSUPPORTED");
      assert.deepEqual(err.missing, ["algorithm"]);
      return true;
    },
  );
});

test("assertSignerCapabilities accepts duck-typed signers that expose capabilities", () => {
  const duckSigner = {
    publicKey: () => Keypair.random().publicKey(),
    sign: async () => Buffer.alloc(64),
    capabilities: () => ({
      algorithm: "ed25519",
      signing: true,
      remote: true,
      deterministic: true,
      supportsMessageSigning: true,
      supportsTransactionSigning: true,
      supportsFeeBumpSigning: true,
    }),
  };

  assert.doesNotThrow(() =>
    assertSignerCapabilities(duckSigner as any, {
      algorithm: "ed25519",
      supportsTransactionSigning: true,
    }),
  );
});

test("assertSignerCapabilities rejects unknown signers that do not expose capabilities", () => {
  const legacySigner = {
    publicKey: () => Keypair.random().publicKey(),
    sign: async () => Buffer.alloc(64),
  };

  assert.throws(
    () => assertSignerCapabilities(legacySigner as any, { supportsTransactionSigning: true }),
    (err: Error & { code?: string }) => {
      assert.equal(err.name, "SignerCapabilityError");
      assert.equal(err.code, "SIGNER_CAPABILITIES_UNAVAILABLE");
      assert.match(err.message, /capabilit/i);
      return true;
    },
  );
});

test("assertSignerCapabilities rejects a signer whose capabilities() returns a non-object", () => {
  const brokenSigner = {
    publicKey: () => Keypair.random().publicKey(),
    sign: async () => Buffer.alloc(64),
    capabilities: () => undefined as any,
  };

  assert.throws(
    () => assertSignerCapabilities(brokenSigner as any, { signing: true }),
    (err: Error & { code?: string }) => {
      assert.equal(err.name, "SignerCapabilityError");
      assert.equal(err.code, "SIGNER_CAPABILITIES_UNAVAILABLE");
      return true;
    },
  );
});

test("assertSignerCapabilities rejects a null or undefined signer", () => {
  for (const bad of [null, undefined]) {
    assert.throws(
      () => assertSignerCapabilities(bad as any, { signing: true }),
      (err: Error & { code?: string }) => {
        assert.equal(err.name, "SignerCapabilityError");
        assert.equal(err.code, "SIGNER_CAPABILITIES_UNAVAILABLE");
        return true;
      },
    );
  }
});

test("assertSignerCapabilities succeeds when no capabilities are required", () => {
  const legacySigner = {
    publicKey: () => Keypair.random().publicKey(),
    sign: async () => Buffer.alloc(64),
  };

  assert.doesNotThrow(() => assertSignerCapabilities(legacySigner as any, {}));
});

test("assertSignerCapabilities does not invoke sign() when a capability check fails", async () => {
  let signCalls = 0;
  const signer = {
    publicKey: () => Keypair.random().publicKey(),
    sign: async () => {
      signCalls += 1;
      return Buffer.alloc(64);
    },
    capabilities: () => ({
      algorithm: "ed25519",
      signing: true,
      remote: false,
      deterministic: true,
      supportsMessageSigning: true,
      supportsTransactionSigning: false,
      supportsFeeBumpSigning: false,
    }),
  };

  assert.throws(() => assertSignerCapabilities(signer as any, { supportsFeeBumpSigning: true }));
  assert.equal(signCalls, 0);
});