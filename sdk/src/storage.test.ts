/**
 * Tests for sdk/src/storage.ts
 *
 * Covers happy-path uploads, verification, failure modes, and fallback
 * across all three provider classes.  No real network calls are made;
 * every fetch is stubbed.
 */

import { describe, it, expect, vi } from "vitest";
import {
  sha256,
  stableStringify,
  jsonToBuffer,
  base32Encode,
  computeCidV1,
  ipfsGatewayUrl,
  arweaveGatewayUrl,
  fetchWithFallback,
  verifyUpload,
  PinataStorageProvider,
  ArweaveStorageProvider,
  FallbackStorageProvider,
  createStorageProvider,
  StorageError,
} from "./storage.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a minimal fetch stub that returns a fixed response. */
function makeFetch(
  status: number,
  body: unknown,
  contentType = "application/json",
): typeof fetch {
  return vi.fn(async () => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, {
      status,
      headers: { "Content-Type": contentType },
    });
  }) as unknown as typeof fetch;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe("sha256", () => {
  it("produces a stable 64-char hex digest", () => {
    const buf = Buffer.from("hello");
    const hash = sha256(buf);
    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[0-9a-f]+$/);
    // Deterministic across calls.
    expect(sha256(buf)).toBe(hash);
  });

  it("produces different hashes for different input", () => {
    expect(sha256(Buffer.from("a"))).not.toBe(sha256(Buffer.from("b")));
  });
});

describe("stableStringify", () => {
  it("sorts object keys deterministically", () => {
    const a = stableStringify({ z: 1, a: 2 });
    const b = stableStringify({ a: 2, z: 1 });
    expect(a).toBe(b);
  });

  it("sorts nested objects", () => {
    const result = stableStringify({ b: { y: 1, x: 2 }, a: 3 });
    expect(result).toBe('{"a":3,"b":{"x":2,"y":1}}');
  });

  it("preserves arrays without sorting their elements", () => {
    expect(stableStringify([3, 1, 2])).toBe("[3,1,2]");
  });
});

describe("jsonToBuffer", () => {
  it("returns a Buffer of the stable JSON representation", () => {
    const buf = jsonToBuffer({ b: 1, a: 2 });
    expect(buf).toBeInstanceOf(Buffer);
    expect(buf.toString("utf8")).toBe('{"a":2,"b":1}');
  });
});

describe("base32Encode", () => {
  it("encodes the empty byte array to an empty string", () => {
    expect(base32Encode(new Uint8Array())).toBe("");
  });

  it("encodes known bytes to lowercase RFC 4648 characters", () => {
    // 0x00 × 1 → 'aaaa' with potential trailing padding omitted
    const result = base32Encode(new Uint8Array([0x00]));
    expect(result).toMatch(/^[a-z2-7]+$/);
  });
});

describe("computeCidV1", () => {
  it("produces a string starting with 'b'", () => {
    const cid = computeCidV1(Buffer.from("test"));
    expect(cid.startsWith("b")).toBe(true);
  });

  it("is deterministic for the same input", () => {
    const buf = Buffer.from("deterministic");
    expect(computeCidV1(buf)).toBe(computeCidV1(buf));
  });

  it("changes with different content", () => {
    expect(computeCidV1(Buffer.from("a"))).not.toBe(computeCidV1(Buffer.from("b")));
  });
});

describe("ipfsGatewayUrl", () => {
  it("appends the CID to the gateway base", () => {
    expect(ipfsGatewayUrl("bafkreiabc", "https://ipfs.io/ipfs")).toBe(
      "https://ipfs.io/ipfs/bafkreiabc",
    );
  });

  it("strips trailing slashes from the gateway", () => {
    expect(ipfsGatewayUrl("bafkreiabc", "https://ipfs.io/ipfs///")).toBe(
      "https://ipfs.io/ipfs/bafkreiabc",
    );
  });
});

describe("arweaveGatewayUrl", () => {
  it("appends the tx id to the gateway base", () => {
    expect(arweaveGatewayUrl("txABC", "https://arweave.net")).toBe(
      "https://arweave.net/txABC",
    );
  });
});

// ---------------------------------------------------------------------------
// fetchWithFallback
// ---------------------------------------------------------------------------

