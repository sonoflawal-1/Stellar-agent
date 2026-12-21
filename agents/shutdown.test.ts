import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const AGENTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const AGENT_ID = "seller-namer"; // the registry only accepts agents with a manifest

// shared.ts validates this configuration when it is imported.
const placeholder = Keypair.random();
const baseEnv: NodeJS.ProcessEnv = {
  ...process.env,
  STELLAR_RPC_URL: "http://127.0.0.1:1",
  STELLAR_NETWORK_PASSPHRASE: "test",
  SECRET_KEY: placeholder.secret(),
  AGENT_IDENTITY_CONTRACT: placeholder.publicKey(),
  AGENTIC_COMMERCE_CONTRACT: placeholder.publicKey(),
  USDC_TOKEN_CONTRACT: placeholder.publicKey(),
  PORT: "4599",
};
delete baseEnv.REGISTRY_API_KEY;
delete baseEnv.NODE_TEST_CONTEXT;

async function waitFor<T>(what: string, probe: () => Promise<T | false> | T | false): Promise<T> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== false) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function start(t: TestContext, script: string, env: NodeJS.ProcessEnv) {
  const child: ChildProcess = spawn(process.execPath, ["--import", "tsx", script], {
    cwd: AGENTS_DIR,
    env: { ...baseEnv, ...env },
  });
  const proc = { child, output: "", exited: once(child, "exit") as Promise<[number | null, string | null]> };
  child.stdout!.on("data", (chunk) => (proc.output += chunk));
  child.stderr!.on("data", (chunk) => (proc.output += chunk));
  t.after(async () => {
    child.kill("SIGKILL");
    await proc.exited;
  });
  return proc;
}

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-shutdown-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function freePort(): Promise<number> {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

async function startRegistry(t: TestContext, dir: string) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const proc = start(t, "registry/server.ts", {
    PORT: String(port),
    REGISTRY_DB_PATH: path.join(dir, "registry.sqlite"),
  });
  await waitFor("registry", async () => {
    if (proc.child.exitCode !== null) throw new Error(`registry exited:\n${proc.output}`);
    return fetch(`${url}/health`).then((res) => res.ok, () => false);
  });
  const status = async (): Promise<string> => {
    const agents = (await (await fetch(`${url}/agents?include_inactive=true`)).json()) as Array<{
      id: string;
      status: string;
    }>;
    return agents.find((agent) => agent.id === AGENT_ID)!.status;
  };
  return { url, status };
}

async function startAgent(t: TestContext, dir: string, env: Record<string, string>) {
  const resultFile = path.join(dir, "results.txt");
  const queueFile = path.join(dir, "queue.json");
  const proc = start(t, "test-fixtures/shutdown-agent.ts", {
    AGENT_ID,
    RESULT_FILE: resultFile,
    QUEUE_FILE: queueFile,
    ...env,
  });
  const port = await waitFor("agent", () => {
    if (proc.child.exitCode !== null) throw new Error(`agent exited:\n${proc.output}`);
    return proc.output.match(/READY (\d+)/)?.[1] ?? false;
  });
  return {
    ...proc,
    submit: (jobId: string) => fetch(`http://127.0.0.1:${port}/${jobId}`),
    results: () => (fs.existsSync(resultFile) ? fs.readFileSync(resultFile, "utf8") : ""),
    queue: () => fs.readFileSync(queueFile, "utf8"),
    log: () => proc.output,
  };
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`${signal} marks the agent Offline, refuses new work and finishes the in-flight task`, async (t) => {
    const dir = tempDir(t);
    const registry = await startRegistry(t, dir);
    const agent = await startAgent(t, dir, {
      REGISTRY_URL: registry.url,
      TASK_MS: "2000",
      DRAIN_MS: "10000",
    });
    assert.equal(await registry.status(), "Online");
    assert.equal((await agent.submit("in-flight")).status, 200);
    assert.equal((await agent.submit("waiting")).status, 200);

    agent.child.kill(signal);
    await waitFor("agent to be Offline", async () => (await registry.status()) === "Offline");

    // Deregistration happens up front, while the task is still running.
    assert.equal(agent.results(), "");
    await assert.rejects(agent.submit("late"));
    // Ctrl-C reaches agents more than once; a repeat must not cut the task short.
    agent.child.kill(signal);

    assert.deepEqual(await agent.exited, [0, null], agent.log());
    assert.equal(agent.results(), "in-flight\n");
    // Heartbeats (every 50ms here) did not list the agent again.
    assert.equal(await registry.status(), "Offline");
    // The task that had not started is kept for the next run.
    const queued = JSON.parse(agent.queue());
    const tasks = (Array.isArray(queued) ? queued : Object.values(queued)) as Array<{
      payload: { jobId: string };
      status: string;
    }>;
    assert.deepEqual(
      tasks.map((task) => [task.payload.jobId, task.status]),
      [
        ["in-flight", "done"],
        ["waiting", "pending"],
      ],
    );
  });
}

test("exits 1 when the in-flight task outlives the drain timeout", async (t) => {
  const agent = await startAgent(t, tempDir(t), {
    REGISTRY_URL: "http://127.0.0.1:1",
    TASK_MS: "60000",
    DRAIN_MS: "200",
  });
  await agent.submit("stuck");
  agent.child.kill("SIGTERM");
  assert.deepEqual(await agent.exited, [1, null], agent.log());
  assert.match(agent.log(), /timed out after 200ms with 1 task\(s\) still running/);
});

test("an unreachable registry does not block a clean shutdown", async (t) => {
  const agent = await startAgent(t, tempDir(t), {
    REGISTRY_URL: "http://127.0.0.1:1",
    TASK_MS: "200",
    DRAIN_MS: "5000",
  });
  await agent.submit("in-flight");
  agent.child.kill("SIGTERM");
  assert.deepEqual(await agent.exited, [0, null], agent.log());
  assert.equal(agent.results(), "in-flight\n");
  assert.match(agent.log(), /could not deregister/);
});

test("deregistration waits for a heartbeat that is already in flight", async (t) => {
  const events: string[] = [];
  let beats = 0;
  const registry = http.createServer((req, res) => {
    if (req.method === "DELETE") {
      events.push("delete");
      res.end();
      return;
    }
    // The first beat is instant so startHeartbeat resolves; later ones are slow.
    const delay = beats++ === 0 ? 0 : 300;
    events.push("beat-start");
    setTimeout(() => {
      events.push("beat-end");
      res.end();
    }, delay);
  });
  registry.listen(0, "127.0.0.1");
  await once(registry, "listening");
  t.after(() => registry.close());

  Object.assign(process.env, baseEnv);
  const { startHeartbeat, deregisterFromRegistry } = await import("./shared.js");
  const registryUrl = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
  const logger = { log() {}, warn() {}, error() {} };
  await startHeartbeat("agent", { registryUrl, intervalMs: 20, logger });
  await waitFor("second heartbeat", () => beats === 2);

  assert.equal(await deregisterFromRegistry("agent", { registryUrl, logger }), true);
  assert.deepEqual(events, ["beat-start", "beat-end", "beat-start", "beat-end", "delete"]);
});
