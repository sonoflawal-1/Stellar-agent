import assert from "node:assert/strict";
import test from "node:test";
import { MAINNET, TESTNET, loadConfig } from "./types.js";
import { JobStatus, JobStatusFromNumber, isJobTerminal, isJobActive } from "./types.js";
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  isValidPageCursor,
  normalizePageLimit,
  isLastPage,
  isEmptyPage,
  DEFAULT_RESOURCE_BUDGET_OPTIONS,
  MAX_RESOURCE_BUDGET_MARGIN,
  validateResourceBudgetOptions,
  SIGNER_CAPABILITY_NAMES,
  hasSignerCapability,
  validateSignerCapabilities,
  DEFAULT_SENSITIVE_RPC_HEADERS,
  isSensitiveRpcHeader,
  validateRpcHeaders,
  validateRpcMiddleware,
} from "./types.js";

test("loadConfig resolves the testnet deployment preset", () => {
  const cfg = loadConfig("testnet");

  assert.equal(cfg.rpcUrl, "https://soroban-testnet.stellar.org");
  assert.equal(cfg.networkPassphrase, "Test SDF Network ; September 2015");
  assert.equal(cfg.identityContract, TESTNET.identityContract);
  assert.equal(cfg.commerceContract, TESTNET.commerceContract);
  assert.equal(cfg.usdcToken, TESTNET.usdcToken);
});

test("MAINNET exposes a production preset", () => {
  const cfg = loadConfig("mainnet");

  assert.equal(cfg.rpcUrl, MAINNET.rpcUrl);
  assert.equal(cfg.networkPassphrase, MAINNET.networkPassphrase);
  assert.equal(cfg.usdcToken, MAINNET.usdcToken);
});

test('isJobTerminal returns true for terminal states', () => {
  assert.equal(isJobTerminal(JobStatus.Completed), true);
  assert.equal(isJobTerminal(JobStatus.Cancelled), true);
  assert.equal(isJobTerminal(JobStatus.Rejected), true);
});

test('isJobTerminal returns false for non-terminal states', () => {
  assert.equal(isJobTerminal(JobStatus.Open), false);
  assert.equal(isJobTerminal(JobStatus.Funded), false);
  assert.equal(isJobTerminal(JobStatus.Submitted), false);
});

test('isJobActive returns true for active states', () => {
  assert.equal(isJobActive(JobStatus.Open), true);
  assert.equal(isJobActive(JobStatus.Funded), true);
  assert.equal(isJobActive(JobStatus.Submitted), true);
});

test('isJobActive returns false for terminal states', () => {
  assert.equal(isJobActive(JobStatus.Completed), false);
  assert.equal(isJobActive(JobStatus.Cancelled), false);
  assert.equal(isJobActive(JobStatus.Rejected), false);
});

test('isJobTerminal and isJobActive are mutually exclusive for all JobStatus values', () => {
  for (const status of Object.values(JobStatus)) {
    assert.notEqual(isJobTerminal(status), isJobActive(status),
      `Status ${status} should be either terminal or active, not both`);
  }
});

test('JobStatusFromNumber decodes status variant 6 as Disputed', () => {
  assert.equal(JobStatusFromNumber[6], JobStatus.Disputed);
});

test('JobStatusFromNumber decodes every on-chain status variant', () => {
  assert.equal(JobStatusFromNumber[0], JobStatus.Open);
  assert.equal(JobStatusFromNumber[1], JobStatus.Funded);
  assert.equal(JobStatusFromNumber[2], JobStatus.Submitted);
  assert.equal(JobStatusFromNumber[3], JobStatus.Completed);
  assert.equal(JobStatusFromNumber[4], JobStatus.Cancelled);
  assert.equal(JobStatusFromNumber[5], JobStatus.Rejected);
  assert.equal(JobStatusFromNumber[6], JobStatus.Disputed);
});

test('isValidPageCursor accepts opaque non-empty cursors and rejects invalid ones', () => {
  assert.equal(isValidPageCursor("cursor-1"), true);
  assert.equal(isValidPageCursor("  cursor-1  "), true);
  assert.equal(isValidPageCursor(""), false);
  assert.equal(isValidPageCursor("   "), false);
  assert.equal(isValidPageCursor(undefined), false);
  assert.equal(isValidPageCursor(null), false);
  assert.equal(isValidPageCursor(123), false);
});

test('normalizePageLimit clamps limits to the supported range', () => {
  assert.equal(normalizePageLimit(undefined), DEFAULT_PAGE_LIMIT);
  assert.equal(normalizePageLimit(0), 1);
  assert.equal(normalizePageLimit(-5), 1);
  assert.equal(normalizePageLimit(1), 1);
  assert.equal(normalizePageLimit(MAX_PAGE_LIMIT), MAX_PAGE_LIMIT);
  assert.equal(normalizePageLimit(MAX_PAGE_LIMIT + 100), MAX_PAGE_LIMIT);
  assert.equal(normalizePageLimit(Number.NaN), DEFAULT_PAGE_LIMIT);
  assert.equal(normalizePageLimit(2.9), 2);
});

