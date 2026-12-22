// dashboard/lib/validator.test.ts
//
// Unit tests for lib/validator.ts
// Covers: isValidStellarAddress, isValidContractAddress, isValidBudget,
//         isValidDescription, JOB_FORM_RULES constants,
//         isPrivateOrReservedIp,
//         DeliverableValidator (scheme allow-listing, SSRF, IPFS CID
//           validation, reputation checks, length bound),
//         AgentMetadataValidator (happy path, missing required, invalid JSON,
//           raw JSON string input)
//
// Runner: tsx --test (Node built-in test runner)

import assert from "node:assert/strict";
import test from "node:test";

import {
  isValidStellarAddress,
  isValidContractAddress,
  isValidBudget,
  isValidDescription,
  JOB_FORM_RULES,
  isPrivateOrReservedIp,
  DeliverableValidator,
  AgentMetadataValidator,
} from "./validator.js";

// ---------------------------------------------------------------------------
// JOB_FORM_RULES — shape & invariants
// ---------------------------------------------------------------------------

test("JOB_FORM_RULES is frozen", () => {
  assert.ok(Object.isFrozen(JOB_FORM_RULES), "JOB_FORM_RULES should be immutable");
});

test("JOB_FORM_RULES has expected numeric fields", () => {
  assert.equal(typeof JOB_FORM_RULES.budgetMinUsdc, "number");
  assert.equal(typeof JOB_FORM_RULES.budgetMaxUsdc, "number");
  assert.equal(typeof JOB_FORM_RULES.budgetDecimals, "number");
  assert.equal(typeof JOB_FORM_RULES.descriptionMinLength, "number");
  assert.equal(typeof JOB_FORM_RULES.descriptionMaxLength, "number");
  assert.equal(typeof JOB_FORM_RULES.deliverableMaxLength, "number");
});

test("JOB_FORM_RULES min is less than max for all ranges", () => {
  assert.ok(JOB_FORM_RULES.budgetMinUsdc < JOB_FORM_RULES.budgetMaxUsdc);
  assert.ok(JOB_FORM_RULES.descriptionMinLength < JOB_FORM_RULES.descriptionMaxLength);
});

test("JOB_FORM_RULES patterns are valid regex strings", () => {
  assert.doesNotThrow(() => new RegExp(JOB_FORM_RULES.stellarAddressPattern));
  assert.doesNotThrow(() => new RegExp(JOB_FORM_RULES.contractAddressPattern));
});

// ---------------------------------------------------------------------------
// isValidStellarAddress
// ---------------------------------------------------------------------------

test("isValidStellarAddress accepts a valid G... address", () => {
  // Well-known Stellar testnet key (56-char base32 starting with G)
  assert.equal(isValidStellarAddress("GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN"), true);
});

test("isValidStellarAddress rejects a C... address", () => {
  assert.equal(isValidStellarAddress("CCJZ5DGAAFURI7ZJJERZTI3GGPPWIZMZEZ3ZIPKSTCWWH6BMRXTESGMQ"), false);
});

test("isValidStellarAddress rejects an empty string", () => {
  assert.equal(isValidStellarAddress(""), false);
});

test("isValidStellarAddress rejects a string that is too short", () => {
  assert.equal(isValidStellarAddress("GAAZI4"), false);
});

test("isValidStellarAddress rejects lowercase", () => {
  assert.equal(isValidStellarAddress("gaazi4tcr3ty5ojhctjc2a4qsy6cjwjh5iajtgkin2er7lbnvkoccwn"), false);
});

test("isValidStellarAddress rejects a valid-looking string with invalid base32 chars", () => {
  // Stellar base32 uses uppercase A-Z2-7 only; '0' is not valid
  assert.equal(isValidStellarAddress("G0AZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN"), false);
});

// ---------------------------------------------------------------------------
// isValidContractAddress
// ---------------------------------------------------------------------------

test("isValidContractAddress accepts a valid C... address", () => {
  assert.equal(isValidContractAddress("CCJZ5DGAAFURI7ZJJERZTI3GGPPWIZMZEZ3ZIPKSTCWWH6BMRXTESGMQ"), true);
});