describe("fetchWithFallback", () => {
  it("returns the first successful response", async () => {
    const content = Buffer.from("hello");
    const fetchImpl = makeFetch(200, "hello", "text/plain");
    const result = await fetchWithFallback(
      ["https://gw1.example/cid", "https://gw2.example/cid"],
      fetchImpl,
    );
    expect(result.url).toBe("https://gw1.example/cid");
    expect(result.buffer.toString()).toBe("hello");
    // Only the first URL is tried.
    expect(vi.mocked(fetchImpl)).toHaveBeenCalledTimes(1);
  });

  it("falls back to the second URL when the first fails", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("connection refused");
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const result = await fetchWithFallback(
      ["https://gw1.example/cid", "https://gw2.example/cid"],
      fetchImpl,
    );
    expect(result.url).toBe("https://gw2.example/cid");
  });

  it("throws StorageError when all gateways fail", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network error");
    }) as unknown as typeof fetch;

    await expect(
      fetchWithFallback(["https://gw1.example/cid"], fetchImpl),
    ).rejects.toBeInstanceOf(StorageError);
  });

  it("treats non-ok HTTP responses as failures and falls back", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response("", { status: 500 });
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const result = await fetchWithFallback(
      ["https://gw1.example/cid", "https://gw2.example/cid"],
      fetchImpl,
    );
    expect(result.url).toBe("https://gw2.example/cid");
  });
});

// ---------------------------------------------------------------------------
// verifyUpload
// ---------------------------------------------------------------------------

describe("verifyUpload", () => {
  it("resolves verified:true when hash matches", async () => {
    const content = Buffer.from("match");
    const expectedHash = sha256(content);
    const fetchImpl = vi.fn(async () => {
      return new Response(content, { status: 200 });
    }) as unknown as typeof fetch;

    const result = await verifyUpload(["https://gw.example/cid"], expectedHash, fetchImpl);
    expect(result.verified).toBe(true);
    expect(result.actualSha256).toBe(expectedHash);
  });

  it("resolves verified:false when hash does not match", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(Buffer.from("different"), { status: 200 });
    }) as unknown as typeof fetch;

    const result = await verifyUpload(
      ["https://gw.example/cid"],
      "0000000000000000000000000000000000000000000000000000000000000000",
      fetchImpl,
    );
    expect(result.verified).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// StorageError
// ---------------------------------------------------------------------------

describe("StorageError", () => {
  it("is an instance of Error and has the right name", () => {
    const err = new StorageError("boom");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("StorageError");
    expect(err.message).toBe("boom");
    expect(err.attempts).toEqual([]);
  });

  it("stores the attempts array", () => {
    const attempts = [{ target: "gw1", error: "timeout" }];
    const err = new StorageError("boom", attempts);
    expect(err.attempts).toStrictEqual(attempts);
  });
});

// ---------------------------------------------------------------------------
// PinataStorageProvider
// ---------------------------------------------------------------------------

describe("PinataStorageProvider", () => {
  const makeProvider = (fetchImpl: typeof fetch) =>
    new PinataStorageProvider({ jwt: "test-jwt", gateways: [], fetchImpl });

  it("throws StorageError when neither JWT nor apiKey+secret are provided", () => {
    // Clear any env vars that might satisfy the check.
    const origJwt = process.env.PINATA_JWT;
    const origKey = process.env.PINATA_API_KEY;
    const origSecret = process.env.PINATA_API_SECRET;
    delete process.env.PINATA_JWT;
    delete process.env.PINATA_API_KEY;
    delete process.env.PINATA_API_SECRET;
    try {
      expect(() => new PinataStorageProvider({})).toThrow(StorageError);
    } finally {
      if (origJwt !== undefined) process.env.PINATA_JWT = origJwt;
      if (origKey !== undefined) process.env.PINATA_API_KEY = origKey;
      if (origSecret !== undefined) process.env.PINATA_API_SECRET = origSecret;
    }
  });

  it("uploadJson succeeds on happy path with skipVerification", async () => {
    const uploadResponse = { IpfsHash: "bafkreitest" };
    const fetchImpl = makeFetch(200, uploadResponse);
    const provider = makeProvider(fetchImpl);

    const result = await provider.uploadJson({ hello: "world" }, { skipVerification: true });

    expect(result.cid).toBe("bafkreitest");
    expect(result.uri).toBe("ipfs://bafkreitest");
    expect(result.provider).toBe("pinata");
    expect(result.verified).toBe(false);
    expect(typeof result.sha256).toBe("string");
    expect(result.size).toBeGreaterThan(0);
  });

  it("uploadBuffer succeeds with skipVerification", async () => {
    const fetchImpl = makeFetch(200, { IpfsHash: "bafkreiXYZ" });
    const provider = makeProvider(fetchImpl);
    const buf = Buffer.from("raw binary data");

    const result = await provider.uploadBuffer(buf, { skipVerification: true });
    expect(result.cid).toBe("bafkreiXYZ");
    expect(result.size).toBe(buf.length);
  });

  it("throws StorageError on non-ok HTTP response", async () => {
    const fetchImpl = makeFetch(500, "Internal Server Error", "text/plain");
    const provider = makeProvider(fetchImpl);

    await expect(
      provider.uploadJson({ x: 1 }, { skipVerification: true }),
    ).rejects.toBeInstanceOf(StorageError);
  });

  it("verifies upload when skipVerification is false", async () => {
    let calls = 0;
    const content = jsonToBuffer({ hello: "world" });
    const expectedHash = sha256(content);
    const cid = computeCidV1(content);

    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        // Upload response.
        return new Response(JSON.stringify({ IpfsHash: cid }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      // Verification fetch.
      return new Response(content, { status: 200 });
    }) as unknown as typeof fetch;

    const provider = new PinataStorageProvider({
      jwt: "test-jwt",
      gateways: ["https://ipfs.io/ipfs"],
      fetchImpl,
    });

    const result = await provider.uploadJson({ hello: "world" });
    expect(result.verified).toBe(true);
  });

  it("throws StorageError when verification hash mismatches", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ IpfsHash: "bafkreitest" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      // Return different content — hash will not match.
      return new Response(Buffer.from("wrong content"), { status: 200 });
    }) as unknown as typeof fetch;

    const provider = new PinataStorageProvider({
      jwt: "test-jwt",
      gateways: ["https://ipfs.io/ipfs"],
      fetchImpl,
    });

    await expect(provider.uploadJson({ hello: "world" })).rejects.toBeInstanceOf(StorageError);
  });
});

