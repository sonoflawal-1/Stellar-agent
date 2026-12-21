import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Database from "better-sqlite3";
import { xdr } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventStore } from "./db.js";
import { createMetricsHandler, recordChainProgress, registry, resetMetrics } from "./metrics.js";
import { SorobanEventPoller, type SorobanRpcClient } from "./poller.js";
import { dispatchWebhook } from "./webhooks.js";

type Labels = Record<string, string>;

/** Value of one sample, or undefined when the series is not exposed. */
async function sample(name: string, labels: Labels = {}): Promise<number | undefined> {
  for (const metric of await registry.getMetricsAsJSON()) {
    for (const v of metric.values as { value: number; labels: Labels; metricName?: string }[]) {
      if ((v.metricName ?? metric.name) !== name) continue;
      if (Object.entries(labels).every(([k, val]) => v.labels[k] === val)) return v.value;
    }
  }
  return undefined;
}

beforeEach(() => {
  resetMetrics();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("chain progress gauges", () => {
  it("exposes no ledger or lag series before anything is known", async () => {
    // A default of 0 would read as "fully caught up".
    expect(await sample("indexer_last_processed_ledger")).toBeUndefined();
    expect(await sample("indexer_lag_ledgers")).toBeUndefined();
    expect(await sample("indexer_last_successful_poll_timestamp_seconds")).toBeUndefined();
  });

  it("omits lag while no ledger has been processed", async () => {
    recordChainProgress(null, 100);
    expect(await sample("indexer_chain_tip_ledger")).toBe(100);
    expect(await sample("indexer_lag_ledgers")).toBeUndefined();
  });

  it("never reports negative lag", async () => {
    recordChainProgress(101, 100);
    expect(await sample("indexer_lag_ledgers")).toBe(0);
  });
});

describe("poller metrics", () => {
  function setup(rpc: Partial<SorobanRpcClient> = {}) {
    let last: number | null = null;
    const store = {
      getLastIndexedLedger: () => last,
      getIndexedLedgerHash: () => null,
      insertEventsBatch: vi.fn((_events: unknown[], ledger: number) => {
        last = ledger;
      }),
    };
    const client = {
      getLatestLedger: async () => ({ sequence: 100 }),
      getEvents: async () => ({
        events: ["JobCreated", "JobCreated", "SomethingElse"].map((name, i) => ({
          ledger: 90,
          id: `0-${i}`,
          topic: [xdr.ScVal.scvSymbol(name)],
        })),
      }),
      ...rpc,
    } as unknown as SorobanRpcClient;
    const poller = new SorobanEventPoller(client, store as never, ["C1"], 1, {
      intervalMs: 60_000,
      confirmationDepth: 5,
    });
    return { store, pollOnce: () => poller.start().finally(() => poller.stop()) };
  }

  it("records tip, processed ledger, lag, events and success time", async () => {
    const before = Date.now() / 1000;
    await setup().pollOnce();
    expect(await sample("indexer_chain_tip_ledger")).toBe(100);
    expect(await sample("indexer_last_processed_ledger")).toBe(95);
    expect(await sample("indexer_lag_ledgers")).toBe(5);
    expect(await sample("stellar_events_ingested_total", { event_type: "JobCreated" })).toBe(2);
    expect(await sample("stellar_events_ingested_total", { event_type: "other" })).toBe(1);
    expect(
      await sample("indexer_last_successful_poll_timestamp_seconds"),
    ).toBeGreaterThanOrEqual(before);
  });

  it("counts an idle poll as successful", async () => {
    const { pollOnce } = setup();
    await pollOnce();
    resetMetrics();
    await pollOnce();
    expect(await sample("indexer_last_successful_poll_timestamp_seconds")).toBeDefined();
    expect(await sample("indexer_lag_ledgers")).toBe(5);
  });

  it("does not record success when the RPC is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup({
      getLatestLedger: async () => {
        throw new Error("down");
      },
    }).pollOnce();
    expect(await sample("indexer_last_successful_poll_timestamp_seconds")).toBeUndefined();
  });

  it("does not record success when fetching a contract's events fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup({
      getEvents: async () => {
        throw new Error("down");
      },
    }).pollOnce();
    expect(await sample("indexer_last_successful_poll_timestamp_seconds")).toBeUndefined();
  });

  it("counts neither events nor success, but updates the tip, when the DB write fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, pollOnce } = setup();
    store.insertEventsBatch.mockImplementation(() => {
      throw new Error("disk full");
    });
    await pollOnce();
    expect(await sample("indexer_chain_tip_ledger")).toBe(100);
    expect(await sample("stellar_events_ingested_total", { event_type: "JobCreated" })).toBeUndefined();
    expect(await sample("indexer_last_successful_poll_timestamp_seconds")).toBeUndefined();
  });
});

