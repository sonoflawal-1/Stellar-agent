import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { recordWebhookDelivery } from './metrics.js';

/**
 * Outbound webhook notification dispatcher for new escrow jobs.
 *
 * Seller agents can register a `webhook_url` and `webhook_secret` in their
 * agent metadata. Whenever the indexer processes a `JobCreated` event and the
 * job is assigned to a provider agent, we POST a signed notification to the
 * provider's webhook URL.
 *
 * The request body is signed with HMAC-SHA256 using the agent's secret and the
 * signature is sent in the `X-Bear-Signature` header so providers can verify
 * authenticity and prevent spoofing.
 */

export const SIGNATURE_HEADER = 'X-Bear-Signature';

/** Maximum number of delivery attempts (initial attempt + retries). */
export const MAX_ATTEMPTS = 3;

/** Base delay in milliseconds for exponential backoff. */
export const BASE_BACKOFF_MS = 250;

/** Per-request timeout in milliseconds. */
export const REQUEST_TIMEOUT_MS = 5000;

export interface AgentWebhookConfig {
  webhook_url?: string | null;
  webhook_secret?: string | null;
}

export interface JobCreatedPayload {
  event: 'JobCreated';
  jobId: string;
  budget: string | number;
  client: string;
  description: string;
}

export interface DispatchResult {
  ok: boolean;
  attempts: number;
  status?: number;
  error?: string;
}

/** Number of consecutive failed deliveries before a failure alert fires. */
export const FAILURE_ALERT_THRESHOLD = MAX_ATTEMPTS;

