import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseClient } from './baseClient';

/**
 * Flaky mock RPC server.
 * Each endpoint can be configured to fail a number of times (with a given
 * status code) before succeeding. Records all calls for assertions.
 */
interface EndpointBehavior {
  url: string;
  failuresRemaining: number;
  statusCode: number;
  calls: number;
}

class FlakyMockRpcServer {
  endpoints: EndpointBehavior[];

  constructor(endpoints: Array<{ url: string; failures?: number; statusCode?: number }>) {
    this.endpoints = endpoints.map((e) => ({
      url: e.url,
      failuresRemaining: e.failures ?? 0,
      statusCode: e.statusCode ?? 429,
      calls: 0,
    }));
  }

  getEndpoint(url: string): EndpointBehavior | undefined {
    return this.endpoints.find((e) => e.url === url);
  }

  /**
   * Simulates an RPC call against the given URL.
   * Throws an error with a `status` property when the endpoint is configured
   * to fail, otherwise returns a successful response.
   */
  async call(url: string, method: string, params: unknown[]): Promise<unknown> {
    const endpoint = this.getEndpoint(url);
    if (!endpoint) {
      const err = new Error(`Unknown endpoint: ${url}`) as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    endpoint.calls += 1;
    if (endpoint.failuresRemaining > 0) {
      endpoint.failuresRemaining -= 1;
      const err = new Error(`RPC error ${endpoint.statusCode} from ${url}`) as Error & {
        status?: number;
      };
      err.status = endpoint.statusCode;
      throw err;
    }
    return { jsonrpc: '2.0', id: 1, result: { method, params, url } };
  }

  totalCalls(): number {
    return this.endpoints.reduce((sum, e) => sum + e.calls, 0);
  }
}

describe('BaseClient retry and failover', () => {
  let server: FlakyMockRpcServer;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setupServer(
    endpoints: Array<{ url: string; failures?: number; statusCode?: number }>,
  ): void {
    server = new FlakyMockRpcServer(endpoints);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      const body = init?.body ? JSON.parse(init.body) : {};
      try {
        const result = await server.call(url, body.method, body.params ?? []);
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      } catch (err: any) {
        const status = err.status ?? 500;
        return new Response(JSON.stringify({ error: { message: err.message } }), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      }
    });
  }

  it('rotates to the next rpcUrl when an endpoint fails', async () => {
    setupServer([
      { url: 'https://rpc-a.example.com', failures: 1, statusCode: 429 },
      { url: 'https://rpc-b.example.com', failures: 0 },
    ]);

    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com', 'https://rpc-b.example.com'],
      maxRetries: 3,
      retryDelayMs: 100,
    });

    const promise = client.request('eth_blockNumber', []);
    // Advance past any backoff timers.
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result).toBeDefined();
    // First endpoint was tried once and failed.
    expect(server.getEndpoint('https://rpc-a.example.com')!.calls).toBe(1);
    // Second endpoint succeeded.
    expect(server.getEndpoint('https://rpc-b.example.com')!.calls).toBe(1);
  });

  it('respects the configured maxRetries', async () => {
    setupServer([
      { url: 'https://rpc-a.example.com', failures: 100, statusCode: 503 },
      { url: 'https://rpc-b.example.com', failures: 100, statusCode: 503 },
    ]);

    const maxRetries = 2;
    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com', 'https://rpc-b.example.com'],
      maxRetries,
      retryDelayMs: 100,
    });

    const promise = client.request('eth_blockNumber', []);
    // Prevent unhandled rejection while timers advance.
    const settled = promise.catch((e) => e);
    await vi.runAllTimersAsync();
    const error = await settled;

    expect(error).toBeInstanceOf(Error);
    // With maxRetries=2 and 2 endpoints, we expect at most (maxRetries + 1) * endpoints attempts.
    // The exact count depends on implementation, but it must not exceed the retry budget.
    const totalAttempts = server.totalCalls();
    expect(totalAttempts).toBeLessThanOrEqual((maxRetries + 1) * 2);
    expect(totalAttempts).toBeGreaterThanOrEqual(1);
  });

  it('applies backoff between retries', async () => {
    setupServer([
      { url: 'https://rpc-a.example.com', failures: 1, statusCode: 429 },
      { url: 'https://rpc-b.example.com', failures: 0 },
    ]);

    const retryDelayMs = 500;
    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com', 'https://rpc-b.example.com'],
      maxRetries: 3,
      retryDelayMs,
    });

    const promise = client.request('eth_blockNumber', []);
    const settled = promise.catch((e) => e);

    // Immediately after the call, only the first endpoint should have been hit.
    await Promise.resolve();
    expect(server.getEndpoint('https://rpc-a.example.com')!.calls).toBe(1);
    expect(server.getEndpoint('https://rpc-b.example.com')!.calls).toBe(0);

    // Advance less than the backoff delay: no new attempt yet.
    await vi.advanceTimersByTimeAsync(retryDelayMs / 2);
    expect(server.getEndpoint('https://rpc-b.example.com')!.calls).toBe(0);

    // Advance past the backoff delay: the retry should now occur.
    await vi.advanceTimersByTimeAsync(retryDelayMs);
    await vi.runAllTimersAsync();
    await settled;

    expect(server.getEndpoint('https://rpc-b.example.com')!.calls).toBe(1);
  });

  it('throws an informative error when all endpoints and retries are exhausted', async () => {
    setupServer([
      { url: 'https://rpc-a.example.com', failures: 100, statusCode: 429 },
      { url: 'https://rpc-b.example.com', failures: 100, statusCode: 503 },
    ]);

    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com', 'https://rpc-b.example.com'],
      maxRetries: 1,
      retryDelayMs: 50,
    });

    const promise = client.request('eth_blockNumber', []);
    const settled = promise.catch((e) => e);
    await vi.runAllTimersAsync();
    const error = await settled;

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    // Error should mention the failure and ideally the endpoints involved.
    expect(message.toLowerCase()).toMatch(/fail|exhaust|retr|rpc/);
    expect(message).toContain('https://rpc-a.example.com');
    expect(message).toContain('https://rpc-b.example.com');
  });
});

