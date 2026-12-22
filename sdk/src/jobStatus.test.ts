/**
 * Tests for sdk/src/jobStatus.ts
 *
 * Verifies that the JobStatus enum, JobStatusFromNumber map, and their
 * relationship to the on-chain Rust enum are all internally consistent.
 */

import { describe, it, expect } from "vitest";
import { JobStatus, JobStatusFromNumber } from "./jobStatus.js";

// ---------------------------------------------------------------------------
// JobStatus enum
// ---------------------------------------------------------------------------

describe("JobStatus enum", () => {
  it("contains all expected string variants", () => {
    const expected = [
      "Open",
      "Funded",
      "Submitted",
      "Completed",
      "Rejected",
      "Cancelled",
      "Disputed",
    ];
    for (const variant of expected) {
      expect(Object.values(JobStatus)).toContain(variant);
    }
  });

  it("string values match their key names (round-trip identity)", () => {
    for (const [key, value] of Object.entries(JobStatus)) {
      expect(key).toBe(value);
    }
  });
});

// ---------------------------------------------------------------------------
// JobStatusFromNumber
// ---------------------------------------------------------------------------

describe("JobStatusFromNumber", () => {
  it("maps numeric codes 0–6 to the correct JobStatus variant", () => {
    expect(JobStatusFromNumber[0]).toBe(JobStatus.Open);
    expect(JobStatusFromNumber[1]).toBe(JobStatus.Funded);
    expect(JobStatusFromNumber[2]).toBe(JobStatus.Submitted);
    expect(JobStatusFromNumber[3]).toBe(JobStatus.Completed);
    expect(JobStatusFromNumber[4]).toBe(JobStatus.Rejected);
    expect(JobStatusFromNumber[5]).toBe(JobStatus.Cancelled);
    expect(JobStatusFromNumber[6]).toBe(JobStatus.Disputed);
  });

  it("covers every variant in JobStatus — no variant is unmapped", () => {
    const mappedValues = new Set(Object.values(JobStatusFromNumber));
    for (const variant of Object.values(JobStatus)) {
      expect(mappedValues.has(variant)).toBe(true);
    }
  });

  it("contains exactly 7 entries (one per enum variant)", () => {
    expect(Object.keys(JobStatusFromNumber)).toHaveLength(7);
  });

  it("has no gaps in the numeric range 0–6", () => {
    for (let i = 0; i <= 6; i++) {
      expect(JobStatusFromNumber).toHaveProperty(String(i));
    }
  });

  it("does not map codes outside 0–6", () => {
    expect(JobStatusFromNumber[7]).toBeUndefined();
    expect(JobStatusFromNumber[-1]).toBeUndefined();
  });

  it("resolves the same JobStatus value regardless of whether the input came from the enum or was inlined as a string", () => {
    // This is the bug guard: an earlier version returned a one-element array
    // instead of a plain string because scValToNative decoded the enum variant
    // to [{ Funded: null }] rather than "Funded".
    const resolved = JobStatusFromNumber[1];
    // Must be a plain string — not an array, not an object.
    expect(typeof resolved).toBe("string");
    expect(Array.isArray(resolved)).toBe(false);
    expect(resolved).toBe("Funded");
  });
});

// ---------------------------------------------------------------------------
// Synchronisation with the contract enum declaration order
// ---------------------------------------------------------------------------

describe("JobStatusFromNumber order matches the Rust enum declaration", () => {
  // The Rust enum in `agentic-commerce/src/lib.rs` declares variants in this
  // order (0-indexed).  If the contract ever grows a new variant it MUST be
  // appended so the numeric codes stay stable.
  const expectedOrder: Array<[number, JobStatus]> = [
    [0, JobStatus.Open],
    [1, JobStatus.Funded],
    [2, JobStatus.Submitted],
    [3, JobStatus.Completed],
    [4, JobStatus.Rejected],
    [5, JobStatus.Cancelled],
    [6, JobStatus.Disputed],
  ];

  for (const [code, variant] of expectedOrder) {
    it(`code ${code} → ${variant}`, () => {
      expect(JobStatusFromNumber[code]).toBe(variant);
    });
  }
});
