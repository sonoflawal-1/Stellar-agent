/**
 * Tests for sdk/src/contractErrors.ts (#872)
 *
 * Verifies that:
 * - Every on-chain error code maps to a named subclass.
 * - instanceof works across the BearContractError hierarchy.
 * - createContractError returns the right subclass.
 * - wrapAsTypedContractError parses Error(Contract, #n) strings.
 */

import { describe, it, expect } from "vitest";
import {
  BearContractError,
  CONTRACT_ERRORS,
  createContractError,
  wrapAsTypedContractError,
  wrapContractError,
  // agentic-commerce subclasses
  SelfEscrowError,
  InvalidPartiesError,
  ContractPausedError,
  JobNotFoundError,
  JobNotOpenError,
  CommerceUnauthorizedError,
  InvalidStateError,
  DeadlinePassedError,
  DeadlineNotPassedError,
  InvalidAmountError,
  InsufficientEscrowError,
  AlreadyAppliedError,
  NotAppliedError,
  SlippageExceededError,
  // agent-identity subclasses
  AgentNotFoundError,
  AlreadyRegisteredError,
  IdentityUnauthorizedError,
  InvalidMetadataError,
  AgentInactiveError,
  InvalidAddressError,
  DuplicateAgentError,
  InvalidUriError,
} from "./contractErrors.js";

// ---------------------------------------------------------------------------
// agentic-commerce subclasses
// ---------------------------------------------------------------------------