// ---------------------------------------------------------------------------
// ArweaveStorageProvider
// ---------------------------------------------------------------------------

describe("ArweaveStorageProvider", () => {
  const makeProvider = (fetchImpl: typeof fetch) =>
    new ArweaveStorageProvider({
      privateKey: "arweave-private-key",
      gateways: [],
      fetchImpl,
    });

  it("throws StorageError when no private key is supplied", () => {
    const origIrys = process.env.IRYS_PRIVATE_KEY;
    const origArweave = process.env.ARWEAVE_PRIVATE_KEY;
    delete process.env.IRYS_PRIVATE_KEY;
    delete process.env.ARWEAVE_PRIVATE_KEY;
    try {
      expect(() => new ArweaveStorageProvider({})).toThrow(StorageError);
    } finally {
      if (origIrys !== undefined) process.env.IRYS_PRIVATE_KEY = origIrys;
      if (origArweave !== undefined) process.env.ARWEAVE_PRIVATE_KEY = origArweave;
    }
  });

  it("uploadBuffer succeeds on happy path with skipVerification", async () => {
    const fetchImpl = makeFetch(200, { id: "tx-abc123" });
    const provider = makeProvider(fetchImpl);

    const result = await provider.uploadBuffer(Buffer.from("hello"), {
      skipVerification: true,
    });
    expect(result.cid).toBe("tx-abc123");
    expect(result.uri).toBe("ar://tx-abc123");
    expect(result.provider).toBe("arweave");
    expect(result.verified).toBe(false);
  });

  it("uploadJson succeeds on happy path with skipVerification", async () => {
    const fetchImpl = makeFetch(200, { id: "tx-json" });
    const provider = makeProvider(fetchImpl);

    const result = await provider.uploadJson({ key: "value" }, { skipVerification: true });
    expect(result.uri).toBe("ar://tx-json");
  });

  it("throws StorageError when upload returns no transaction id", async () => {
    const fetchImpl = makeFetch(200, {});
    const provider = makeProvider(fetchImpl);

    await expect(
      provider.uploadBuffer(Buffer.from("x"), { skipVerification: true }),
    ).rejects.toBeInstanceOf(StorageError);
  });

  it("throws StorageError on non-ok HTTP response", async () => {
    const fetchImpl = makeFetch(403, "Forbidden", "text/plain");
    const provider = makeProvider(fetchImpl);

    await expect(
      provider.uploadBuffer(Buffer.from("x"), { skipVerification: true }),
    ).rejects.toBeInstanceOf(StorageError);
  });
});

