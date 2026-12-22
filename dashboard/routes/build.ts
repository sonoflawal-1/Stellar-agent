/**
 * routes/build.ts
 *
 * Unsigned-transaction builder endpoints extracted from server.ts (#878).
 * Mounts under /api/build via the composition root.
 *
 * These routes build raw Soroban XDR transactions that the client signs with
 * Freighter or another wallet and then POSTs to /api/submit for broadcast.
 */

import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";

export interface BuildDeps {
  buildTxXdr(publicKey: string, op: unknown): Promise<string>;
  commerceContract: { call(method: string, ...args: unknown[]): unknown };
  Address: new (address: string) => { toScVal(): unknown };
  nativeToScVal: (value: unknown, opts: { type: string }) => unknown;
  deliverableValidator: {
    validate(deliverable: string): Promise<{ valid: boolean; warnings: unknown[]; errors?: unknown[] }>;
  };
  pendingTxHashes: Set<string>;
  rateLimitMutating: (req: Request, res: Response, next: NextFunction) => void;
  csrfProtection: (req: Request, res: Response, next: NextFunction) => void;
  optionalAuthMiddleware: (req: Request, res: Response, next: NextFunction) => void;
  requireDashboardWallet: (req: Request, res: Response, next: NextFunction) => void;
}

function respondWithValidationError(err: unknown, res: Response): boolean {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: "Validation error", details: err.errors });
    return true;
  }
  return false;
}

const buildUnsignedActionSchema = z.object({
  publicKey: z.string().min(1),
  jobId: z.coerce.number().int().min(1),
});

export function createBuildRouter(deps: BuildDeps): Router {
  const router = Router();

  const authMiddleware = [
    deps.rateLimitMutating,
    deps.optionalAuthMiddleware,
    deps.requireDashboardWallet,
  ] as Array<(req: Request, res: Response, next: NextFunction) => void>;

  /**
   * POST /submit
   * Build an unsigned "submit deliverable" transaction.
   * #961 CSRF-protected; #963 uses a larger body size limit mounted at composition root.
   */
  router.post(
    "/submit",
    deps.csrfProtection,
    ...authMiddleware,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const parsed = buildUnsignedActionSchema.parse(req.body);
        const deliverable = req.body.deliverable || "ipfs://dashboard-delivery";
        const inspection = await deps.deliverableValidator.validate(deliverable);
        if (!inspection.valid) {
          res.status(400).json({
            error: "Deliverable rejected by content inspection",
            details: inspection.errors,
          });
          return;
        }
        const op = deps.commerceContract.call(
          "submit",
          new deps.Address(parsed.publicKey).toScVal(),
          deps.nativeToScVal(BigInt(parsed.jobId), { type: "u64" }),
          deps.nativeToScVal(deliverable, { type: "string" }),
        );
        const txXdr = await deps.buildTxXdr(parsed.publicKey, op);
        res.json({ xdr: txXdr, warnings: inspection.warnings });
      } catch (err) {
        if (respondWithValidationError(err, res)) return;
        res.status(500).json({ error: (err as Error).message });
      }
    },
  );

  /**
   * POST /complete
   * Build an unsigned "complete job" transaction.
   */
  router.post(
    "/complete",
    ...authMiddleware,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const parsed = buildUnsignedActionSchema.parse(req.body);
        const op = deps.commerceContract.call(
          "complete",
          new deps.Address(parsed.publicKey).toScVal(),
          deps.nativeToScVal(BigInt(parsed.jobId), { type: "u64" }),
        );
        const txXdr = await deps.buildTxXdr(parsed.publicKey, op);
        res.json({ xdr: txXdr });
      } catch (err) {
        if (respondWithValidationError(err, res)) return;
        res.status(500).json({ error: (err as Error).message });
      }
    },
  );

  /**
   * POST /approve
   * Build an unsigned "approve job" transaction.
   */
  router.post(
    "/approve",
    ...authMiddleware,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const parsed = buildUnsignedActionSchema.parse(req.body);
        const op = deps.commerceContract.call(
          "approve_job",
          new deps.Address(parsed.publicKey).toScVal(),
          deps.nativeToScVal(BigInt(parsed.jobId), { type: "u64" }),
        );
        const txXdr = await deps.buildTxXdr(parsed.publicKey, op);
        res.json({ xdr: txXdr });
      } catch (err) {
        if (respondWithValidationError(err, res)) return;
        res.status(500).json({ error: (err as Error).message });
      }
    },
  );

  /**
   * POST /cancel
   * Build an unsigned "cancel job" transaction.
   */
  router.post(
    "/cancel",
    ...authMiddleware,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const parsed = buildUnsignedActionSchema.parse(req.body);
        const op = deps.commerceContract.call(
          "cancel",
          new deps.Address(parsed.publicKey).toScVal(),
          deps.nativeToScVal(BigInt(parsed.jobId), { type: "u64" }),
        );
        const txXdr = await deps.buildTxXdr(parsed.publicKey, op);
        res.json({ xdr: txXdr });
      } catch (err) {
        if (respondWithValidationError(err, res)) return;
        res.status(500).json({ error: (err as Error).message });
      }
    },
  );

  return router;
}
