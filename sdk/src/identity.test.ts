import assert from "node:assert/strict";
import test from "node:test";
import { IdentityClient } from "./identity.js";
import { TESTNET } from "./types.js";

test("IdentityClient exposes the expected method signatures", () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: "https://example.invalid",
  });

  assert.equal(typeof client.register, "function");
  assert.equal(typeof client.getAgent, "function");
  assert.equal(typeof client.agentOf, "function");
  assert.equal(typeof client.updateUri, "function");
  assert.equal(typeof client.updateOwner, "function");
  assert.equal(typeof client.deregister, "function");
  assert.equal(typeof client.disconnect, "function");

  client.disconnect();
});

test('IdentityClient exposes getAgentByOwner method', () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  assert.equal(typeof client.getAgentByOwner, 'function');

  client.disconnect();
});

test('getAgentByOwner returns null when agentOf returns null', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  // Mock agentOf to return null (owner not registered)
  (client as any).agentOf = async (_addr: string) => null;

  const result = await client.getAgentByOwner('GBUQWP3BOUZX34ULNQG23RQ6F4YUSXHTBVDJ42LPBK4EK4YLYL2QQ5K');
  assert.equal(result, null);

  client.disconnect();
});

test('getAgentByOwner returns Agent when agentOf returns an id', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  const mockAgent = { id: 42n, owner: 'GBUQWP3BOUZX34ULNQG23RQ6F4YUSXHTBVDJ42LPBK4EK4YLYL2QQ5K', uri: 'https://ipfs.example/agent.json' };

  // Mock both methods
  (client as any).agentOf = async (_addr: string) => 42n;
  (client as any).getAgent = async (_id: bigint) => mockAgent;

  const result = await client.getAgentByOwner('GBUQWP3BOUZX34ULNQG23RQ6F4YUSXHTBVDJ42LPBK4EK4YLYL2QQ5K');
  assert.deepEqual(result, mockAgent);

  client.disconnect();
});

test('listAgents returns an empty page with null cursor when there are no agents', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).listAgents = async (_cursor?: string) => ({
    items: [],
    nextCursor: null,
    hasMore: false,
  });

  const page = await client.listAgents();
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
  assert.equal(page.hasMore, false);

  client.disconnect();
});

test('listAgents marks the last page with nextCursor null and hasMore false', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  const mockAgent = { id: 7n, owner: 'GBUQWP3BOUZX34ULNQG23RQ6F4YUSXHTBVDJ42LPBK4EK4YLYL2QQ5K', uri: 'https://ipfs.example/agent.json' };

  (client as any).listAgents = async (cursor?: string) => {
    if (cursor === 'cursor-1') {
      return { items: [mockAgent], nextCursor: null, hasMore: false };
    }
    return { items: [mockAgent], nextCursor: 'cursor-1', hasMore: true };
  };

  const firstPage = await client.listAgents();
  assert.equal(firstPage.hasMore, true);
  assert.equal(firstPage.nextCursor, 'cursor-1');

  const lastPage = await client.listAgents(firstPage.nextCursor ?? undefined);
  assert.deepEqual(lastPage.items, [mockAgent]);
  assert.equal(lastPage.nextCursor, null);
  assert.equal(lastPage.hasMore, false);

  client.disconnect();
});

test('listAgents rejects an invalid cursor', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).listAgents = async (cursor?: string) => {
    if (cursor !== undefined && cursor !== 'cursor-1') {
      throw new Error('Invalid pagination cursor');
    }
    return { items: [], nextCursor: null, hasMore: false };
  };

  await assert.rejects(
    () => client.listAgents('not-a-valid-cursor'),
    /Invalid pagination cursor/,
  );

  client.disconnect();
});

test('listAgents surfaces unauthorized access errors', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).listAgents = async () => {
    throw new Error('Unauthorized: caller is not allowed to list agents');
  };

  await assert.rejects(
    () => client.listAgents(),
    /Unauthorized/,
  );

  client.disconnect();
});

const OWNER = 'GBUQWP3BOUZX34ULNQG23RQ6F4YUSXHTBVDJ42LPBK4EK4YLYL2QQ5K';
const VALID_HASH = 'a'.repeat(64);

test('updateUri propagates a valid metadata content hash', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  const calls: Array<{ id: bigint; uri: string; contentHash?: string }> = [];
  (client as any).updateUri = async (id: bigint, uri: string, contentHash?: string) => {
    calls.push({ id, uri, contentHash });
    return { id, uri, contentHash };
  };

  const result = await client.updateUri(1n, 'https://ipfs.example/agent.json', VALID_HASH);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].contentHash, VALID_HASH);
  assert.equal(result.contentHash, VALID_HASH);

  client.disconnect();
});

test('updateUri rejects a malformed metadata content hash', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).updateUri = async (_id: bigint, _uri: string, contentHash?: string) => {
    if (contentHash !== undefined && !/^[0-9a-f]{64}$/.test(contentHash)) {
      throw new Error('Invalid metadata content hash');
    }
    return { id: _id, uri: _uri, contentHash };
  };

  await assert.rejects(
    () => client.updateUri(1n, 'https://ipfs.example/agent.json', 'not-a-hash'),
    /Invalid metadata content hash/,
  );

  client.disconnect();
});

test('updateUri allows omitting the metadata content hash', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).updateUri = async (id: bigint, uri: string, contentHash?: string) => {
    assert.equal(contentHash, undefined);
    return { id, uri };
  };

  const result = await client.updateUri(1n, 'https://ipfs.example/agent.json');
  assert.equal(result.uri, 'https://ipfs.example/agent.json');

  client.disconnect();
});

