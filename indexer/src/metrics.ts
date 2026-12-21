import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Counter, Gauge, Histogram, Registry } from "prom-client";

/**
 * Prometheus metrics for the indexer, served at `GET /metrics`.
 * Every metric is documented in docs/OBSERVABILITY.md; keep the two in sync.
 */
export const registry = new Registry();
const registers = [registry];

const chainTip = new Gauge({
  name: "indexer_chain_tip_ledger",
  help: "Latest ledger reported by Soroban RPC at the last poll.",
  registers,
});

const lastProcessed = new Gauge({
  name: "indexer_last_processed_ledger",
  help: "Last ledger persisted by the indexer.",
  registers,
});

const lag = new Gauge({
  name: "indexer_lag_ledgers",
  help: "Ledgers between the chain tip and the last processed ledger, as of the last poll.",
  registers,
});

const lastSuccessfulPoll = new Gauge({
  name: "indexer_last_successful_poll_timestamp_seconds",
  help: "Unix time of the last poll that completed without an RPC or database error.",
  registers,
});

const eventsIngested = new Counter({
  name: "stellar_events_ingested_total",
  help: "Contract events persisted by the indexer.",
  labelNames: ["event_type"] as const,
  registers,
});

const webhookDeliveries = new Counter({
  name: "indexer_webhook_deliveries_total",
  help: "Webhook deliveries by final result, after retries.",
  labelNames: ["result"] as const,
  registers,
});

const dbDuration = new Histogram({
  name: "indexer_db_operation_duration_seconds",
  help: "Duration of indexer database operations.",
  labelNames: ["operation", "status"] as const,
  buckets: [0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5],
  registers,
});

/** Clears all values, leaving series that are not known yet unexposed. */
export function resetMetrics(): void {
  registry.resetMetrics();
  // prom-client initialises unlabelled gauges to 0, which for lag would read
  // as "fully caught up". Drop the samples until there is a real value.
  for (const gauge of [chainTip, lastProcessed, lag, lastSuccessfulPoll]) gauge.remove();
  // Start both results at 0 so rate()/increase() see the first failure.
  webhookDeliveries.inc({ result: "success" }, 0);
  webhookDeliveries.inc({ result: "failure" }, 0);
}
resetMetrics();

/** Records the poller's position relative to the chain tip. */
export function recordChainProgress(processedLedger: number | null, tipLedger: number): void {
  chainTip.set(tipLedger);
  if (processedLedger === null) {
    lastProcessed.remove();
    lag.remove();
    return;
  }
  lastProcessed.set(processedLedger);
  lag.set(Math.max(0, tipLedger - processedLedger));
}

export function recordPollSuccess(): void {
  lastSuccessfulPoll.setToCurrentTime();
}

export function recordEventIngested(eventType: string): void {
  eventsIngested.inc({ event_type: eventType });
}

export function recordWebhookDelivery(ok: boolean): void {
  webhookDeliveries.inc({ result: ok ? "success" : "failure" });
}

export function recordDbOperation(
  operation: string,
  status: "ok" | "error",
  durationSeconds: number,
): void {
  dbDuration.observe({ operation, status }, durationSeconds);
}

function isAuthorized(header: string | undefined, token: string): boolean {
  // Hash both sides so the comparison is constant-time for any input length.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header ?? ""), digest(`Bearer ${token}`));
}

/**
 * Creates the `GET /metrics` handler. When `bearerToken` is non-empty,
 * requests must send it as `Authorization: Bearer <token>`.
 */
export function createMetricsHandler(
  bearerToken?: string,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" }).end();
      return;
    }
    if (bearerToken && !isAuthorized(req.headers.authorization, bearerToken)) {
      res.writeHead(401, { "www-authenticate": "Bearer" }).end();
      return;
    }
    try {
      const body = await registry.metrics();
      res.writeHead(200, { "content-type": registry.contentType }).end(body);
    } catch {
      res.writeHead(500).end();
    }
  };
}
