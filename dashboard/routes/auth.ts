/**
 * routes/auth.ts
 *
 * SEP-0010 authentication endpoints extracted from server.ts (#878).
 * Mounts under /api/auth via the composition root (server.ts).
 */

import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { TransactionBuilder, Utils } from "@stellar/stellar-sdk";
import {
  createSession,
  refreshSession,
  verifySession,
  invalidateSession,
} from "../lib/auth.js";

export interface AuthRouterDeps {
  /** Server-signing keypair for SEP-0010 challenges. */
  serverKeypair: { publicKey(): string };
  /** Issued-challenge store (issue / has / consume). */
  issuedChallenges: {
    issue(hash: string): void;
    has(hash: string): boolean;
    consume(hash: string): boolean;
  };
  /** Active network passphrase. */
  networkPassphrase: string;
  /** SEP-0010 home domain (e.g. "localhost"). */
  homeDomain: string;
  /** SEP-0010 web-auth domain (may equal homeDomain). */
  webAuthDomain: string;
  /** Challenge timeout in seconds (default: 300). */
  challengeTimeoutSeconds?: number;
  /** Rate-limit check for challenge endpoint. */
  challengeRateLimiter: {
    check(key: string): { allowed: boolean; limit: number; remaining: number; retryAfterSeconds?: number };
  };
  /** RPC call used to verify a Stellar account exists before issuing challenges. */
  verifyAccount: (publicKey: string) => Promise<void>;
  /** Zod schema for Stellar addresses. */
  stellarAddressSchema: z.ZodString;
}

function respondWithValidationError(err: unknown, res: Response): boolean {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: "Validation error", details: err.errors });
    return true;
  }
  return false;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const challengeTimeoutSeconds = deps.challengeTimeoutSeconds ?? 300;

  /**
   * GET /challenge
   * Issue a SEP-0010 challenge transaction for the given public key.
   */
  router.get("/challenge", async (req: Request, res: Response): Promise<void> => {
    const rate = deps.challengeRateLimiter.check(req.ip || "unknown");
    res.setHeader("X-RateLimit-Limit", String(rate.limit));
    res.setHeader("X-RateLimit-Remaining", String(rate.remaining));
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds ?? 60));
      res.status(429).json({ error: "challenge rate limit exceeded" });
      return;
    }

    try {
      const schema = z.object({ publicKey: deps.stellarAddressSchema });
      const parsed = schema.parse(req.query);

      try {
        await deps.verifyAccount(parsed.publicKey);
      } catch {
        res.status(400).json({ error: "Unable to verify Stellar account" });
        return;
      }

      const challengeTx = Utils.buildChallengeTx(
        deps.serverKeypair as any,
        parsed.publicKey,
        deps.homeDomain,
        challengeTimeoutSeconds,
        deps.networkPassphrase,
        deps.webAuthDomain,
      );
      deps.issuedChallenges.issue(
        (challengeTx as any).hash().toString("hex"),
      );
      res.json({
        transaction: (challengeTx as any).toXDR(),
        network_passphrase: deps.networkPassphrase,
      });
    } catch (err) {
      if (respondWithValidationError(err, res)) return;
      res.status(400).json({ error: (err as Error).message });
    }
  });

  /**
   * POST /token
   * Verify a client-signed SEP-0010 challenge and issue a JWT session token.
   * Body: { transaction: string }
   */
  router.post("/token", (req: Request, res: Response): void => {
    try {
      const schema = z.object({ transaction: z.string().min(1) });
      const parsed = schema.parse(req.body);

      let challengeHash: string;
      try {
        challengeHash = TransactionBuilder.fromXDR(
          parsed.transaction,
          deps.networkPassphrase,
        )
          .hash()
          .toString("hex");
      } catch {
        res.status(401).json({ error: "Invalid or expired challenge transaction" });
        return;
      }

      if (!deps.issuedChallenges.has(challengeHash)) {
        res.status(401).json({ error: "Invalid or expired challenge transaction" });
        return;
      }

      let clientPublicKey: string;
      try {
        clientPublicKey = Utils.verifyChallengeTx(
          parsed.transaction,
          deps.serverKeypair.publicKey(),
          deps.networkPassphrase,
          deps.homeDomain,
          deps.webAuthDomain,
        );
      } catch (err) {
        res.status(401).json({ error: `Invalid challenge transaction: ${(err as Error).message}` });
        return;
      }

      if (!deps.issuedChallenges.consume(challengeHash)) {
        res.status(401).json({ error: "Invalid or expired challenge transaction" });
        return;
      }

      const token = createSession(clientPublicKey);
      res.json({ token, publicKey: clientPublicKey });
    } catch (err) {
      if (respondWithValidationError(err, res)) return;
      res.status(400).json({ error: (err as Error).message });
    }
  });

  /**
   * POST /logout
   * Invalidate the bearer token supplied in the Authorization header.
   */
  router.post("/logout", (req: Request, res: Response): void => {
    try {
      const token = req.headers.authorization?.replace("Bearer ", "");
      if (token) invalidateSession(token);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  /**
   * POST /refresh
   * Rotate a session token (refresh-token rotation with reuse detection).
   */
  router.post("/refresh", (req: Request, res: Response): void => {
    try {
      const token = req.headers.authorization?.replace("Bearer ", "");
      if (!token) {
        res.status(401).json({ error: "Missing authentication token" });
        return;
      }
      const refreshed = refreshSession(token);
      if (!refreshed) {
        res.status(401).json({ error: "Invalid or expired token" });
        return;
      }
      res.json({ token: refreshed });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  return router;
}
