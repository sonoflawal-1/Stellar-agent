/**
 * routes/admin.ts
 *
 * Admin / audit log endpoints extracted from server.ts (#878).
 * Mounts under /api/admin via the composition root.
 */

import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";

export interface AdminDeps {
  auditStore: {
    recent(n: number): unknown[];
    page(page: number, pageSize: number): { items: unknown[]; total: number };
    all(): Array<Record<string, unknown>>;
  };
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  maxAuditEntries?: number;
}

function handleRouteError(err: unknown, res: Response): void {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: "Validation error", details: err.errors });
    return;
  }
  res.status(500).json({ error: (err as Error).message });
}

const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
});

export function createAdminRouter(deps: AdminDeps): Router {
  const router = Router();
  const maxAuditEntries = deps.maxAuditEntries ?? 1000;

  /**
   * GET /audit
   * Paginated persisted audit entries, newest first.
   */
  router.get("/audit", deps.requireAuth, (req: Request, res: Response): void => {
    try {
      const { page, pageSize } = auditQuerySchema.parse(req.query);
      const { items, total } = deps.auditStore.page(page, pageSize);
      res.json({ items, page, pageSize, total });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  /**
   * GET /audit/export
   * JSONL export of all audit entries for compatibility with legacy tooling.
   */
  router.get("/audit/export", deps.requireAuth, (_req: Request, res: Response): void => {
    try {
      const entries = deps.auditStore.all();
      const body =
        entries.map((entry) => JSON.stringify(entry)).join("\n") +
        (entries.length ? "\n" : "");
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="audit-export-${Date.now()}.jsonl"`,
      );
      res.send(body);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  /**
   * GET /audit/recent
   * Most recent N audit entries (legacy compatibility — mirrors GET /api/audit-trail).
   */
  router.get("/audit/recent", deps.requireAuth, (_req: Request, res: Response): void => {
    try {
      res.json(deps.auditStore.recent(maxAuditEntries));
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  return router;
}
