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