test("isValidContractAddress rejects a G... address", () => {
  assert.equal(isValidContractAddress("GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN"), false);
});

test("isValidContractAddress rejects an empty string", () => {
  assert.equal(isValidContractAddress(""), false);
});

// ---------------------------------------------------------------------------
// isValidBudget
// ---------------------------------------------------------------------------

test("isValidBudget accepts the minimum budget", () => {
  assert.equal(isValidBudget(JOB_FORM_RULES.budgetMinUsdc), true);
});

test("isValidBudget accepts the maximum budget", () => {
  assert.equal(isValidBudget(JOB_FORM_RULES.budgetMaxUsdc), true);
});

test("isValidBudget accepts a mid-range integer", () => {
  assert.equal(isValidBudget(500), true);
});

test("isValidBudget accepts a string representation", () => {
  assert.equal(isValidBudget("100.5"), true);
});

test("isValidBudget rejects zero", () => {
  assert.equal(isValidBudget(0), false);
});

test("isValidBudget rejects negative amounts", () => {
  assert.equal(isValidBudget(-1), false);
});

test("isValidBudget rejects amounts exceeding the maximum", () => {
  assert.equal(isValidBudget(JOB_FORM_RULES.budgetMaxUsdc + 1), false);
});

test("isValidBudget rejects NaN", () => {
  assert.equal(isValidBudget(NaN), false);
});

test("isValidBudget rejects Infinity", () => {
  assert.equal(isValidBudget(Infinity), false);
});

test("isValidBudget rejects a non-numeric string", () => {
  assert.equal(isValidBudget("abc"), false);
});

test("isValidBudget rejects a value with too many decimal places", () => {
  // budgetDecimals is 7; 8 decimal places should be rejected
  assert.equal(isValidBudget(1.123456789), false);
});

test("isValidBudget accepts a value within the decimal precision limit", () => {
  assert.equal(isValidBudget(1.1234567), true);
});

// ---------------------------------------------------------------------------
// isValidDescription
// ---------------------------------------------------------------------------

test("isValidDescription accepts a string at the minimum length", () => {
  const min = "a".repeat(JOB_FORM_RULES.descriptionMinLength);
  assert.equal(isValidDescription(min), true);
});

test("isValidDescription accepts a string at the maximum length", () => {
  const max = "a".repeat(JOB_FORM_RULES.descriptionMaxLength);
  assert.equal(isValidDescription(max), true);
});

test("isValidDescription accepts leading/trailing whitespace (trims before checking)", () => {
  const padded = "  " + "a".repeat(JOB_FORM_RULES.descriptionMinLength) + "  ";
  assert.equal(isValidDescription(padded), true);
});

test("isValidDescription rejects a string below the minimum length", () => {
  const tooShort = "a".repeat(JOB_FORM_RULES.descriptionMinLength - 1);
  assert.equal(isValidDescription(tooShort), false);
});

test("isValidDescription rejects an empty string", () => {
  assert.equal(isValidDescription(""), false);
});

test("isValidDescription rejects a whitespace-only string", () => {
  assert.equal(isValidDescription("   "), false);
});

test("isValidDescription rejects a string over the maximum length", () => {
  const tooLong = "a".repeat(JOB_FORM_RULES.descriptionMaxLength + 1);
  assert.equal(isValidDescription(tooLong), false);
});

// ---------------------------------------------------------------------------
// isPrivateOrReservedIp
// ---------------------------------------------------------------------------

test("isPrivateOrReservedIp returns true for 127.0.0.1 (loopback)", () => {
  assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
});

test("isPrivateOrReservedIp returns true for 10.0.0.1 (private)", () => {
  assert.equal(isPrivateOrReservedIp("10.0.0.1"), true);
});

test("isPrivateOrReservedIp returns true for 192.168.1.1 (private)", () => {
  assert.equal(isPrivateOrReservedIp("192.168.1.1"), true);
});

test("isPrivateOrReservedIp returns true for 172.16.0.1 (private)", () => {
  assert.equal(isPrivateOrReservedIp("172.16.0.1"), true);
});

test("isPrivateOrReservedIp returns true for 169.254.169.254 (link-local / metadata)", () => {
  assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
});

