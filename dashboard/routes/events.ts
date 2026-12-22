/**
 * routes/events.ts
 *
 * SSE event-stream endpoints extracted from server.ts (#878).
 * Mounts under /api/events (and /api/stream) via the composition root.
 */

import { Router, type Request, type Response } from "express";
import EventEmitter from "events";

export type EventFilter = {
  contract?: string;
  eventType?: string;
  address?: string;
};

export interface SorobanEventLike {
  id?: unknown;
  contractId?: string;
  eventType?: string;
  topics?: unknown[];
  data?: unknown;
  ledger?: unknown;
  txHash?: string;
  timestamp?: unknown;
}

export interface EventsDeps {
  eventHub: {
    getBufferedEvents(lastEventId?: string): SorobanEventLike[];
    on(event: "event", listener: (e: SorobanEventLike) => void): void;
    off(event: "event", listener: (e: SorobanEventLike) => void): void;
  };
  discoveryEvents: EventEmitter;
  readOnlyDb: {
    prepare(sql: string): { all(...params: unknown[]): Array<Record<string, unknown>> };
  } | null;
  matchesJobEvent(event: SorobanEventLike, contractId: string, jobId: bigint): boolean;
  getJobEventType(event: SorobanEventLike): string | null;
  getRequestNetwork(req: Request): { commerceContract: string };
  getEvents?(): Promise<SorobanEventLike[]>;
}

const SSE_HEARTBEAT_MS = 30_000;

function parseEventFilter(source: Record<string, unknown>): EventFilter {
  const pick = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;
  return {
    contract: pick(source.contract),
    eventType: pick(source.eventType ?? source.event_type),
    address: pick(source.address),
  };
}

function eventMatchesFilter(event: SorobanEventLike, filter: EventFilter): boolean {
  if (filter.contract && event.contractId !== filter.contract) return false;
  if (filter.eventType && event.eventType !== filter.eventType) return false;
  if (filter.address) {
    const topics = Array.isArray(event.topics) ? event.topics.map(String) : [];
    if (!topics.includes(filter.address)) return false;
  }
  return true;
}

type SSEStreamOptions = {
  helloData?: unknown;
  replay?: (lastEventId: string) => Array<{ event: string; data: unknown; id?: string }>;
  onEvent?: (send: (event: string, data: unknown, id?: string) => void) => void | (() => void);
};

function createSSEStream(req: Request, res: Response, options: SSEStreamOptions = {}) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-store");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  (res as any).flushHeaders?.();

  const send = (event: string, data: unknown, id?: string) => {
    try {
      if (id !== undefined) res.write(`id: ${String(id)}\n`);
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch { /* ignore closed pipe */ }
  };

  send("hello", options.helloData ?? { message: "connected" });

  const lastEventId =
    req.header("last-event-id") ??
    (typeof req.query.lastEventId === "string" ? req.query.lastEventId : undefined);
  if (lastEventId && options.replay) {
    for (const frame of options.replay(lastEventId)) {
      send(frame.event, frame.data, frame.id);
    }
  }

  const unsubscribe = options.onEvent?.(send);
  const heartbeat = setInterval(
    () => send("ping", { t: Date.now(), retryAfterMs: 25_000 }),
    SSE_HEARTBEAT_MS,
  );
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    if (typeof unsubscribe === "function") unsubscribe();
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
  return { send, cleanup };
}