/** Default grace window (ms) during which the previous secret is still accepted. */
export const SECRET_GRACE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface WebhookSubscription {
  id: string;
  agentId: string;
  url: string;
  secret: string;
  /** Previous secret kept valid for verification during rotation grace window. */
  previousSecret?: string | null;
  /** Epoch ms after which `previousSecret` is no longer accepted. */
  previousSecretExpiresAt?: number | null;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface DeliveryLogEntry {
  subscriptionId: string;
  jobId?: string;
  ok: boolean;
  attempts: number;
  status?: number;
  error?: string;
  timestamp: number;
}

export interface FailureAlert {
  subscriptionId: string;
  agentId: string;
  url: string;
  attempts: number;
  status?: number;
  error?: string;
  timestamp: number;
}

export type FailureAlertHandler = (alert: FailureAlert) => void | Promise<void>;

export interface SubscriptionStore {
  create(input: {
    agentId: string;
    url: string;
    secret?: string;
  }): WebhookSubscription;
  list(agentId?: string): WebhookSubscription[];
  get(id: string): WebhookSubscription | null;
  update(
    id: string,
    patch: Partial<Pick<WebhookSubscription, 'url' | 'active'>>
  ): WebhookSubscription | null;
  delete(id: string): boolean;
  rotateSecret(id: string, graceWindowMs?: number): WebhookSubscription | null;
  recordDelivery(entry: DeliveryLogEntry): void;
  listDeliveries(subscriptionId: string): DeliveryLogEntry[];
}

/** Generate a cryptographically random hex secret suitable for HMAC signing. */
export function generateSecret(bytes = 32): string {
  return randomBytes(bytes).toString('hex');
}

/**
 * In-memory subscription store with CRUD, secret rotation and delivery logs.
 *
 * The store is intentionally dependency-free so it can back the indexer's
 * HTTP endpoints and be swapped for a persistent implementation later.
 */
export function createSubscriptionStore(options: {
  onFailureAlert?: FailureAlertHandler;
  failureThreshold?: number;
  now?: () => number;
  idFactory?: () => string;
} = {}): SubscriptionStore {
  const now = options.now ?? (() => Date.now());
  const failureThreshold = options.failureThreshold ?? FAILURE_ALERT_THRESHOLD;
  const idFactory = options.idFactory ?? (() => randomBytes(16).toString('hex'));
  const subscriptions = new Map<string, WebhookSubscription>();
  const deliveries = new Map<string, DeliveryLogEntry[]>();

  return {
    create(input) {
      const ts = now();
      const sub: WebhookSubscription = {
        id: idFactory(),
        agentId: input.agentId,
        url: input.url.trim(),
        secret: input.secret && input.secret !== '' ? input.secret : generateSecret(),
        previousSecret: null,
        previousSecretExpiresAt: null,
        active: true,
        createdAt: ts,
        updatedAt: ts,
      };
      subscriptions.set(sub.id, sub);
      deliveries.set(sub.id, []);
      return { ...sub };
    },

    list(agentId) {
      const all = Array.from(subscriptions.values());
      const filtered = agentId ? all.filter((s) => s.agentId === agentId) : all;
      return filtered.map((s) => ({ ...s }));
    },

    get(id) {
      const sub = subscriptions.get(id);
      return sub ? { ...sub } : null;
    },

    update(id, patch) {
      const sub = subscriptions.get(id);
      if (!sub) return null;
      if (patch.url !== undefined) sub.url = patch.url.trim();
      if (patch.active !== undefined) sub.active = patch.active;
      sub.updatedAt = now();
      return { ...sub };
    },

    delete(id) {
      deliveries.delete(id);
      return subscriptions.delete(id);
    },

    rotateSecret(id, graceWindowMs = SECRET_GRACE_WINDOW_MS) {
      const sub = subscriptions.get(id);
      if (!sub) return null;
      const ts = now();
      sub.previousSecret = sub.secret;
      sub.previousSecretExpiresAt = ts + graceWindowMs;
      sub.secret = generateSecret();
      sub.updatedAt = ts;
      return { ...sub };
    },

    recordDelivery(entry) {
      const log = deliveries.get(entry.subscriptionId);
      if (!log) return;
      log.push({ ...entry });
      if (!entry.ok && entry.attempts >= failureThreshold && options.onFailureAlert) {
        const sub = subscriptions.get(entry.subscriptionId);
        if (sub) {
          const alert: FailureAlert = {
            subscriptionId: sub.id,
            agentId: sub.agentId,
            url: sub.url,
            attempts: entry.attempts,
            status: entry.status,
            error: entry.error,
            timestamp: entry.timestamp,
          };
          try {
            void options.onFailureAlert(alert);
          } catch {
            // Never let an alert handler break delivery recording.
          }
        }
      }
    },

    listDeliveries(subscriptionId) {
      const log = deliveries.get(subscriptionId);
      return log ? log.map((e) => ({ ...e })) : [];
    },
  };
}

/**
 * Verify a signature against a subscription, accepting either the current
 * secret or the previous secret while its grace window is still open.
 */
export function verifySubscriptionSignature(
  subscription: Pick<
    WebhookSubscription,
    'secret' | 'previousSecret' | 'previousSecretExpiresAt'
  >,
  rawBody: string,
  signature: string,
  nowMs: number = Date.now()
): boolean {
  if (verifySignature(rawBody, subscription.secret, signature)) return true;
  if (
    subscription.previousSecret &&
    subscription.previousSecretExpiresAt != null &&
    nowMs <= subscription.previousSecretExpiresAt
  ) {
    return verifySignature(rawBody, subscription.previousSecret, signature);
  }
  return false;
}

/**
 * Minimal fetch-like signature so the dispatcher can be unit tested without
 * pulling in a real HTTP stack.
 */
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  }
) => Promise<{ ok: boolean; status: number }>;

/**
 * Compute the HMAC-SHA256 signature of a raw request body.
 *
 * Returns a lowercase hex-encoded digest. This is the exact value that is sent
 * in the `X-Bear-Signature` header.
 */