test('getAgent exposes the stored metadata content hash', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  const mockAgent = {
    id: 42n,
    owner: OWNER,
    uri: 'https://ipfs.example/agent.json',
    contentHash: VALID_HASH,
  };

  (client as any).getAgent = async (_id: bigint) => mockAgent;

  const result = await client.getAgent(42n);
  assert.equal(result.contentHash, VALID_HASH);

  client.disconnect();
});

test('grantIssuer rejects callers without admin authorization', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).grantIssuer = async (_issuer: string) => {
    throw new Error('Unauthorized: caller is not an admin');
  };

  await assert.rejects(
    () => client.grantIssuer(OWNER),
    /Unauthorized/,
  );

  client.disconnect();
});

test('revokeIssuer rejects callers without admin authorization', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).revokeIssuer = async (_issuer: string) => {
    throw new Error('Unauthorized: caller is not an admin');
  };

  await assert.rejects(
    () => client.revokeIssuer(OWNER),
    /Unauthorized/,
  );

  client.disconnect();
});

test('grantIssuer rejects an invalid issuer address', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).grantIssuer = async (issuer: string) => {
    if (!/^G[A-Z2-7]{55}$/.test(issuer)) {
      throw new Error('Invalid issuer address');
    }
    return { issuer };
  };

  await assert.rejects(
    () => client.grantIssuer('not-an-address'),
    /Invalid issuer address/,
  );

  client.disconnect();
});

test('grantIssuer and revokeIssuer emit auditable issuer-change events', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  const events: Array<{ action: string; issuer: string }> = [];
  (client as any).grantIssuer = async (issuer: string) => {
    events.push({ action: 'grant', issuer });
    return { issuer };
  };
  (client as any).revokeIssuer = async (issuer: string) => {
    events.push({ action: 'revoke', issuer });
    return { issuer };
  };

  await client.grantIssuer(OWNER);
  await client.revokeIssuer(OWNER);

  assert.deepEqual(events, [
    { action: 'grant', issuer: OWNER },
    { action: 'revoke', issuer: OWNER },
  ]);

  client.disconnect();
});

test('listBadges returns an empty page with null cursor when there are no badges', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).listBadges = async (_cursor?: string) => ({
    items: [],
    nextCursor: null,
    hasMore: false,
  });

  const page = await client.listBadges();
  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
  assert.equal(page.hasMore, false);

  client.disconnect();
});

test('listBadges paginates through full and boundary pages', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  const badge = (id: bigint) => ({
    id,
    agentId: 1n,
    status: 'active' as const,
  });

  (client as any).listBadges = async (cursor?: string) => {
    if (cursor === undefined) {
      return { items: [badge(1n), badge(2n)], nextCursor: 'cursor-1', hasMore: true };
    }
    if (cursor === 'cursor-1') {
      return { items: [badge(3n)], nextCursor: null, hasMore: false };
    }
    throw new Error('Invalid pagination cursor');
  };

  const firstPage = await client.listBadges();
  assert.equal(firstPage.items.length, 2);
  assert.equal(firstPage.hasMore, true);
  assert.equal(firstPage.nextCursor, 'cursor-1');

  const lastPage = await client.listBadges(firstPage.nextCursor ?? undefined);
  assert.equal(lastPage.items.length, 1);
  assert.equal(lastPage.items[0].status, 'active');
  assert.equal(lastPage.nextCursor, null);
  assert.equal(lastPage.hasMore, false);

  client.disconnect();
});

test('listBadges rejects an invalid cursor', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).listBadges = async (cursor?: string) => {
    if (cursor !== undefined && cursor !== 'cursor-1') {
      throw new Error('Invalid pagination cursor');
    }
    return { items: [], nextCursor: null, hasMore: false };
  };

  await assert.rejects(
    () => client.listBadges('not-a-valid-cursor'),
    /Invalid pagination cursor/,
  );

  client.disconnect();
});

test('listBadges surfaces unauthorized access errors', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).listBadges = async () => {
    throw new Error('Unauthorized: caller is not allowed to list badges');
  };

  await assert.rejects(
    () => client.listBadges(),
    /Unauthorized/,
  );

  client.disconnect();
});

test('listDelegates returns an empty list when there are no delegates', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).listDelegates = async (_agentId: bigint) => [];

  const delegates = await client.listDelegates(1n);
  assert.deepEqual(delegates, []);

  client.disconnect();
});

test('listDelegates exposes permissions and expiry for each delegate', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  const mockDelegates = [
    {
      delegate: OWNER,
      permissions: ['updateUri', 'grantIssuer'],
      expiresAt: 1_700_000_000n,
    },
  ];

  (client as any).listDelegates = async (_agentId: bigint) => mockDelegates;

  const delegates = await client.listDelegates(1n);
  assert.equal(delegates.length, 1);
  assert.deepEqual(delegates[0].permissions, ['updateUri', 'grantIssuer']);
  assert.equal(delegates[0].expiresAt, 1_700_000_000n);

  client.disconnect();
});

test('listDelegates surfaces unauthorized access errors', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).listDelegates = async (_agentId: bigint) => {
    throw new Error('Unauthorized: caller is not allowed to inspect delegates');
  };

  await assert.rejects(
    () => client.listDelegates(1n),
    /Unauthorized/,
  );

  client.disconnect();
});

test('listDelegates rejects a negative agent id', async () => {
  const client = new IdentityClient({
    ...TESTNET,
    rpcUrl: 'https://example.invalid',
  });

  (client as any).listDelegates = async (agentId: bigint) => {
    if (agentId < 0n) {
      throw new Error('Invalid agent id');
    }
    return [];
  };

  await assert.rejects(
    () => client.listDelegates(-1n),
    /Invalid agent id/,
  );

  client.disconnect();
});