// ---------------------------------------------------------------------------
// FallbackStorageProvider
// ---------------------------------------------------------------------------

describe("FallbackStorageProvider", () => {
  it("throws StorageError when providers list is empty", () => {
    expect(() => new FallbackStorageProvider({ providers: [] })).toThrow(StorageError);
  });

  it("delegates to the first provider that succeeds", async () => {
    const failingProvider = {
      name: "failing",
      uploadJson: vi.fn(async () => {
        throw new Error("first provider down");
      }),
      uploadBuffer: vi.fn(async () => {
        throw new Error("first provider down");
      }),
    };

    const successResult = {
      uri: "ipfs://bafkreisuccess",
      url: "https://ipfs.io/ipfs/bafkreisuccess",
      sha256: "abc",
      cid: "bafkreisuccess",
      provider: "pinata",
      size: 10,
      verified: false,
    };

    const succeedingProvider = {
      name: "succeeding",
      uploadJson: vi.fn(async () => successResult),
      uploadBuffer: vi.fn(async () => successResult),
    };

    const fallback = new FallbackStorageProvider({
      providers: [failingProvider, succeedingProvider],
    });

    const result = await fallback.uploadJson({ test: true });
    expect(result).toStrictEqual(successResult);
    expect(failingProvider.uploadJson).toHaveBeenCalled();
    expect(succeedingProvider.uploadJson).toHaveBeenCalled();
  });

  it("throws StorageError when all providers fail", async () => {
    const provider = {
      name: "broken",
      uploadJson: vi.fn(async () => {
        throw new Error("offline");
      }),
      uploadBuffer: vi.fn(async () => {
        throw new Error("offline");
      }),
    };

    const fallback = new FallbackStorageProvider({ providers: [provider, provider] });
    await expect(fallback.uploadJson({ x: 1 })).rejects.toBeInstanceOf(StorageError);
  });

  it("includes failure details in the thrown StorageError", async () => {
    const provider = {
      name: "broken",
      uploadJson: vi.fn(async () => {
        throw new Error("specific error");
      }),
      uploadBuffer: vi.fn(async () => {
        throw new Error("specific error");
      }),
    };

    const fallback = new FallbackStorageProvider({ providers: [provider] });
    const err = await fallback.uploadJson({ x: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect((err as StorageError).attempts[0].target).toBe("broken");
    expect((err as StorageError).attempts[0].error).toContain("specific error");
  });
});

// ---------------------------------------------------------------------------
// createStorageProvider factory
// ---------------------------------------------------------------------------

describe("createStorageProvider", () => {
  it("builds a PinataStorageProvider for type 'pinata'", () => {
    const provider = createStorageProvider({
      type: "pinata",
      pinata: { jwt: "test", gateways: [] },
    });
    expect(provider.name).toBe("pinata");
  });

  it("builds an ArweaveStorageProvider for type 'arweave'", () => {
    const provider = createStorageProvider({
      type: "arweave",
      arweave: { privateKey: "key", gateways: [] },
    });
    expect(provider.name).toBe("arweave");
  });

  it("builds a FallbackStorageProvider for type 'fallback'", () => {
    const prov = {
      name: "dummy",
      uploadJson: vi.fn(),
      uploadBuffer: vi.fn(),
    };
    const provider = createStorageProvider({ type: "fallback", providers: [prov] });
    expect(provider.name).toBe("fallback");
  });

  it("throws StorageError for an unknown type", () => {
    expect(() =>
      createStorageProvider({ type: "unknown" as "pinata" }),
    ).toThrow(StorageError);
  });
});