export function createEventsRouter(deps: EventsDeps): Router {
  const router = Router();

  /**
   * GET /stream
   * SSE stream of newly indexed Soroban events (filterable).
   */
  router.get("/stream", (req: Request, res: Response): void => {
    const filter = parseEventFilter({
      ...req.query,
      eventType: req.query.eventType ?? req.query.filter,
    } as Record<string, unknown>);

    createSSEStream(req, res, {
      helloData: { message: "connected", filter },
      replay: (lastEventId) =>
        deps.eventHub
          .getBufferedEvents(lastEventId)
          .filter((event) => eventMatchesFilter(event, filter))
          .map((event) => ({ event: "event", data: event, id: String(event.id ?? "") })),
      onEvent: (send) => {
        const onEvent = (event: SorobanEventLike) => {
          if (eventMatchesFilter(event, filter)) send("event", event, String(event.id ?? ""));
        };
        deps.eventHub.on("event", onEvent);
        return () => deps.eventHub.off("event", onEvent);
      },
    });
  });

  /**
   * GET /
   * Paginated indexed events from the read-only database handle (or in-memory cache).
   */
  router.get("/", async (req: Request, res: Response): Promise<void> => {
    try {
      const filter = parseEventFilter(req.query as Record<string, unknown>);
      const limit = Math.min(Number(req.query.limit ?? 100) || 100, 1000);

      if (deps.readOnlyDb) {
        const clauses: string[] = [];
        const params: unknown[] = [];
        if (filter.contract) { clauses.push("contract_id = ?"); params.push(filter.contract); }
        if (filter.eventType) { clauses.push("event_type = ?"); params.push(filter.eventType); }
        const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
        const rows = deps.readOnlyDb
          .prepare(
            `SELECT id, contract_id, event_type, topics, data, ledger, tx_hash, timestamp
             FROM events ${where} ORDER BY id DESC LIMIT ?`,
          )
          .all(...params, limit) as Array<Record<string, unknown>>;
        const items = rows
          .map((row) => ({
            id: String(row.id),
            contractId: row.contract_id,
            eventType: row.event_type,
            topics: typeof row.topics === "string" ? JSON.parse(row.topics) : row.topics,
            data: typeof row.data === "string" ? JSON.parse(row.data) : row.data,
            ledger: row.ledger,
            txHash: row.tx_hash,
            timestamp: row.timestamp,
          }))
          .filter((event) => eventMatchesFilter(event as SorobanEventLike, filter));
        res.json({ items, source: "read-only" });
        return;
      }

      const allEvents = deps.getEvents
        ? await deps.getEvents()
        : ([] as SorobanEventLike[]);
      const items = allEvents
        .filter((event) => eventMatchesFilter(event, filter))
        .slice(-limit)
        .reverse();
      res.json({ items, source: "cache" });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  return router;
}

/**
 * createJobEventsRouter
 * SSE stream per job ID — mounted separately at /api/jobs/:id/events
 * in the composition root to keep parameterised routing clean.
 */
export function createJobEventsRouter(deps: EventsDeps): Router {
  const router = Router({ mergeParams: true });

  router.get("/", (req: Request, res: Response): void => {
    const { z } = require("zod");
    const numericIdParamSchema = z.object({ id: z.coerce.bigint() });
    const parsedId = numericIdParamSchema.safeParse(req.params);
    if (!parsedId.success) {
      res.status(400).json({ error: "Invalid job ID" });
      return;
    }
    const jobId = parsedId.data.id as bigint;
    const contractId = deps.getRequestNetwork(req).commerceContract;

    createSSEStream(req, res, {
      helloData: { message: "connected", jobId: jobId.toString() },
      replay: (lastEventId) =>
        deps.eventHub
          .getBufferedEvents(lastEventId)
          .filter((event) => deps.matchesJobEvent(event, contractId, jobId))
          .map((event) => {
            const eventType = deps.getJobEventType(event) ?? "event";
            return { event: eventType, data: { ...event, eventType }, id: String(event.id ?? "") };
          }),
      onEvent: (send) => {
        const onEvent = (event: SorobanEventLike) => {
          if (deps.matchesJobEvent(event, contractId, jobId)) {
            const eventType = deps.getJobEventType(event) ?? "event";
            send(eventType, { ...event, eventType }, String(event.id ?? ""));
          }
        };
        deps.eventHub.on("event", onEvent);
        return () => deps.eventHub.off("event", onEvent);
      },
    });
  });

  return router;
}
