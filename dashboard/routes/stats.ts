/**
 * routes/stats.ts
 *
 * Protocol statistics endpoints extracted from server.ts (#878).
 * Mounts under /api/stats via the composition root.
 */

import { Router, type Request, type Response } from "express";

export interface StatsDeps {
  getAllAgents(): Promise<unknown[]>;
  getAllJobs(): Promise<Array<{ status?: unknown; budget?: unknown; createdAt?: unknown; completedAt?: unknown; provider?: unknown; seller?: unknown }>>;
  getFeeBps(): Promise<number>;
  activeEscrowJobsGauge?: { set(value: number): void };
  statsCache: { ts: number; payload: unknown } | null;
  setStatsCache(cache: { ts: number; payload: unknown }): void;
  historicalStatsCache: { ts: number; payload: unknown } | null;
  setHistoricalStatsCache(cache: { ts: number; payload: unknown }): void;
  statsCacheTtlMs?: number;
}

function sendCachedJson(req: Request, res: Response, payload: unknown, ttlMs: number): void {
  const maxAge = Math.floor(ttlMs / 1000);
  res.setHeader("Cache-Control", `public, max-age=${maxAge}, stale-while-revalidate=${maxAge * 2}`);
  res.json(payload);
}

const HISTORICAL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

type HistoricalJob = {
  id?: unknown;
  status?: unknown;
  budget?: unknown;
  createdAt?: unknown;
  completedAt?: unknown;
  provider?: unknown;
  seller?: unknown;
};

function toMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && /^[0-9]+$/.test(value)) {
      if (asNum > 1e12) return asNum;
      if (asNum > 1e9) return asNum * 1000;
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function toBigIntSafe(value: unknown): bigint {
  if (value === null || value === undefined) return 0n;
  try { return BigInt(value as string | number | bigint); } catch { return 0n; }
}

function dayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function createStatsRouter(deps: StatsDeps): Router {
  const router = Router();
  const statsCacheTtlMs = deps.statsCacheTtlMs ?? 15_000;

  /**
   * GET /
   * Returns live agent/job totals and fee BPS.
   */
  router.get("/", async (req: Request, res: Response): Promise<void> => {
    try {
      const forceRefresh = req.query.refresh === "true";
      if (!forceRefresh && deps.statsCache && Date.now() - deps.statsCache.ts < statsCacheTtlMs) {
        res.json(deps.statsCache.payload);
        return;
      }
      const [agents, jobs, feeBps] = await Promise.all([
        deps.getAllAgents(),
        deps.getAllJobs(),
        deps.getFeeBps(),
      ]);
      const activeJobs = jobs.filter(
        (j) => j.status === "Funded" || j.status === "Submitted",
      ).length;
      deps.activeEscrowJobsGauge?.set(activeJobs);
      const payload = { totalAgents: agents.length, totalJobs: jobs.length, activeJobs, feeBps };
      deps.setStatsCache({ ts: Date.now(), payload });
      sendCachedJson(req, res, payload, statsCacheTtlMs);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * GET /historical
   * 30-day protocol analytics for the dashboard charts.
   */
  router.get("/historical", async (req: Request, res: Response): Promise<void> => {
    try {
      if (
        !req.query.refresh &&
        deps.historicalStatsCache &&
        Date.now() - deps.historicalStatsCache.ts < statsCacheTtlMs
      ) {
        sendCachedJson(req, res, deps.historicalStatsCache.payload, statsCacheTtlMs);
        return;
      }

      const jobs = (await deps.getAllJobs()) as HistoricalJob[];
      const now = Date.now();
      const cutoff = now - HISTORICAL_DAYS * DAY_MS;

      const dailyMap = new Map<
        string,
        { date: string; volume: bigint; count: number; active: number; settlementTimes: number[] }
      >();

      for (let d = 0; d < HISTORICAL_DAYS; d++) {
        const key = dayKey(now - d * DAY_MS);
        dailyMap.set(key, { date: key, volume: 0n, count: 0, active: 0, settlementTimes: [] });
      }

      for (const job of jobs) {
        const createdMs = toMs(job.createdAt);
        if (createdMs === null || createdMs < cutoff) continue;
        const key = dayKey(createdMs);
        const bucket = dailyMap.get(key);
        if (!bucket) continue;
        bucket.count += 1;
        bucket.volume += toBigIntSafe(job.budget);
        const statusStr = typeof job.status === "string" ? job.status : "";
        if (statusStr === "Funded" || statusStr === "Submitted") bucket.active += 1;
        if (statusStr === "Completed") {
          const completedMs = toMs(job.completedAt);
          if (completedMs !== null && createdMs !== null)
            bucket.settlementTimes.push(completedMs - createdMs);
        }
      }

      const daily = Array.from(dailyMap.values())
        .map(({ date, volume, count, active, settlementTimes }) => ({
          date,
          volume: volume.toString(),
          count,
          active,
          avgSettlementMs:
            settlementTimes.length > 0
              ? Math.round(settlementTimes.reduce((a, b) => a + b, 0) / settlementTimes.length)
              : null,
        }))
        .sort((a, b) => a.date.localeCompare(b.date));

      const payload = { daily };
      deps.setHistoricalStatsCache({ ts: Date.now(), payload });
      sendCachedJson(req, res, payload, statsCacheTtlMs);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  return router;
}