test("isPrivateOrReservedIp returns true for 0.0.0.0", () => {
  assert.equal(isPrivateOrReservedIp("0.0.0.0"), true);
});

test("isPrivateOrReservedIp returns false for a public IP", () => {
  assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);
  assert.equal(isPrivateOrReservedIp("1.1.1.1"), false);
});

test("isPrivateOrReservedIp returns true for IPv6 loopback ::1", () => {
  assert.equal(isPrivateOrReservedIp("::1"), true);
});

test("isPrivateOrReservedIp returns true for IPv6 unspecified ::", () => {
  assert.equal(isPrivateOrReservedIp("::"), true);
});

test("isPrivateOrReservedIp returns true for a unique-local IPv6 address (fc00::/7)", () => {
  assert.equal(isPrivateOrReservedIp("fc00::1"), true);
});

test("isPrivateOrReservedIp returns true for a link-local IPv6 address (fe80::/10)", () => {
  assert.equal(isPrivateOrReservedIp("fe80::1"), true);
});

test("isPrivateOrReservedIp returns true for an IPv4-mapped loopback address", () => {
  assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
});

test("isPrivateOrReservedIp returns true for a non-IP string (not an IP literal)", () => {
  // Non-IP literals cannot be verified without DNS; treat as unsafe
  assert.equal(isPrivateOrReservedIp("not-an-ip"), true);
});

test("isPrivateOrReservedIp returns true for 224.0.0.1 (multicast)", () => {
  assert.equal(isPrivateOrReservedIp("224.0.0.1"), true);
});

test("isPrivateOrReservedIp returns true for 100.64.0.1 (carrier-grade NAT)", () => {
  assert.equal(isPrivateOrReservedIp("100.64.0.1"), true);
});

// ---------------------------------------------------------------------------
// DeliverableValidator
// ---------------------------------------------------------------------------

// Helper: build a validator with a no-op fetch and no-op DNS resolver so
// tests never make real network calls.

function noop<T>(value: T): () => Promise<T> {
  return () => Promise.resolve(value);
}

function makeValidator(fetchOverride?: typeof fetch, resolveOverride?: (h: string) => Promise<string[]>) {
  return new DeliverableValidator({
    fetchImpl: fetchOverride ?? (async () => {
      return new Response(null, { status: 200, headers: { "Content-Type": "text/html", "Content-Length": "100" } });
    }),
    resolveHostname: resolveOverride ?? (async (hostname: string) => ["8.8.8.8"]),
    requestTimeoutMs: 1000,
  });
}

test("DeliverableValidator rejects an empty string", async () => {
  const validator = makeValidator();
  const result = await validator.validate("");
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "INVALID_URI"));
});

test("DeliverableValidator rejects a whitespace-only string", async () => {
  const validator = makeValidator();
  const result = await validator.validate("   ");
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "INVALID_URI"));
});

test("DeliverableValidator rejects a malformed URL", async () => {
  const validator = makeValidator();
  const result = await validator.validate("not-a-url");
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "MALFORMED_URL"));
});

test("DeliverableValidator rejects an http:// URL (only https:// is allowed)", async () => {
  const validator = makeValidator();
  const result = await validator.validate("http://example.com/file.pdf");
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "DISALLOWED_SCHEME"));
});

test("DeliverableValidator rejects an ftp:// URL", async () => {
  const validator = makeValidator();
  const result = await validator.validate("ftp://example.com/file.zip");
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "DISALLOWED_SCHEME"));
});

test("DeliverableValidator sets scheme to 'https' for an https URL", async () => {
  const validator = makeValidator();
  const result = await validator.validate("https://example.com/work.pdf");
  assert.equal(result.metadata.scheme, "https");
});

test("DeliverableValidator blocks SSRF via loopback hostname", async () => {
  const validator = makeValidator(undefined, async () => ["127.0.0.1"]);
  const result = await validator.validate("https://internal.example.com/secret");
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "SSRF_BLOCKED"));
});

test("DeliverableValidator blocks SSRF for literal private IP URL", async () => {
  const validator = makeValidator(undefined, async () => ["10.0.0.1"]);
  const result = await validator.validate("https://10.0.0.1/secret");
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "SSRF_BLOCKED"));
});