describe('BaseClient custom RPC headers and middleware', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setupOkFetch(): void {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  }

  function lastRequestHeaders(): Record<string, string> {
    const calls = fetchSpy.mock.calls;
    const init = calls[calls.length - 1]?.[1] as RequestInit | undefined;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    return headers;
  }

  it('merges custom headers with default headers', async () => {
    setupOkFetch();

    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com'],
      headers: { 'X-Custom-Header': 'custom-value', 'X-Tenant': 'acme' },
    });

    await client.request('eth_blockNumber', []);

    const headers = lastRequestHeaders();
    expect(headers['X-Custom-Header']).toBe('custom-value');
    expect(headers['X-Tenant']).toBe('acme');
    expect(headers['content-type'] ?? headers['Content-Type']).toBe('application/json');
  });

  it('prevents overriding sensitive headers via custom headers', async () => {
    setupOkFetch();

    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com'],
      headers: {
        Authorization: 'Bearer attacker-token',
        Cookie: 'session=evil',
        'X-API-Key': 'leaked-key',
        'X-Safe': 'ok',
      },
    });

    await client.request('eth_blockNumber', []);

    const headers = lastRequestHeaders();
    const lower: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) {
      lower[k.toLowerCase()] = v;
    }
    expect(lower['authorization']).not.toBe('Bearer attacker-token');
    expect(lower['cookie']).not.toBe('session=evil');
    expect(lower['x-api-key']).not.toBe('leaked-key');
    expect(lower['x-safe']).toBe('ok');
  });

  it('runs middleware in registration order and allows header mutation', async () => {
    setupOkFetch();

    const order: string[] = [];
    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com'],
      middleware: [
        async (req, next) => {
          order.push('first:before');
          req.headers = { ...(req.headers ?? {}), 'X-Order': 'first' };
          const res = await next(req);
          order.push('first:after');
          return res;
        },
        async (req, next) => {
          order.push('second:before');
          req.headers = { ...(req.headers ?? {}), 'X-Order-2': 'second' };
          const res = await next(req);
          order.push('second:after');
          return res;
        },
      ],
    });

    await client.request('eth_blockNumber', []);

    expect(order).toEqual([
      'first:before',
      'second:before',
      'second:after',
      'first:after',
    ]);
    const headers = lastRequestHeaders();
    expect(headers['X-Order']).toBe('first');
    expect(headers['X-Order-2']).toBe('second');
  });

  it('propagates middleware errors and skips the request', async () => {
    setupOkFetch();

    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com'],
      middleware: [
        async () => {
          throw new Error('middleware blocked request');
        },
      ],
    });

    await expect(client.request('eth_blockNumber', [])).rejects.toThrow(
      'middleware blocked request',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('redacts secret header values in errors and logs', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ error: { message: 'boom' } }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    });

    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com'],
      maxRetries: 0,
      headers: { Authorization: 'Bearer super-secret-token', 'X-API-Key': 'top-secret-key' },
    });

    const promise = client.request('eth_blockNumber', []);
    const settled = promise.catch((e) => e);
    await vi.runAllTimersAsync();
    const error = await settled;

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).not.toContain('super-secret-token');
    expect(message).not.toContain('top-secret-key');
  });
});

describe('BaseClient resource-budget estimator', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setupSimulationFetch(result: unknown, status = 200): void {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    });
  }

  it('applies a zero safety margin without inflating estimates', async () => {
    setupSimulationFetch({ gasUsed: '0x5208', unitsConsumed: 1000 });

    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com'],
      resourceBudgetMargin: 0,
    });

    const estimate = await client.estimateResourceBudget({ to: '0xabc', data: '0x' });

    expect(estimate.gas).toBe(21000);
    expect(estimate.units).toBe(1000);
  });

  it('applies a maximum safety margin', async () => {
    setupSimulationFetch({ gasUsed: '0x5208', unitsConsumed: 1000 });

    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com'],
      resourceBudgetMargin: 1,
    });

    const estimate = await client.estimateResourceBudget({ to: '0xabc', data: '0x' });

    expect(estimate.gas).toBe(42000);
    expect(estimate.units).toBe(2000);
  });

  it('rejects invalid margin values', async () => {
    setupSimulationFetch({ gasUsed: '0x5208', unitsConsumed: 1000 });

    expect(
      () =>
        new BaseClient({
          rpcUrls: ['https://rpc-a.example.com'],
          resourceBudgetMargin: -0.1,
        }),
    ).toThrow();

    expect(
      () =>
        new BaseClient({
          rpcUrls: ['https://rpc-a.example.com'],
          resourceBudgetMargin: 1.5,
        }),
    ).toThrow();

    expect(
      () =>
        new BaseClient({
          rpcUrls: ['https://rpc-a.example.com'],
          resourceBudgetMargin: Number.NaN,
        }),
    ).toThrow();
  });

  it('throws when the simulation fails', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ error: { message: 'execution reverted' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    });

    const client = new BaseClient({
      rpcUrls: ['https://rpc-a.example.com'],
      maxRetries: 0,
      resourceBudgetMargin: 0.2,
    });

    const promise = client.estimateResourceBudget({ to: '0xabc', data: '0x' });
    const settled = promise.catch((e) => e);
    await vi.runAllTimersAsync();
    const error = await settled;

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message.toLowerCase()).toMatch(/simulat|revert|fail/);
  });
});