export function generateSignature(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

/**
 * Constant-time verification helper for providers (and for our own tests).
 * Returns false for malformed signatures rather than throwing.
 */
export function verifySignature(
  rawBody: string,
  secret: string,
  signature: string
): boolean {
  if (!signature) return false;
  const expected = generateSignature(rawBody, secret);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signature, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  try {
    return timingSafeEqual(expectedBuf, providedBuf);
  } catch {
    return false;
  }
}

/**
 * Extract webhook configuration from arbitrary agent metadata.
 * Returns null when the agent has not registered a usable webhook.
 */
export function getWebhookConfig(
  metadata: AgentWebhookConfig | null | undefined
): { url: string; secret: string } | null {
  if (!metadata) return null;
  const url = metadata.webhook_url;
  const secret = metadata.webhook_secret;
  if (typeof url !== 'string' || url.trim() === '') return null;
  if (typeof secret !== 'string' || secret === '') return null;
  return { url: url.trim(), secret };
}

/**
 * Build the JSON payload for a JobCreated notification.
 */
export function buildJobCreatedPayload(input: {
  jobId: string;
  budget: string | number;
  client: string;
  description: string;
}): JobCreatedPayload {
  return {
    event: 'JobCreated',
    jobId: input.jobId,
    budget: input.budget,
    client: input.client,
    description: input.description,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Compute the backoff delay for a given (0-based) retry index.
 * Attempt 0 -> BASE_BACKOFF_MS, attempt 1 -> 2x, attempt 2 -> 4x, ...
 */
export function backoffDelay(attempt: number): number {
  return BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempt));
}

/**
 * Determine whether a failed response should be retried.
 * We retry on network errors (no status) and on 5xx responses.
 */
export function shouldRetry(status: number | undefined): boolean {
  if (status === undefined) return true; // network / timeout error
  return status >= 500 && status <= 599;
}

export interface DispatchOptions {
  fetchImpl?: FetchLike;
  /** Override the sleep function (useful in tests to avoid real delays). */
  sleepImpl?: (ms: number) => Promise<void>;
  /** Override max attempts (defaults to MAX_ATTEMPTS). */
  maxAttempts?: number;
  /** Override request timeout (defaults to REQUEST_TIMEOUT_MS). */
  timeoutMs?: number;
}

/**
 * Deliver a signed webhook POST to the provider URL.
 *
 * Retries up to `maxAttempts` times with exponential backoff on 5xx responses
 * and network/timeout failures. This function NEVER throws; it always resolves
 * with a DispatchResult so the indexer poller cannot be crashed by a failing
 * webhook.
 */
export async function dispatchWebhook(
  config: { url: string; secret: string },
  payload: JobCreatedPayload,
  options: DispatchOptions = {}
): Promise<DispatchResult> {
  const result = await deliverWithRetries(config, payload, options);
  recordWebhookDelivery(result.ok);
  return result;
}

async function deliverWithRetries(
  config: { url: string; secret: string },
  payload: JobCreatedPayload,
  options: DispatchOptions
): Promise<DispatchResult> {
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const sleepImpl = options.sleepImpl ?? sleep;
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

  if (typeof fetchImpl !== 'function') {
    return { ok: false, attempts: 0, error: 'fetch is not available' };
  }

  const rawBody = JSON.stringify(payload);
  const signature = generateSignature(rawBody, config.secret);

  let lastStatus: number | undefined;
  let lastError: string | undefined;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (typeof AbortController !== 'undefined') {
        controller = new AbortController();
        timer = setTimeout(() => controller?.abort(), timeoutMs);
      }

      const response = await fetchImpl(config.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [SIGNATURE_HEADER]: signature,
        },
        body: rawBody,
        signal: controller?.signal,
      });

      lastStatus = response.status;
      lastError = undefined;

      if (response.ok) {
        return { ok: true, attempts: attempt + 1, status: response.status };
      }

      if (!shouldRetry(response.status)) {
        // Non-retryable (e.g. 4xx): stop immediately.
        return {
          ok: false,
          attempts: attempt + 1,
          status: response.status,
          error: `HTTP ${response.status}`,
        };
      }
    } catch (err) {
      lastStatus = undefined;
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }

    // Schedule backoff before the next attempt (skip after the final attempt).
    if (attempt < maxAttempts - 1) {
      try {
        await sleepImpl(backoffDelay(attempt));
      } catch {
        // Ignore sleep errors; never throw into the poller.
      }
    }
  }

  return {
    ok: false,
    attempts: maxAttempts,
    status: lastStatus,
    error: lastError ?? (lastStatus !== undefined ? `HTTP ${lastStatus}` : 'delivery failed'),
  };
}

/**
 * High-level helper: look up the provider's webhook config from agent metadata
 * and dispatch a JobCreated notification. Returns null when the agent has no
 * webhook configured (nothing to do). Never throws.
 */
export async function notifyJobCreated(
  metadata: AgentWebhookConfig | null | undefined,
  input: {
    jobId: string;
    budget: string | number;
    client: string;
    description: string;
  },
  options: DispatchOptions = {}
): Promise<DispatchResult | null> {
  const config = getWebhookConfig(metadata);
  if (!config) return null;

  try {
    const payload = buildJobCreatedPayload(input);
    return await dispatchWebhook(config, payload, options);
  } catch (err) {
    // Defensive: dispatchWebhook should never throw, but guarantee it here.
    return {
      ok: false,
      attempts: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
