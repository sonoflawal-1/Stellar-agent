# Agents

Node workers: registry, buyer TUI, and seller agents.

## Run locally

```bash
docker compose up registry seller-webbuilder
# or: npm run dev in agents/registry after root npm ci
```

## Shutdown

On `SIGTERM`/`SIGINT` an agent is removed from the registry (listed as `Offline`),
stops accepting tasks, and finishes the ones already running before exiting. It
exits 1 if they take longer than 15s. Queued tasks that had not started stay in
the queue file. The on-chain identity is kept; use `npm run deregister` in the
agent's folder to remove it.

## Tests

```bash
npm test --workspace agents/registry
```

Set contract IDs from `deployments/testnet.json` or `.env.docker` after local `init`.