describe("webhook metrics", () => {
  const send = (status: number) =>
    dispatchWebhook(
      { url: "https://agent.example/hook", secret: "s" },
      { event: "JobCreated", jobId: "1", budget: 1, client: "c", description: "d" },
      { fetchImpl: async () => ({ ok: status < 300, status }), sleepImpl: async () => {} },
    );

  it("starts both results at zero so rate() sees the first failure", async () => {
    expect(await sample("indexer_webhook_deliveries_total", { result: "failure" })).toBe(0);
    expect(await sample("indexer_webhook_deliveries_total", { result: "success" })).toBe(0);
  });

  it("counts a delivery once, after retries are exhausted", async () => {
    await send(200);
    await send(500);
    await send(400);
    expect(await sample("indexer_webhook_deliveries_total", { result: "success" })).toBe(1);
    expect(await sample("indexer_webhook_deliveries_total", { result: "failure" })).toBe(2);
  });
});

describe("DB latency metrics", () => {
  function makeStore() {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE events (ledger, ledger_hash, timestamp, contract, event_type, payload NOT NULL);
      CREATE TABLE indexer_state (key TEXT PRIMARY KEY, value);
      CREATE TABLE agent_reputation (agent_id TEXT PRIMARY KEY, score, breakdown, updated_at, scoring_version);
      CREATE TABLE dashboard_cache (cache_key TEXT PRIMARY KEY, value, updated_at);
    `);
    return { db, store: new EventStore(db) };
  }
  const count = (operation: string, status: string) =>
    sample("indexer_db_operation_duration_seconds_count", { operation, status });
  const event = { ledger: 1, timestamp: 1, contract: "C", event_type: "JobCreated", payload: {} };

  it("times reads and batch inserts", async () => {
    const { db, store } = makeStore();
    store.insertEventsBatch([event]);
    expect(store.count()).toBe(1);
    expect(await count("db.events.insertBatch", "ok")).toBe(1);
    expect(await count("db.events.count", "ok")).toBe(1);
    db.close();
  });

  it("labels failed operations and rethrows", async () => {
    const { db, store } = makeStore();
    db.exec("DROP TABLE events");
    expect(() => store.insertEventsBatch([event])).toThrow();
    expect(await count("db.events.insertBatch", "error")).toBe(1);
    db.close();
  });
});

describe("GET /metrics", () => {
  let server: Server | undefined;
  afterEach(() => void server?.close());

  async function serve(token?: string): Promise<string> {
    const handler = createMetricsHandler(token);
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/metrics`;
  }

  it("serves the Prometheus text format", async () => {
    recordChainProgress(95, 100);
    const res = await fetch(await serve());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toMatch(/^indexer_lag_ledgers 5$/m);
  });

  it("requires the bearer token when one is configured", async () => {
    const url = await serve("s3cret");
    const get = (authorization?: string) =>
      fetch(url, { headers: authorization ? { authorization } : {} }).then((r) => r.status);
    expect(await get()).toBe(401);
    expect(await get("Bearer wrong")).toBe(401);
    expect(await get("Bearer s3cret")).toBe(200);
  });

  it("rejects other methods", async () => {
    expect((await fetch(await serve(), { method: "POST" })).status).toBe(405);
  });
});
