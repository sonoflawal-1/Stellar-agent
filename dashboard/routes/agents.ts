/**
 * routes/agents.ts
 *
 * Agent discovery and registration endpoints extracted from server.ts (#878).
 * Mounts under /api/agents via the composition root.
 */

import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";

export interface AgentsDeps {
  getAllAgents(force?: boolean): Promise<unknown[]>;
  getAgentsPage(
    page: number,
    pageSize: number,
  ): Promise<{ items: unknown[]; page: number; pageSize: number; total: number; hasNext: boolean }>;
  matchmaking: {
    match(query: string, topK?: number): Promise<unknown[]>;
    mode: string;
  };
  validateAgentMetadata(metadata: unknown): { valid: boolean; error?: string };
  getAllJobs(): Promise<Array<Record<string, unknown>>>;
  identity: {
    register(keypair: unknown, metadata: unknown): Promise<unknown>;
    deregister(keypair: unknown): Promise<unknown>;
  };
  getKeypair(wallet: string): unknown;
  invalidateAgents(): void;
  serialize(obj: unknown): unknown;
  stellarAddressSchema: z.ZodString;
  rateLimitRead: (req: Request, res: Response, next: NextFunction) => void;
  rateLimitEmbeddingCost: (req: Request, res: Response, next: NextFunction) => void;
  optionalAuthMiddleware: (req: Request, res: Response, next: NextFunction) => void;
  requireDashboardWallet: (req: Request, res: Response, next: NextFunction) => void;
  tracedDb<T>(name: string, fn: () => Promise<T>): Promise<T>;
}

function respondWithValidationError(err: unknown, res: Response): boolean {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: "Validation error", details: err.errors });
    return true;
  }
  return false;
}

function handleRouteError(err: unknown, res: Response): void {
  if (respondWithValidationError(err, res)) return;
  res.status(500).json({ error: (err as Error).message });
}

const agentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(24),
});

const agentMatchSchema = z.object({
  query: z.string().min(1).max(500),
  topK: z.coerce.number().int().min(1).max(100).default(10),
});

export function createAgentsRouter(deps: AgentsDeps): Router {
  const router = Router();

  /**
   * GET /
   * List all agents (or a page when query params are present).
   */
  router.get("/", async (req: Request, res: Response): Promise<void> => {
    try {
      if (!("page" in req.query) && !("pageSize" in req.query)) {
        const agents = await deps.tracedDb("getAllAgents", () => deps.getAllAgents());
        res.json(deps.serialize(agents));
        return;
      }
      const parsed = agentsQuerySchema.parse(req.query);
      const result = await deps.tracedDb("getAgentsPage", () =>
        deps.getAgentsPage(parsed.page, parsed.pageSize),
      );
      res.json({ ...result, items: deps.serialize(result.items) });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * GET /:id
   * Detailed agent profile including metadata validation and reputation.
   */
  router.get("/:id", async (req: Request, res: Response): Promise<void> => {
    try {
      const agentId = String(req.params.id);
      const agents = (await deps.tracedDb("getAllAgents", () =>
        deps.getAllAgents(),
      )) as Array<Record<string, unknown>>;
      const agent = agents.find(
        (a) =>
          String(a.id ?? "") === agentId ||
          String(a.owner ?? a.address ?? a.publicKey ?? "") === agentId,
      );
      if (!agent) {
        res.status(404).json({ error: "Agent not found" });
        return;
      }

      let metadata: unknown = agent.metadata ?? null;
      if (!metadata && typeof agent.uri === "string" && agent.uri.startsWith("data:")) {
        try {
          const payload = agent.uri.slice(agent.uri.indexOf(",") + 1);
          metadata = JSON.parse(
            agent.uri.includes(";base64,")
              ? Buffer.from(payload, "base64").toString("utf8")
              : decodeURIComponent(payload),
          );
        } catch {
          metadata = null;
        }
      }

      const validation = deps.validateAgentMetadata(metadata);
      const owner = String(agent.owner ?? agent.address ?? agent.publicKey ?? "");
      const jobs = await deps.tracedDb("getAllJobs", () => deps.getAllJobs());
      const agentJobs = jobs.filter(
        (job) =>
          String(job.provider ?? job.seller ?? "") === owner ||
          String(job.client ?? job.buyer ?? "") === owner,
      );

      let completed = 0;
      let disputed = 0;
      let totalEarned = 0n;
      for (const job of agentJobs) {
        const status = typeof job.status === "string" ? job.status : "";
        if (status === "Completed") {
          completed += 1;
          if (String(job.provider ?? job.seller ?? "") === owner) {
            try { totalEarned += BigInt(job.budget as string | number | bigint); } catch { /* skip */ }
          }
        } else if (status === "Disputed") {
          disputed += 1;
        }
      }

      res.json({
        agent: deps.serialize(agent),
        metadata,
        metadataValid: validation.valid,
        ...(validation.valid ? {} : { warning: validation.error }),
        reputation: {
          completedJobs: completed,
          disputedJobs: disputed,
          totalJobs: agentJobs.length,
          totalEarned: totalEarned.toString(),
        },
        jobs: deps.serialize(agentJobs.slice(0, 50)),
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  /**
   * POST /match
   * Semantic agent discovery via cosine similarity or lexical fallback.
   */
  router.post(
    "/match",
    deps.rateLimitRead,
    deps.rateLimitEmbeddingCost,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const parsed = agentMatchSchema.parse(req.body);
        const started = process.hrtime.bigint();
        const results = await deps.matchmaking.match(parsed.query, parsed.topK);
        const latencyMs = Number(process.hrtime.bigint() - started) / 1_000_000;
        res.json({
          query: parsed.query,
          topK: parsed.topK,
          mode: deps.matchmaking.mode,
          latencyMs: Number(latencyMs.toFixed(2)),
          results,
        });
      } catch (err) {
        if (respondWithValidationError(err, res)) return;
        res.status(500).json({ error: (err as Error).message });
      }
    },
  );

  /**
   * POST /register
   * Register a new agent on-chain (requires auth in production).
   */
  router.post(
    "/register",
    deps.optionalAuthMiddleware,
    deps.requireDashboardWallet,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const schema = z.object({
          wallet: z.string(),
          metadata: z.record(z.unknown()).optional(),
        });
        const parsed = schema.parse(req.body);
        const kp = deps.getKeypair(parsed.wallet);
        const agentId = await deps.identity.register(kp, parsed.metadata ?? {});
        deps.invalidateAgents();
        res.json({ agentId: String(agentId) });
      } catch (err) {
        handleRouteError(err, res);
      }
    },
  );

  /**
   * POST /deregister
   * Remove an agent from the on-chain registry.
   */
  router.post(
    "/deregister",
    deps.optionalAuthMiddleware,
    deps.requireDashboardWallet,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const schema = z.object({ wallet: z.string() });
        const parsed = schema.parse(req.body);
        const kp = deps.getKeypair(parsed.wallet);
        await deps.identity.deregister(kp);
        deps.invalidateAgents();
        res.json({ success: true });
      } catch (err) {
        handleRouteError(err, res);
      }
    },
  );

  return router;
}