test("DeliverableValidator blocks SSRF for localhost hostname", async () => {
  const validator = makeValidator(undefined, async () => ["127.0.0.1"]);
  const result = await validator.validate("https://localhost/api/data");
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "SSRF_BLOCKED"));
});

test("DeliverableValidator rejects a deliverable that exceeds the max length", async () => {
  const validator = makeValidator();
  const longUrl = "https://example.com/" + "a".repeat(JOB_FORM_RULES.deliverableMaxLength);
  const result = await validator.validate(longUrl);
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "INVALID_URI"));
});

test("DeliverableValidator rejects an ipfs:// URL with an invalid CID", async () => {
  const validator = makeValidator();
  const result = await validator.validate("ipfs://not-a-valid-cid/file.pdf");
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some((w) => w.code === "INVALID_CID"));
});

test("DeliverableValidator sets scheme to 'ipfs' and cid for a valid CIDv0", async () => {
  // A well-formed CIDv0 starting with Qm (46 chars base58btc)
  const cidv0 = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
  const validator = makeValidator(
    async () => new Response(null, { status: 200, headers: { "Content-Type": "application/pdf", "Content-Length": "1024" } }),
    async () => ["8.8.8.8"]
  );
  const result = await validator.validate(`ipfs://${cidv0}/README.md`);
  assert.equal(result.metadata.scheme, "ipfs");
  assert.equal(result.metadata.cid, cidv0);
});

test("DeliverableValidator marks MIME type warning for unexpected content type", async () => {
  const validator = new DeliverableValidator({
    fetchImpl: async () => new Response(null, {
      status: 200,
      headers: { "Content-Type": "application/x-executable", "Content-Length": "100" },
    }),
    resolveHostname: async () => ["8.8.8.8"],
  });
  const result = await validator.validate("https://example.com/binary.exe");
  assert.ok(result.warnings.some((w) => w.code === "INVALID_MIME_TYPE"));
});

test("DeliverableValidator warns when Content-Length is absent", async () => {
  const validator = new DeliverableValidator({
    fetchImpl: async () => new Response(null, {
      status: 200,
      headers: { "Content-Type": "application/pdf" },
    }),
    resolveHostname: async () => ["8.8.8.8"],
  });
  const result = await validator.validate("https://example.com/nodoclength.pdf");
  assert.ok(result.warnings.some((w) => w.code === "UNKNOWN_CONTENT_LENGTH"));
});

test("DeliverableValidator warns when Content-Length exceeds the max size", async () => {
  const oversizedBytes = 51 * 1024 * 1024; // 51 MB > 50 MB default
  const validator = new DeliverableValidator({
    fetchImpl: async () => new Response(null, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(oversizedBytes),
      },
    }),
    resolveHostname: async () => ["8.8.8.8"],
  });
  const result = await validator.validate("https://example.com/huge.pdf");
  assert.ok(result.warnings.some((w) => w.code === "OVERSIZED_DELIVERABLE"));
});

