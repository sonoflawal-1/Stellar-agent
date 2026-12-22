/**
 * routes/jobs.ts
 *
 * Job lifecycle endpoints extracted from server.ts (#878).
 * Mounts under /api/jobs via the composition root.
 */

import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";

export interface JobsDeps {
  getJobsPage(
    page: number,
    pageSize: number,
  ): Promise<{ items: Array<Record<string, unknown>>; page: number; pageSize: number; total: number; hasNext: boolean }>;
  commerce: {
    createJob(
      kp: unknown,
      provider: string,
      evaluator: string,
      usdcToken: string,
      budget: bigint,
      description: string,
    ): Promise<unknown>;
    submit(kp: unknown, jobId: bigint, deliverable: string): Promise<void>;
    approveJob(kp: unknown, jobId: bigint): Promise<unknown>;
    releasePayment(kp: unknown, jobId: bigint): Promise<void>;
    disputeJob(kp: unknown, jobId: bigint, reason: string): Promise<void>;
    claimRefund(kp: unknown, jobId: bigint): Promise<void>;
    cancelJob(kp: unknown, jobId: bigint): Promise<void>;
    getEvaluatorProgress(jobId: bigint): Promise<unknown>;
  };
  identity: {
    agentOf(address: string): Promise<bigint | null>;
  };
  deliverableValidator: {
    validate(deliverable: string): Promise<{ valid: boolean; warnings: unknown[]; errors?: unknown[] }>;
  };
  getKeypair(wallet: string): unknown;
  invalidateJobs(): void;
  serialize(obj: unknown): unknown;
  usdcToken: string;
  sellerPublicKey: string;
  csrfProtection: (req: Request, res: Response, next: NextFunction) => void;
  auditAdminAction: (req: Request, res: Response, next: NextFunction) => void;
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

const jobsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.string().optional(),
});

const numericIdParamSchema = z.object({
  id: z.coerce.bigint(),
});

const createJobSchema = z.object({
  wallet: z.string(),
  provider: z.string().optional(),
  evaluator: z.string().optional(),
  budget: z.coerce.number().optional(),
  description: z.string().optional(),
});

const submitJobSchema = z.object({
  wallet: z.string(),
  deliverable: z.string().optional(),
});

const walletOnlySchema = z.object({ wallet: z.string() });

const disputeSchema = z.object({ wallet: z.string(), reason: z.string().optional() });

export function createJobsRouter(deps: JobsDeps): Router {
  const router = Router();

  /**
   * GET /
   * Paginated job listing with optional status filter.
   */
  router.get("/", async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = jobsQuerySchema.parse(req.query);
      const pageResult = await deps.tracedDb("getJobsPage", () =>
        deps.getJobsPage(parsed.page, parsed.limit),
      );
      let jobs = pageResult.items;
      if (parsed.status === "Active") {
        jobs = jobs.filter((j) => j.status === "Funded" || j.status === "Submitted");
      } else if (parsed.status) {
        jobs = jobs.filter((j) => j.status === parsed.status);
      }
      res.json({
        page: pageResult.page,
        limit: pageResult.pageSize,
        total: pageResult.total,
        hasNext: pageResult.hasNext,
        items: deps.serialize(
          await Promise.all(
            jobs.map(async (job) => ({
              ...job,
              evaluatorProgress: await deps.commerce
                .getEvaluatorProgress(job.id as bigint)
                .catch(() => null),
            })),
          ),
        ),
      });
    } catch (err) {
      if (respondWithValidationError(err, res)) return;
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * POST /create
   * Create a new escrow job on-chain.
   */
  router.post(
    "/create",
    deps.csrfProtection,
    deps.auditAdminAction,
    deps.optionalAuthMiddleware,
    deps.requireDashboardWallet,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const parsed = createJobSchema.parse(req.body);
        const kp = deps.getKeypair(parsed.wallet);
        const providerAddr = parsed.provider || deps.sellerPublicKey;
        const evaluatorAddr = parsed.evaluator || (kp as any).publicKey();
        const budgetBn = BigInt(parsed.budget ?? 10_000_000);

        const agentId = await deps.identity.agentOf(providerAddr);
        if (agentId === null) {
          res.status(400).json({ error: `Provider ${providerAddr} is not a registered agent` });
          return;
        }

        const jobId = await deps.commerce.createJob(
          kp,
          providerAddr,
          evaluatorAddr,
          deps.usdcToken,
          budgetBn,
          parsed.description || "Dashboard test job",
        );
        deps.invalidateJobs();
        res.json({ jobId: String(jobId) });
      } catch (err) {
        handleRouteError(err, res);
      }
    },
  );

  /**
   * POST /:id/submit
   * Submit a deliverable for a job.
   */
  router.post(
    "/:id/submit",
    deps.auditAdminAction,
    deps.optionalAuthMiddleware,
    deps.requireDashboardWallet,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const params = numericIdParamSchema.parse(req.params);
        const parsed = submitJobSchema.parse(req.body);
        const deliverable = parsed.deliverable || "ipfs://dashboard-delivery";
        const inspection = await deps.deliverableValidator.validate(deliverable);
        if (!inspection.valid) {
          res.status(400).json({
            error: "Deliverable rejected by content inspection",
            details: inspection.errors,
          });
          return;
        }
        const kp = deps.getKeypair(parsed.wallet);
        await deps.commerce.submit(kp, params.id, deliverable);
        deps.invalidateJobs();
        res.json({ success: true, warnings: inspection.warnings });
      } catch (err) {
        handleRouteError(err, res);
      }
    },
  );

  /**
   * POST /:id/approve
   * Approve a submitted deliverable (evaluator action).
   */
  router.post(
    "/:id/approve",
    deps.auditAdminAction,
    deps.optionalAuthMiddleware,
    deps.requireDashboardWallet,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const params = numericIdParamSchema.parse(req.params);
        const parsed = walletOnlySchema.parse(req.body);
        const kp = deps.getKeypair(parsed.wallet);
        const approvals = await deps.commerce.approveJob(kp, params.id);
        deps.invalidateJobs();
        res.json({ approvals: deps.serialize(approvals) });
      } catch (err) {
        handleRouteError(err, res);
      }
    },
  );

  /**
   * POST /:id/release
   * Release escrowed payment to the provider.
   */
  router.post(
    "/:id/release",
    deps.auditAdminAction,
    deps.optionalAuthMiddleware,
    deps.requireDashboardWallet,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const params = numericIdParamSchema.parse(req.params);
        const parsed = walletOnlySchema.parse(req.body);
        const kp = deps.getKeypair(parsed.wallet);
        await deps.commerce.releasePayment(kp, params.id);
        deps.invalidateJobs();
        res.json({ success: true });
      } catch (err) {
        handleRouteError(err, res);
      }
    },
  );

  /**
   * POST /:id/cancel
   * Cancel a job and return escrow to the buyer.
   */
  router.post(
    "/:id/cancel",
    deps.auditAdminAction,
    deps.optionalAuthMiddleware,
    deps.requireDashboardWallet,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const params = numericIdParamSchema.parse(req.params);
        const parsed = walletOnlySchema.parse(req.body);
        const kp = deps.getKeypair(parsed.wallet);
        await deps.commerce.cancelJob(kp, params.id);
        deps.invalidateJobs();
        res.json({ success: true });
      } catch (err) {
        handleRouteError(err, res);
      }
    },
  );

  return router;
}
