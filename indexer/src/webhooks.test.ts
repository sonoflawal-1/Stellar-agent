import { describe, it, expect, vi } from 'vitest';
import {
  generateSignature,
  verifySignature,
  getWebhookConfig,
  buildJobCreatedPayload,
  backoffDelay,
  shouldRetry,
  dispatchWebhook,
  notifyJobCreated,
  createSubscriptionStore,
  generateSecret,
  verifySubscriptionSignature,
  SIGNATURE_HEADER,
  MAX_ATTEMPTS,
  BASE_BACKOFF_MS,
  type FetchLike,
  type JobCreatedPayload,
} from './webhooks.js';

const payload: JobCreatedPayload = {
  event: 'JobCreated',
  jobId: 'job-123',
  budget: '1000',
  client: 'GCLIENT',
  description: 'Build a thing',
};

describe('generateSignature', () => {
  it('produces a deterministic HMAC-SHA256 hex digest', () => {
    const body = JSON.stringify(payload);
    const sig = generateSignature(body, 'secret');
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(generateSignature(body, 'secret')).toBe(sig);
  });

  it('changes when the body or secret changes', () => {
    const body = JSON.stringify(payload);
    const a = generateSignature(body, 'secret-a');
    const b = generateSignature(body, 'secret-b');
    const c = generateSignature(body + ' ', 'secret-a');
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it('matches a known HMAC-SHA256 vector', () => {
    // echo -n "hello" | openssl dgst -sha256 -hmac "key"
    expect(generateSignature('hello', 'key')).toBe(
      '9307b3b915efb5171ff14d8cb55fbcc798c6c0ef1456d66ded1a6aa723a58b7b'
    );
  });
});

describe('verifySignature', () => {
  it('accepts a valid signature and rejects invalid ones', () => {
    const body = JSON.stringify(payload);
    const sig = generateSignature(body, 'secret');
    expect(verifySignature(body, 'secret', sig)).toBe(true);
    expect(verifySignature(body, 'wrong', sig)).toBe(false);
    expect(verifySignature(body, 'secret', 'deadbeef')).toBe(false);
    expect(verifySignature(body, 'secret', '')).toBe(false);
  });
});

describe('getWebhookConfig', () => {
  it('returns null when metadata is missing or incomplete', () => {
    expect(getWebhookConfig(null)).toBeNull();
    expect(getWebhookConfig({})).toBeNull();
    expect(getWebhookConfig({ webhook_url: 'https://x' })).toBeNull();
    expect(getWebhookConfig({ webhook_secret: 's' })).toBeNull();
    expect(getWebhookConfig({ webhook_url: '   ', webhook_secret: 's' })).toBeNull();
  });

  it('returns trimmed url and secret when present', () => {
    expect(
      getWebhookConfig({ webhook_url: ' https://x ', webhook_secret: 's' })
    ).toEqual({ url: 'https://x', secret: 's' });
  });
});

describe('buildJobCreatedPayload', () => {
  it('builds the expected payload shape', () => {
    expect(
      buildJobCreatedPayload({
        jobId: 'j',
        budget: 5,
        client: 'c',
        description: 'd',
      })
    ).toEqual({ event: 'JobCreated', jobId: 'j', budget: 5, client: 'c', description: 'd' });
  });
});

describe('backoffDelay / shouldRetry', () => {
  it('grows exponentially', () => {
    expect(backoffDelay(0)).toBe(BASE_BACKOFF_MS);
    expect(backoffDelay(1)).toBe(BASE_BACKOFF_MS * 2);
    expect(backoffDelay(2)).toBe(BASE_BACKOFF_MS * 4);
  });

  it('retries on 5xx and network errors only', () => {
    expect(shouldRetry(undefined)).toBe(true);
    expect(shouldRetry(500)).toBe(true);
    expect(shouldRetry(503)).toBe(true);
    expect(shouldRetry(400)).toBe(false);
    expect(shouldRetry(404)).toBe(false);
    expect(shouldRetry(200)).toBe(false);
  });
});

describe('dispatchWebhook', () => {
  const config = { url: 'https://agent.example/hook', secret: 'topsecret' };
  const noSleep = () => Promise.resolve();

  it('sends a signed POST and succeeds on first try', async () => {
    const fetchImpl = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>(async () => ({ ok: true, status: 200 }));
    const result = await dispatchWebhook(config, payload, {
      fetchImpl,
      sleepImpl: noSleep,
    });

    expect(result).toEqual({ ok: true, attempts: 1, status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(config.url);
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    const body = init.body;
    expect(JSON.parse(body)).toEqual(payload);
    expect(init.headers[SIGNATURE_HEADER]).toBe(generateSignature(body, config.secret));
  });

  it('retries on 5xx with exponential backoff and eventually succeeds', async () => {
    const fetchImpl = vi
      .fn<Parameters<FetchLike>, ReturnType<FetchLike>>()
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    const sleepImpl = vi.fn(async () => {});

    const result = await dispatchWebhook(config, payload, { fetchImpl, sleepImpl });

    expect(result).toEqual({ ok: true, attempts: 3, status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleepImpl).toHaveBeenCalledTimes(2);
    expect(sleepImpl).toHaveBeenNthCalledWith(1, backoffDelay(0));
    expect(sleepImpl).toHaveBeenNthCalledWith(2, backoffDelay(1));
  });

  it('gives up after MAX_ATTEMPTS on persistent 5xx without throwing', async () => {
    const fetchImpl = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>(async () => ({ ok: false, status: 500 }));
    const sleepImpl = vi.fn(async () => {});

    const result = await dispatchWebhook(config, payload, { fetchImpl, sleepImpl });

    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(MAX_ATTEMPTS);
    expect(result.status).toBe(500);
    expect(fetchImpl).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(sleepImpl).toHaveBeenCalledTimes(MAX_ATTEMPTS - 1);
  });

  it('does not retry on 4xx', async () => {
    const fetchImpl = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>(async () => ({ ok: false, status: 400 }));
    const sleepImpl = vi.fn(async () => {});

    const result = await dispatchWebhook(config, payload, { fetchImpl, sleepImpl });

    expect(result).toEqual({ ok: false, attempts: 1, status: 400, error: 'HTTP 400' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleepImpl).not.toHaveBeenCalled();
  });

  it('retries on network errors and never throws', async () => {
    const fetchImpl = vi
      .fn<Parameters<FetchLike>, ReturnType<FetchLike>>()
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockRejectedValueOnce(new Error('ETIMEDOUT'))
      .mockResolvedValueOnce({ ok: true, status: 200 });
    const sleepImpl = vi.fn(async () => {});

    const result = await dispatchWebhook(config, payload, { fetchImpl, sleepImpl });

    expect(result).toEqual({ ok: true, attempts: 3, status: 200 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('returns a failure result (not a throw) when all attempts error', async () => {
    const fetchImpl = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>(async () => {
      throw new Error('boom');
    });
    const sleepImpl = vi.fn(async () => {});

    const result = await dispatchWebhook(config, payload, { fetchImpl, sleepImpl });

    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(MAX_ATTEMPTS);
    expect(result.error).toBe('boom');
  });
});

describe('subscription store and secret rotation', () => {
  it('creates, lists, updates, rotates and deletes subscriptions', () => {
    const store = createSubscriptionStore({
      now: () => 100,
      idFactory: () => 'sub-1',
    });
    const created = store.create({ agentId: 'agent-1', url: ' https://example.com/hook ', secret: 'old' });
    expect(created.secret).toBe('old');
    expect(store.list('agent-1')).toHaveLength(1);
    expect(store.update('sub-1', { active: false })?.active).toBe(false);
    const rotated = store.rotateSecret('sub-1', 1000);
    expect(rotated?.previousSecret).toBe('old');
    expect(rotated?.previousSecretExpiresAt).toBe(1100);
    expect(store.delete('sub-1')).toBe(true);
  });

  it('records deliveries and accepts only in-grace previous secrets', () => {
    const store = createSubscriptionStore({ now: () => 100 });
    const sub = store.create({ agentId: 'agent-1', url: 'https://example.com', secret: 'new' });
    sub.previousSecret = 'old';
    sub.previousSecretExpiresAt = 200;
    const body = '{}';
    const oldSignature = generateSignature(body, 'old');
    expect(verifySubscriptionSignature(sub, body, oldSignature, 200)).toBe(true);
    expect(verifySubscriptionSignature(sub, body, oldSignature, 201)).toBe(false);
    store.recordDelivery({ subscriptionId: sub.id, ok: false, attempts: 3, timestamp: 100 });
    expect(store.listDeliveries(sub.id)).toHaveLength(1);
  });

  it('generates cryptographically random hex secrets', () => {
    expect(generateSecret(16)).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('notifyJobCreated', () => {
  it('returns null when no webhook is configured', async () => {
    const fetchImpl = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>();
    const result = await notifyJobCreated(null, {
      jobId: 'j',
      budget: 1,
      client: 'c',
      description: 'd',
    }, { fetchImpl });
    expect(result).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('dispatches when a webhook is configured', async () => {
    const fetchImpl = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>(async () => ({ ok: true, status: 200 }));
    const result = await notifyJobCreated(
      { webhook_url: 'https://agent.example/hook', webhook_secret: 's' },
      { jobId: 'j', budget: 1, client: 'c', description: 'd' },
      { fetchImpl, sleepImpl: () => Promise.resolve() }
    );
    expect(result?.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