test("DeliverableValidator reports malicious URL from Safe Browsing when configured", async () => {
  const validator = new DeliverableValidator({
    safeBrowsingApiKey: "fake-key",
    fetchImpl: async (url: RequestInfo | URL) => {
      const urlStr = typeof url === "string" ? url : url.toString();
      if (urlStr.includes("safebrowsing")) {
        return new Response(JSON.stringify({ matches: [{ threatType: "MALWARE" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, {
        status: 200,
        headers: { "Content-Type": "application/pdf", "Content-Length": "100" },
      });
    },
    resolveHostname: async () => ["8.8.8.8"],
  });
  const result = await validator.validate("https://malware.example.com/evil.pdf");
  assert.ok(result.warnings.some((w) => w.code === "MALICIOUS_URL"));
  assert.equal(result.metadata.reputation?.safeBrowsing, "malicious");
});

test("DeliverableValidator metadata has reputation.safeBrowsing = 'unknown' when no key set", async () => {
  const validator = makeValidator();
  const result = await validator.validate("https://example.com/work.pdf");
  assert.equal(result.metadata.reputation?.safeBrowsing, "unknown");
});

test("DeliverableValidator warns on fetch failure", async () => {
  const validator = new DeliverableValidator({
    fetchImpl: async () => { throw new Error("network error"); },
    resolveHostname: async () => ["8.8.8.8"],
  });
  const result = await validator.validate("https://example.com/work.pdf");
  assert.ok(result.warnings.some((w) => w.code === "FETCH_FAILED"));
});

test("DeliverableValidator warns on SSRF when hostname cannot be resolved", async () => {
  const validator = new DeliverableValidator({
    fetchImpl: async () => new Response(null, { status: 200 }),
    resolveHostname: async () => { throw new Error("DNS failure"); },
  });
  const result = await validator.validate("https://unresolvable.example.com/work.pdf");
  assert.ok(result.warnings.some((w) => w.code === "SSRF_BLOCKED"));
});

// ---------------------------------------------------------------------------
// AgentMetadataValidator
// ---------------------------------------------------------------------------

const MINIMAL_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1 },
    description: { type: "string" },
    version: { type: "string" },
  },
  required: ["name"],
  additionalProperties: true,
};

test("AgentMetadataValidator accepts a valid metadata object", () => {
  const validator = new AgentMetadataValidator({ schema: MINIMAL_SCHEMA });
  const result = validator.validate({ name: "My Agent", version: "1.0.0" });
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
});

test("AgentMetadataValidator rejects an object missing required 'name'", () => {
  const validator = new AgentMetadataValidator({ schema: MINIMAL_SCHEMA });
  const result = validator.validate({ description: "no name here" });
  assert.equal(result.valid, false);
  assert.ok(result.errors.length > 0, "should have validation errors");
  assert.ok(result.errors.some((e) => e.keyword === "required"));
});

test("AgentMetadataValidator rejects when 'name' is the wrong type", () => {
  const validator = new AgentMetadataValidator({ schema: MINIMAL_SCHEMA });
  const result = validator.validate({ name: 42 });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.keyword === "type"));
});

test("AgentMetadataValidator accepts a valid raw JSON string", () => {
  const validator = new AgentMetadataValidator({ schema: MINIMAL_SCHEMA });
  const result = validator.validate(JSON.stringify({ name: "Agent from JSON" }));
  assert.equal(result.valid, true);
});

test("AgentMetadataValidator rejects invalid raw JSON string", () => {
  const validator = new AgentMetadataValidator({ schema: MINIMAL_SCHEMA });
  const result = validator.validate("{not valid json}");
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.keyword === "parse"));
});

test("AgentMetadataValidator rejects null input", () => {
  const validator = new AgentMetadataValidator({ schema: MINIMAL_SCHEMA });
  const result = validator.validate(null);
  assert.equal(result.valid, false);
});

test("AgentMetadataValidator rejects an array when object is required", () => {
  const validator = new AgentMetadataValidator({ schema: MINIMAL_SCHEMA });
  const result = validator.validate(["name", "foo"]);
  assert.equal(result.valid, false);
});

test("AgentMetadataValidator reports structured errors with instancePath and message", () => {
  const validator = new AgentMetadataValidator({ schema: MINIMAL_SCHEMA });
  const result = validator.validate({ name: "" }); // minLength: 1
  if (!result.valid) {
    for (const err of result.errors) {
      assert.equal(typeof err.instancePath, "string");
      assert.equal(typeof err.keyword, "string");
      assert.equal(typeof err.message, "string");
    }
  }
});

test("AgentMetadataValidator falls back to FALLBACK_SCHEMA when no schema provided and schema file missing", () => {
  // Using a non-existent schema path forces fallback
  const validator = new AgentMetadataValidator({ schemaPath: "/nonexistent/path/schema.json" });
  // The fallback schema requires 'name'; a missing name should be invalid
  const result = validator.validate({ description: "no name" });
  // With the fallback schema, missing 'name' makes it invalid
  assert.equal(result.valid, false);
});

test("AgentMetadataValidator accepts metadata with extra fields (additionalProperties allowed)", () => {
  const validator = new AgentMetadataValidator({ schema: MINIMAL_SCHEMA });
  const result = validator.validate({ name: "agent", extraField: "extra", nested: { a: 1 } });
  assert.equal(result.valid, true);
});