test('isLastPage and isEmptyPage describe page boundary semantics', () => {
  assert.equal(isLastPage({ items: [], nextCursor: undefined }), true);
  assert.equal(isLastPage({ items: [1], nextCursor: undefined }), true);
  assert.equal(isLastPage({ items: [1], nextCursor: "next" }), false);
  assert.equal(isEmptyPage({ items: [], nextCursor: undefined }), true);
  assert.equal(isEmptyPage({ items: [], nextCursor: "next" }), false);
  assert.equal(isEmptyPage({ items: [1], nextCursor: undefined }), false);
});

test('validateResourceBudgetOptions accepts defaults and boundary margins', () => {
  assert.deepEqual(validateResourceBudgetOptions(undefined), DEFAULT_RESOURCE_BUDGET_OPTIONS);
  assert.deepEqual(validateResourceBudgetOptions({}), DEFAULT_RESOURCE_BUDGET_OPTIONS);
  assert.equal(validateResourceBudgetOptions({ safetyMargin: 0 }).safetyMargin, 0);
  assert.equal(
    validateResourceBudgetOptions({ safetyMargin: MAX_RESOURCE_BUDGET_MARGIN }).safetyMargin,
    MAX_RESOURCE_BUDGET_MARGIN,
  );
});

test('validateResourceBudgetOptions rejects invalid margins', () => {
  assert.throws(() => validateResourceBudgetOptions({ safetyMargin: -0.01 }), /safetyMargin/);
  assert.throws(
    () => validateResourceBudgetOptions({ safetyMargin: MAX_RESOURCE_BUDGET_MARGIN + 0.01 }),
    /safetyMargin/,
  );
  assert.throws(() => validateResourceBudgetOptions({ safetyMargin: Number.NaN }), /safetyMargin/);
  assert.throws(
    () => validateResourceBudgetOptions({ safetyMargin: Number.POSITIVE_INFINITY }),
    /safetyMargin/,
  );
});

test('signer capability descriptors expose the expected shape', () => {
  assert.ok(SIGNER_CAPABILITY_NAMES.includes("signTransaction"));
  assert.ok(SIGNER_CAPABILITY_NAMES.includes("signAuthEntry"));
  assert.equal(hasSignerCapability({ capabilities: ["signTransaction"] }, "signTransaction"), true);
  assert.equal(hasSignerCapability({ capabilities: ["signTransaction"] }, "signAuthEntry"), false);
  assert.equal(hasSignerCapability({ capabilities: [] }, "signTransaction"), false);
  assert.equal(hasSignerCapability(undefined, "signTransaction"), false);
});

test('validateSignerCapabilities fails early for unsupported required features', () => {
  assert.doesNotThrow(() =>
    validateSignerCapabilities({ capabilities: ["signTransaction"] }, ["signTransaction"]),
  );
  assert.throws(
    () => validateSignerCapabilities({ capabilities: ["signTransaction"] }, ["signAuthEntry"]),
    /signAuthEntry/,
  );
  assert.throws(() => validateSignerCapabilities(undefined, ["signTransaction"]), /signTransaction/);
});

test('sensitive RPC headers are flagged by default and can be overridden', () => {
  assert.equal(isSensitiveRpcHeader("Authorization"), true);
  assert.equal(isSensitiveRpcHeader("authorization"), true);
  assert.equal(isSensitiveRpcHeader("X-API-Key"), true);
  assert.equal(isSensitiveRpcHeader("X-Custom-Header"), false);
  assert.equal(isSensitiveRpcHeader("X-Custom-Header", ["x-custom-header"]), true);
  assert.ok(DEFAULT_SENSITIVE_RPC_HEADERS.includes("authorization"));
});

test('validateRpcHeaders rejects invalid header names and values', () => {
  assert.doesNotThrow(() => validateRpcHeaders({ "X-Custom-Header": "value" }));
  assert.doesNotThrow(() => validateRpcHeaders({ Authorization: "Bearer token" }));
  assert.throws(() => validateRpcHeaders({ "": "value" }), /header/i);
  assert.throws(() => validateRpcHeaders({ "Bad Header": "value" }), /header/i);
  assert.throws(() => validateRpcHeaders({ "X-Custom-Header": "bad\r\nvalue" }), /header/i);
  assert.throws(() => validateRpcHeaders({ "X-Custom-Header": 123 as unknown as string }), /header/i);
});

test('validateRpcMiddleware accepts functions and rejects non-functions', () => {
  const middleware = (request: unknown) => request;
  assert.doesNotThrow(() => validateRpcMiddleware([middleware]));
  assert.doesNotThrow(() => validateRpcMiddleware([]));
  assert.throws(() => validateRpcMiddleware([null as unknown as typeof middleware]), /middleware/i);
  assert.throws(() => validateRpcMiddleware(["nope" as unknown as typeof middleware]), /middleware/i);
});
