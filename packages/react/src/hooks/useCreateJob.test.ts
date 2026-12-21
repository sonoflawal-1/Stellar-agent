import { beforeEach, describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { CreateJobParams, CreateJobResult, UseCommerceResult } from "./useCommerce";
import useCreateJobDefault, { useCreateJob } from "./useCreateJob";

const commerce = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("./useCommerce", () => ({ useCommerce: () => commerce.current }));

const params: CreateJobParams = {
  provider: "GPROVIDER",
  evaluator: "GEVALUATOR",
  budget: 10_000_000n,
  description: "Build a dashboard",
};
const jobA: CreateJobResult = { jobId: 1n, txHash: "hash-a" };
const jobB: CreateJobResult = { jobId: 2n, txHash: "hash-b" };

const createJob = vi.fn<Parameters<UseCommerceResult["createJob"]>, Promise<CreateJobResult>>();
const resetCommerce = vi.fn();

function setCommerce(overrides: Partial<UseCommerceResult> = {}) {
  commerce.current = {
    status: "idle",
    isPending: false,
    txHash: null,
    error: null,
    createJob,
    reset: resetCommerce,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useCreateJob", () => {
  beforeEach(() => {
    createJob.mockReset();
    resetCommerce.mockReset();
    setCommerce();
  });

  it("exposes the same hook as named and default export", () => {
    expect(useCreateJobDefault).toBe(useCreateJob);
  });

  it("starts idle with no result", () => {
    const { result } = renderHook(() => useCreateJob());

    expect(result.current).toMatchObject({
      result: null,
      status: "idle",
      txHash: null,
      isPending: false,
      error: null,
    });
    expect(createJob).not.toHaveBeenCalled();
  });

  it("mirrors pending, confirmed and failed state from useCommerce", () => {
    const { result, rerender } = renderHook(() => useCreateJob());

    setCommerce({ status: "signing", isPending: true });
    rerender();
    expect(result.current).toMatchObject({ status: "signing", isPending: true });

    setCommerce({ status: "confirmed", txHash: "hash-a" });
    rerender();
    expect(result.current).toMatchObject({
      status: "confirmed",
      isPending: false,
      txHash: "hash-a",
    });

    const error = new Error("Insufficient escrow balance");
    setCommerce({ status: "failed", error });
    rerender();
    expect(result.current).toMatchObject({ status: "failed", isPending: false });
    expect(result.current.error).toBe(error);
  });

  it("forwards a params object, then returns and stores the created job", async () => {
    createJob.mockResolvedValue(jobA);
    const { result } = renderHook(() => useCreateJob());

    let returned: CreateJobResult | undefined;
    await act(async () => {
      returned = await result.current.createJob(params);
    });

    expect(createJob).toHaveBeenCalledTimes(1);
    expect(createJob.mock.calls[0][0]).toBe(params);
    expect(returned).toBe(jobA);
    expect(result.current.result).toBe(jobA);
  });

  it("forwards positional arguments in order", async () => {
    createJob.mockResolvedValue(jobA);
    const { result } = renderHook(() => useCreateJob());

    await act(async () => {
      await result.current.createJob("GPROVIDER", "GEVALUATOR", "500", "Write copy", "CTOKEN");
    });

    expect(createJob).toHaveBeenCalledWith(
      "GPROVIDER",
      "GEVALUATOR",
      "500",
      "Write copy",
      "CTOKEN",
    );
  });

  it.each([
    ["invalid input", new SyntaxError("Cannot convert abc to a BigInt")],
    ["a failed transaction", new Error("Insufficient escrow balance")],
  ])("rethrows %s and leaves result null", async (_label, error) => {
    createJob.mockRejectedValue(error);
    const { result } = renderHook(() => useCreateJob());

    await act(async () => {
      await expect(result.current.createJob({ ...params, budget: "abc" })).rejects.toBe(error);
    });

    expect(result.current.result).toBeNull();
  });

  it("keeps the last created job when a later call fails", async () => {
    createJob.mockResolvedValueOnce(jobA).mockRejectedValueOnce(new Error("rejected"));
    const { result } = renderHook(() => useCreateJob());

    await act(async () => {
      await result.current.createJob(params);
    });
    await act(async () => {
      await expect(result.current.createJob(params)).rejects.toThrow("rejected");
    });

    expect(result.current.result).toBe(jobA);
  });

  it("reset clears the result and the underlying transaction", async () => {
    createJob.mockResolvedValue(jobA);
    const { result } = renderHook(() => useCreateJob());
    await act(async () => {
      await result.current.createJob(params);
    });

    act(() => result.current.reset());

    expect(result.current.result).toBeNull();
    expect(resetCommerce).toHaveBeenCalledTimes(1);
  });

  it("gives each overlapping caller its own job", async () => {
    const [first, second] = [deferred<CreateJobResult>(), deferred<CreateJobResult>()];
    createJob.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useCreateJob());

    const callA = result.current.createJob(params);
    const callB = result.current.createJob(params);
    await act(async () => {
      first.resolve(jobA);
      await callA;
    });
    expect(result.current.result).toBe(jobA);

    await act(async () => {
      second.resolve(jobB);
      await callB;
    });
    expect(result.current.result).toBe(jobB);
    await expect(callA).resolves.toBe(jobA);
    await expect(callB).resolves.toBe(jobB);
  });

  it("still settles the caller, without touching state, after unmount", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const pending = deferred<CreateJobResult>();
    createJob.mockReturnValue(pending.promise);
    const { result, unmount } = renderHook(() => useCreateJob());
    const call = result.current.createJob(params);

    unmount();
    await act(async () => pending.resolve(jobA));

    await expect(call).resolves.toBe(jobA);
    expect(result.current.result).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
