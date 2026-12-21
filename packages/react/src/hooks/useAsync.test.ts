import { describe, it, expect, vi, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import useAsyncDefault, { useAsync } from "./useAsync";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Loader whose successive calls return the given deferreds in order. */
function queuedLoader<T>(...queue: Deferred<T>[]) {
  let call = 0;
  return vi.fn(() => queue[call++].promise);
}

describe("useAsync", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exposes the same hook as named and default export", () => {
    expect(useAsyncDefault).toBe(useAsync);
  });

  describe("state transitions", () => {
    it("goes from loading to success", async () => {
      const first = deferred<string>();
      const loader = queuedLoader(first);
      const { result } = renderHook(() => useAsync(loader));

      expect(result.current).toMatchObject({ data: null, loading: true, error: null });

      await act(async () => first.resolve("agent"));

      expect(result.current).toMatchObject({ data: "agent", loading: false, error: null });
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it("goes from loading to error and preserves the Error instance", async () => {
      const first = deferred<string>();
      const { result } = renderHook(() => useAsync(() => first.promise));
      const failure = new Error("rpc down");

      await act(async () => first.reject(failure));

      expect(result.current).toMatchObject({ data: null, loading: false });
      expect(result.current.error).toBe(failure);
    });

    it.each([
      ["a string", "timeout", "timeout"],
      ["undefined", undefined, "undefined"],
      ["an object", { code: 500 }, "[object Object]"],
    ])("wraps %s rejection in an Error", async (_label, reason, message) => {
      const { result } = renderHook(() => useAsync(() => Promise.reject(reason)));

      await waitFor(() => expect(result.current.loading).toBe(false));

      expect(result.current.error).toBeInstanceOf(Error);
      expect(result.current.error?.message).toBe(message);
    });

    it("captures a loader that throws synchronously", async () => {
      const failure = new Error("invalid agent id");
      const { result } = renderHook(() =>
        useAsync<string>(() => {
          throw failure;
        }),
      );

      await waitFor(() => expect(result.current.loading).toBe(false));

      expect(result.current.error).toBe(failure);
    });
  });

  describe("refetch", () => {
    it("keeps the previous data while loading, then replaces it", async () => {
      const [first, second] = [deferred<string>(), deferred<string>()];
      const loader = queuedLoader(first, second);
      const { result } = renderHook(() => useAsync(loader));
      await act(async () => first.resolve("old"));

      act(() => void result.current.refetch());
      expect(result.current).toMatchObject({ data: "old", loading: true, error: null });

      await act(async () => second.resolve("new"));
      expect(result.current).toMatchObject({ data: "new", loading: false, error: null });
    });

    it("drops the previous data when it fails", async () => {
      const [first, second] = [deferred<string>(), deferred<string>()];
      const loader = queuedLoader(first, second);
      const { result } = renderHook(() => useAsync(loader));
      await act(async () => first.resolve("old"));

      act(() => void result.current.refetch());
      await act(async () => second.reject(new Error("gone")));

      expect(result.current).toMatchObject({ data: null, loading: false });
      expect(result.current.error?.message).toBe("gone");
    });

    it("clears a previous error immediately and recovers", async () => {
      const [first, second] = [deferred<string>(), deferred<string>()];
      const loader = queuedLoader(first, second);
      const { result } = renderHook(() => useAsync(loader));
      await act(async () => first.reject(new Error("flaky")));
      expect(result.current.error).not.toBeNull();

      act(() => void result.current.refetch());
      expect(result.current).toMatchObject({ loading: true, error: null });

      await act(async () => second.resolve("ok"));
      expect(result.current).toMatchObject({ data: "ok", loading: false, error: null });
    });
  });

  describe("dependencies", () => {
    it("does not reload when re-rendered with the same deps", async () => {
      const loader = vi.fn(async (id: number) => `agent-${id}`);
      const { result, rerender } = renderHook(({ id }) => useAsync(() => loader(id), [id]), {
        initialProps: { id: 1 },
      });
      await waitFor(() => expect(result.current.data).toBe("agent-1"));
      const { refetch } = result.current;

      rerender({ id: 1 });

      expect(loader).toHaveBeenCalledTimes(1);
      expect(result.current.refetch).toBe(refetch);
    });

    it("reloads with the latest loader when deps change", async () => {
      const loader = vi.fn(async (id: number) => `agent-${id}`);
      const { result, rerender } = renderHook(({ id }) => useAsync(() => loader(id), [id]), {
        initialProps: { id: 1 },
      });
      await waitFor(() => expect(result.current.data).toBe("agent-1"));

      rerender({ id: 2 });

      expect(result.current.loading).toBe(true);
      await waitFor(() => expect(result.current.data).toBe("agent-2"));
      expect(loader.mock.calls).toEqual([[1], [2]]);
    });
  });

  describe("overlapping calls", () => {
    it.each(["resolves", "rejects"] as const)(
      "ignores a stale call that %s after the latest one",
      async (outcome) => {
        const [stale, latest] = [deferred<string>(), deferred<string>()];
        const loader = queuedLoader(stale, latest);
        const { result } = renderHook(() => useAsync(loader));
        act(() => void result.current.refetch());

        await act(async () => latest.resolve("latest"));
        await act(async () =>
          outcome === "resolves" ? stale.resolve("stale") : stale.reject(new Error("stale")),
        );

        expect(result.current).toMatchObject({ data: "latest", loading: false, error: null });
      },
    );

    it("stays loading when a stale call settles before the latest one", async () => {
      const [stale, latest] = [deferred<string>(), deferred<string>()];
      const loader = queuedLoader(stale, latest);
      const { result } = renderHook(() => useAsync(loader));
      act(() => void result.current.refetch());

      await act(async () => stale.resolve("stale"));
      expect(result.current).toMatchObject({ data: null, loading: true });

      await act(async () => latest.resolve("latest"));
      expect(result.current).toMatchObject({ data: "latest", loading: false });
    });

    it("ignores the result for superseded deps", async () => {
      const pending: Record<number, Deferred<string>> = { 1: deferred(), 2: deferred() };
      const { result, rerender } = renderHook(
        ({ id }) => useAsync(() => pending[id].promise, [id]),
        { initialProps: { id: 1 } },
      );
      rerender({ id: 2 });

      await act(async () => pending[2].resolve("agent-2"));
      await act(async () => pending[1].resolve("agent-1"));

      expect(result.current.data).toBe("agent-2");
    });
  });

  describe("unmount", () => {
    // React 18 no longer warns about setState after unmount, so observe that
    // nothing re-renders and that the settled promise is handled quietly.
    it.each(["resolves", "rejects"] as const)(
      "does not update state when the loader %s after unmount",
      async (outcome) => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const pending = deferred<string>();
        const { result, unmount } = renderHook(() => useAsync(() => pending.promise));
        const lastState = result.current;

        unmount();
        await act(async () =>
          outcome === "resolves" ? pending.resolve("late") : pending.reject(new Error("late")),
        );

        expect(result.current).toBe(lastState);
        expect(consoleError).not.toHaveBeenCalled();
      },
    );
  });
});
