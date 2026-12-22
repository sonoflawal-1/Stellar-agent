/**
 * services/audit.ts
 *
 * Audit-log service facade extracted from server.ts (#878).
 *
 * Wraps AuditStore with the runtime configuration and provides a small
 * helper used by route handlers to log admin actions. The composition root
 * (server.ts) instantiates this once and passes the instance to route
 * factories that need it.
 */

import { type Request, type Response, type NextFunction } from "express";
import {
  createAuditStore,
  type AuditStore,
  type AuditEntry,
} from "../lib/auditStore.js";
import {
  auditDbPath,
  auditRetentionDays,
  auditLegacyJsonlDir,
  resolveAuditSalt,
} from "../lib/config.js";
import crypto from "node:crypto";

export { type AuditStore };

// ---------------------------------------------------------------------------
// Singleton initialisation
// ---------------------------------------------------------------------------

let _store: AuditStore | null = null;

export function getAuditStore(): AuditStore {
  if (_store) return _store;
  _store = createAuditStore({
    dbPath: auditDbPath,
    jsonlDir: auditLegacyJsonlDir,
    retentionDays: auditRetentionDays,
  });
  return _store;
}

// ---------------------------------------------------------------------------
// IP hashing (for audit log privacy)
// ---------------------------------------------------------------------------

export function hashIp(ip: string): string {
  const { salt } = resolveAuditSalt();
  return crypto
    .createHmac("sha256", salt)
    .update(ip)
    .digest("hex")
    .slice(0, 16);
}

// ---------------------------------------------------------------------------
// Express middleware: log mutating admin actions
// ---------------------------------------------------------------------------

/**
 * Middleware that appends a structured entry to the audit log after the
 * response is finished. Mount it on routes that change on-chain or server
 * state (create job, register agent, etc.).
 *
 * Usage:
 *   router.post("/jobs/create", auditMiddleware("jobs.create"), handler);
 */
export function auditMiddleware(action: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const actor =
      (req as any).walletAddress ||
      hashIp(req.ip || req.socket.remoteAddress || "unknown");

    res.on("finish", () => {
      try {
        const store = getAuditStore();
        const entry: Omit<AuditEntry, "id"> = {
          timestamp: new Date().toISOString(),
          actor,
          action,
          payload: JSON.stringify({
            method: req.method,
            path: req.path,
            status: res.statusCode,
            requestId: (req as any).requestId,
          }),
        };
        store.append(entry as AuditEntry);
      } catch {
        // Never let audit failures surface to the client.
      }
    });

    next();
  };
}
