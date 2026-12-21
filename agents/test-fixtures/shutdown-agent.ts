/**
 * Minimal agent built on the shared runtime, run as a child process by
 * shutdown.test.ts so real signals can be sent to it.
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  createActiveTaskTracker,
  createFileTaskQueueStore,
  createTaskQueue,
  registerGracefulShutdown,
  startHeartbeat,
} from "../shared.js";

const { AGENT_ID, QUEUE_FILE, RESULT_FILE } = process.env as Record<string, string>;
const taskMs = Number(process.env.TASK_MS);

const tracker = createActiveTaskTracker();
const queue = createTaskQueue<{ jobId: string }>({
  concurrency: 1,
  store: createFileTaskQueueStore(QUEUE_FILE),
  tracker,
  handler: async (task) => {
    await new Promise((resolve) => setTimeout(resolve, taskMs));
    fs.appendFileSync(RESULT_FILE, `${task.payload.jobId}\n`);
  },
});

const server = http.createServer(async (req, res) => {
  await queue.enqueue({ jobId: req.url!.slice(1) });
  res.end("accepted");
});

server.listen(0, "127.0.0.1", async () => {
  registerGracefulShutdown(server, tracker, null, {
    agentId: AGENT_ID,
    timeoutMs: Number(process.env.DRAIN_MS),
    onShutdown: () => queue.close(),
  });
  await startHeartbeat(AGENT_ID, { intervalMs: 50 });
  console.log(`READY ${(server.address() as AddressInfo).port}`);
});