describe("agentic-commerce typed error subclasses", () => {
  const cases: Array<[number, new () => BearContractError, string]> = [
    [1, SelfEscrowError, "SelfEscrowError"],
    [2, InvalidPartiesError, "InvalidPartiesError"],
    [3, ContractPausedError, "ContractPausedError"],
    [4, JobNotFoundError, "JobNotFoundError"],
    [5, JobNotOpenError, "JobNotOpenError"],
    [6, CommerceUnauthorizedError, "CommerceUnauthorizedError"],
    [7, InvalidStateError, "InvalidStateError"],
    [8, DeadlinePassedError, "DeadlinePassedError"],
    [9, DeadlineNotPassedError, "DeadlineNotPassedError"],
    [10, InvalidAmountError, "InvalidAmountError"],
    [11, InsufficientEscrowError, "InsufficientEscrowError"],
    [12, AlreadyAppliedError, "AlreadyAppliedError"],
    [13, NotAppliedError, "NotAppliedError"],
    [14, SlippageExceededError, "SlippageExceededError"],
  ];

  for (const [code, Ctor, name] of cases) {
    describe(name, () => {
      it("is an instance of BearContractError", () => {
        const err = new Ctor();
        expect(err).toBeInstanceOf(BearContractError);
        expect(err).toBeInstanceOf(Error);
      });

      it(`has name "${name}"`, () => {
        expect(new Ctor().name).toBe(name);
      });

      it(`has code ${code}`, () => {
        expect(new Ctor().code).toBe(code);
      });

      it('has contract "agentic-commerce"', () => {
        expect(new Ctor().contract).toBe("agentic-commerce");
      });

      it("passes instanceof check as its own class", () => {
        expect(new Ctor()).toBeInstanceOf(Ctor);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// agent-identity subclasses
// ---------------------------------------------------------------------------

describe("agent-identity typed error subclasses", () => {
  const cases: Array<[number, new () => BearContractError, string]> = [
    [1, AgentNotFoundError, "AgentNotFoundError"],
    [2, AlreadyRegisteredError, "AlreadyRegisteredError"],
    [3, IdentityUnauthorizedError, "IdentityUnauthorizedError"],
    [4, InvalidMetadataError, "InvalidMetadataError"],
    [5, AgentInactiveError, "AgentInactiveError"],
    [6, InvalidAddressError, "InvalidAddressError"],
    [7, DuplicateAgentError, "DuplicateAgentError"],
    [8, InvalidUriError, "InvalidUriError"],
  ];

  for (const [code, Ctor, name] of cases) {
    describe(name, () => {
      it("is an instance of BearContractError", () => {
        expect(new Ctor()).toBeInstanceOf(BearContractError);
      });

      it(`has code ${code}`, () => {
        expect(new Ctor().code).toBe(code);
      });

      it('has contract "agent-identity"', () => {
        expect(new Ctor().contract).toBe("agent-identity");
      });
    });
  }
});

// ---------------------------------------------------------------------------
// createContractError factory
// ---------------------------------------------------------------------------

describe("createContractError", () => {
  it("returns a SelfEscrowError for code 1 on agentic-commerce", () => {
    const err = createContractError("agentic-commerce", 1);
    expect(err).toBeInstanceOf(SelfEscrowError);
    expect(err).toBeInstanceOf(BearContractError);
  });

  it("returns an AgentNotFoundError for code 1 on agent-identity", () => {
    const err = createContractError("agent-identity", 1);
    expect(err).toBeInstanceOf(AgentNotFoundError);
  });

  it("returns a plain BearContractError for an unmapped code", () => {
    const err = createContractError("agentic-commerce", 999);
    expect(err).toBeInstanceOf(BearContractError);
    expect(err.constructor).toBe(BearContractError);
  });

  it("returns a plain BearContractError for an unknown contract", () => {
    const err = createContractError("unknown-contract", 1);
    expect(err).toBeInstanceOf(BearContractError);
  });

  it("covers all agentic-commerce codes from CONTRACT_ERRORS", () => {
    const commerceErrors = CONTRACT_ERRORS["agentic-commerce"];
    for (const code of Object.keys(commerceErrors).map(Number)) {
      const err = createContractError("agentic-commerce", code);
      expect(err).toBeInstanceOf(BearContractError);
    }
  });

  it("covers all agent-identity codes from CONTRACT_ERRORS", () => {
    const identityErrors = CONTRACT_ERRORS["agent-identity"];
    for (const code of Object.keys(identityErrors).map(Number)) {
      const err = createContractError("agent-identity", code);
      expect(err).toBeInstanceOf(BearContractError);
    }
  });
});

// ---------------------------------------------------------------------------
// wrapAsTypedContractError
// ---------------------------------------------------------------------------

describe("wrapAsTypedContractError", () => {
  it("wraps an Error(Contract, #1) string into SelfEscrowError", () => {
    const raw = new Error("transaction failed: Error(Contract, #1)");
    const wrapped = wrapAsTypedContractError(raw, "agentic-commerce");
    expect(wrapped).toBeInstanceOf(SelfEscrowError);
  });

  it("wraps a plain string with error code", () => {
    const wrapped = wrapAsTypedContractError("Error(Contract, #4)", "agentic-commerce");
    expect(wrapped).toBeInstanceOf(JobNotFoundError);
  });

  it("supports the form without # prefix", () => {
    const wrapped = wrapAsTypedContractError("Error(Contract, 2)", "agentic-commerce");
    expect(wrapped).toBeInstanceOf(InvalidPartiesError);
  });

  it("returns non-contract errors unchanged", () => {
    const original = new Error("network timeout");
    const result = wrapAsTypedContractError(original, "agentic-commerce");
    expect(result).toBe(original);
  });

  it("returns existing BearContractError instances unchanged", () => {
    const original = new SelfEscrowError();
    const result = wrapAsTypedContractError(original, "agentic-commerce");
    expect(result).toBe(original);
  });

  it("handles agent-identity errors", () => {
    const raw = new Error("Error(Contract, #2)");
    const wrapped = wrapAsTypedContractError(raw, "agent-identity");
    expect(wrapped).toBeInstanceOf(AlreadyRegisteredError);
  });
});

// ---------------------------------------------------------------------------
// Re-exported wrapContractError still works
// ---------------------------------------------------------------------------

describe("wrapContractError (re-exported)", () => {
  it("wraps a contract error into BearContractError", () => {
    const raw = new Error("Error(Contract, #1)");
    const result = wrapContractError(raw, "agentic-commerce");
    expect(result).toBeInstanceOf(BearContractError);
  });

  it("passes through non-contract errors", () => {
    const original = new Error("random error");
    expect(wrapContractError(original, "agentic-commerce")).toBe(original);
  });
});
