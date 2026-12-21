# MARC SDK Documentation

## Installation

```bash
cd sdk && npm install && npm run build
```

Then in your project:

```bash
npm install file:../sdk
```

---

## Configuration

```typescript
import { TESTNET, type MarcConfig } from "marc-stellar-sdk";

const cfg: MarcConfig = {
  ...TESTNET, // use testnet defaults
  onTx: (hash) => console.log(hash), // optional: called after every tx
};
```

### MarcConfig fields

| Field               | Type     | Description                                                            |
| ------------------- | -------- | ---------------------------------------------------------------------- |
| `rpcUrl`            | string   | Soroban RPC endpoint                                                   |
| `rpcUrls`           | string[] | Optional list of RPC endpoints to rotate through on failure            |
| `maxRetries`        | number   | Optional retry count for 429/5xx responses (default: 3)                |
| `networkPassphrase` | string   | Stellar network passphrase                                             |
| `identityContract`  | string   | Agent Identity contract address                                        |
| `commerceContract`  | string   | Agentic Commerce contract address                                      |
| `usdcToken`         | string   | USDC SAC token address                                                 |
| `onTx`              | function | Optional callback fired with tx hash after each successful transaction |
| `rpcHeaders`        | object   | Optional static headers added to every RPC request (see below)         |
| `rpcMiddleware`     | function | Optional request middleware invoked before each RPC call (see below)   |
| `resourceSafetyMargin` | number | Optional multiplier applied to simulated resource budgets (default: 1.2) |

### RPC failover and retries

When `rpcUrls` is provided, the client rotates through the endpoints on
transient failures. Requests that fail with HTTP 429 or 5xx are retried with
jittered exponential backoff, up to `maxRetries` attempts per endpoint.

```typescript
const cfg: MarcConfig = {
  ...TESTNET,
  rpcUrls: [
    "https://soroban-testnet.stellar.org",
    "https://rpc-failover.example.com",
  ],
  maxRetries: 5, // default: 3
};
```

If `rpcUrls` is omitted, `rpcUrl` is used as the single endpoint and retries
still apply.

### Custom RPC headers and middleware

Hosted RPC providers commonly require an API key or tenant header. Pass static
headers with `rpcHeaders`; they are merged into every RPC request (including
failover endpoints and retries).

```typescript
const cfg: MarcConfig = {
  ...TESTNET,
  rpcHeaders: {
    "x-api-key": process.env.RPC_API_KEY!,
    "x-tenant": "my-agent",
  },
};
```

For dynamic or per-request behaviour (rotating tokens, request signing,
tracing), pass `rpcMiddleware`. It receives a shallow copy of the request
options and must return the (possibly modified) options:

```typescript
const cfg: MarcConfig = {
  ...TESTNET,
  rpcMiddleware: async (req) => {
    const token = await getShortLivedToken();
    return {
      ...req,
      headers: { ...req.headers, authorization: `Bearer ${token}` },
    };
  },
};
```

**Expected behaviour**

- `rpcHeaders` are applied to every request, including retries and failover
  endpoints. Per-request headers set by the SDK (e.g. `content-type`) are
  preserved unless explicitly overridden by `rpcHeaders`.
- `rpcMiddleware` runs once per attempt (so retries re-run it), after static
  headers are merged, and before the request is sent.
- Middleware may add, replace, or remove headers, and may rewrite the request
  body/URL. Returning `undefined` is treated as "no change".
- Middleware errors abort the attempt and surface to the caller; they are not
  retried.

**Authorization rules**

- Header values are never logged by the SDK, including in error messages and
  retry diagnostics.
- Middleware must not be used to attach secrets to requests sent to endpoints
  outside `rpcUrls`; the SDK only ever sends requests to configured endpoints.
- Callers are responsible for keeping `rpcHeaders`/`rpcMiddleware` secrets out
  of client-side bundles (use the Node entry, not `marc-stellar-sdk/browser`).

**Boundary and failure cases**

- Empty `rpcHeaders` (`{}`) is a no-op.
- Header names are matched case-insensitively when merging; the last value wins.
- A middleware that throws rejects the call with that error; no retry is made.
- A middleware that returns a non-object value is ignored (treated as no change).
- Header values must be strings; non-string values are coerced with `String()`.

---

## IdentityClient

### `register(keypair, uri)`

Register a new agent on-chain. Returns the agent's sequential ID.

> **Note:** Agent IDs are append-only and are never reused, even if the agent
> is later deregistered.

```typescript
const identity = new IdentityClient(cfg);
const agentId = await identity.register(keypair, "ipfs://my-agent-metadata.json");
// agentId: 1n, 2n, 3n...
```

### `agentOf(address)`

Look up the agent ID owned by a Stellar address. Returns `null` if not registered.

```typescript
const agentId = await identity.agentOf(keypair.publicKey());
```

### `getAgent(id)`

Get full agent record by ID.

```typescript
const agent = await identity.getAgent(1n);
// { id: 1n, owner: "G...", uri: "ipfs://..." }
```

### `listAgents(maxId?)`

Scan all registered agents sequentially. Stops at first gap.

```typescript
const agents = await identity.listAgents(); // default max 200
```

### Typed pagination cursors

List operations that can return more than one page expose a standardized
cursor/page contract so callers can paginate uniformly across the SDK.

```typescript
import type { PageResult, PageCursor } from "marc-stellar-sdk";

const page: PageResult<Agent> = await identity.listAgentsPage({
  cursor: undefined, // start from the beginning
  limit: 50, // page size (default 20, max 200)
});

// page.items: Agent[]
// page.nextCursor: PageCursor | null  (null when there are no more pages)
// page.hasMore: boolean

let cursor: PageCursor | null = page.nextCursor;
while (cursor) {
  const next = await identity.listAgentsPage({ cursor, limit: 50 });
  cursor = next.nextCursor;
}
```

**Types**

| Type         | Definition                                                              |
| ------------ | ----------------------------------------------------------------------- |
| `PageCursor` | Opaque string token identifying the position after the last item seen. |
| `PageResult<T>` | `{ items: T[]; nextCursor: PageCursor \| null; hasMore: boolean }`   |
| `PageOptions` | `{ cursor?: PageCursor; limit?: number }`                              |

**Expected behaviour**

- `cursor` is opaque: callers must pass back exactly the `nextCursor` they
  received and must not parse or construct cursors themselves.
- `limit` defaults to `20` and is clamped to `200`; a `limit` of `0` or a
  negative value throws a `RangeError`.
- `nextCursor` is `null` and `hasMore` is `false` on the final page. An empty
  result set returns `{ items: [], nextCursor: null, hasMore: false }`.
- Cursors are stable for a given ordering: passing the same cursor twice
  returns the same page (reads are not destructive).
- `listAgents(maxId?)` remains available and is equivalent to draining all
  pages up to `maxId`.

**Authorization rules**

- Pagination is read-only and requires no signer; any caller may page through
  public registry data.
- Cursors never encode secrets or private data — they are positional tokens
  only.

**Boundary and failure cases**

- A malformed or tampered cursor throws `InvalidCursorError`.
- A cursor from a different list operation (e.g. a jobs cursor passed to
  `listAgentsPage`) throws `InvalidCursorError`.
- Requesting a page past the end returns an empty `items` array with
  `nextCursor: null` rather than throwing.
- If the underlying RPC fails mid-pagination, the error surfaces unchanged and
  the caller may retry with the same cursor.

### `updateUri(keypair, id, uri)`

Update an agent's metadata URI (owner only).

```typescript
await identity.updateUri(keypair, agentId, "ipfs://new-metadata.json");
```

### `deregister(keypair, id)`

Remove an agent from the registry (owner only).

```typescript
await identity.deregister(keypair, agentId);
```

---

## CommerceClient

### `createJob(client, provider, evaluator, token, budget, description)`

Lock USDC in escrow and create a job. Returns the job ID.

```typescript
const commerce = new CommerceClient(cfg);
const jobId = await commerce.createJob(
  clientKeypair, // pays the budget
  providerAddress, // receives 99% on completion
  evaluatorAddress, // approves the work (can be same as client)
  TESTNET.usdcToken,
  10_000_000n, // 1 USDC (7 decimals)
  "Build a landing page for Brew & Co",
);
```

### `submit(keypair, jobId, deliverable)`

Provider submits a deliverable URI for a funded job.

```typescript
await commerce.submit(providerKeypair, jobId, "ipfs://deliverable-hash");
```

### `complete(keypair, jobId)`

Evaluator approves the deliverable. Releases 99% to provider, 1% to treasury.

```typescript
await commerce.complete(evaluatorKeypair, jobId);
```

### `cancel(keypair, jobId)`

Client cancels a funded job. Full refund, only works from `Funded` state and
only before the provider's first submission. After that the call fails with
`InvalidStatus`; see
[Cancellation and Provider Protection](architecture.md#cancellation-and-provider-protection).

```typescript
await commerce.cancel(clientKeypair, jobId);
```

### `getJob(jobId)`

Read a job by ID.

```typescript
const job = await commerce.getJob(jobId);
// {
//   id: 1n,
//   client: "G...",
//   provider: "G...",
//   evaluator: "G...",
//   token: "C...",
//   budget: 10000000n,
//   status: "Funded" | "Submitted" | "Completed" | "Cancelled",
//   description: "...",
//   deliverable: "..."
// }
```

### `feeBps()`

Get the current fee in basis points (100 = 1%).

```typescript
const fee = await commerce.feeBps(); // 100
```

### `watchJob(jobId, options?)`

Watch a job for state changes as an async iterator. Built on the same polling
core as `subscribeJob`, but composes with `for await`.

```typescript
const controller = new AbortController();

for await (const ev of commerce.watchJob(jobId, {
  signal: controller.signal,
})) {
  console.log(ev.status); // "Funded" | "Submitted" | "Completed" | "Cancelled"
  if (ev.status === "Completed") break;
}

// Aborting the signal ends the iterator cleanly.
controller.abort();
```

| Option   | Type             | Description                                          |
| -------- | ---------------- | ---------------------------------------------------- |
| `signal` | `AbortSignal`    | Optional signal; aborting it ends the iterator       |
| `pollMs` | `number`         | Optional polling interval in milliseconds            |

### Dry-run simulation (`simulate`)

Every write method has a simulation-only counterpart under `commerce.simulate`.
These build and simulate the transaction without signing or submitting it, so
they do not require a funded signer. Each returns the resource fees, the events
the call would emit, and any contract error (as a typed `BearContractError`).

```typescript
const result = await commerce.simulate.createJob(
  clientAddress, // address only — no keypair needed
  providerAddress,
  evaluatorAddress,
  TESTNET.usdcToken,
  10_000_000n,
  "Build a landing page for Brew & Co",
);

// {
//   fee: "100",                 // resource fee (stroops)
//   events: [...],              // expected contract events
//   error: null,                // or a BearContractError
// }
```

Available dry-run methods mirror the write surface: `simulate.createJob`,
`simulate.submit`, `simulate.complete`, `simulate.cancel`, and
`simulate.register` / `simulate.updateUri` / `simulate.deregister` on
`IdentityClient`.

### Resource-budget estimation

`estimateResources` runs a simulation and returns the resource budget a
transaction would need, with a configurable safety margin applied so the
submitted transaction is unlikely to fail with `txInsufficientResources`.

```typescript
const estimate = await commerce.estimateResources(
  "createJob",
  clientAddress,
  providerAddress,
  evaluatorAddress,
  TESTNET.usdcToken,
  10_000_000n,
  "Build a landing page",
);

// {
//   cpuInstructions: 1_250_000n,   // with safety margin applied
//   readBytes: 4_096n,
//   writeBytes: 1_024n,
//   fee: "100",                    // resource fee in stroops
//   safetyMargin: 1.2,             // margin that was applied
// }
```

The margin defaults to `1.2` (20% headroom) and can be set per call or globally
via `MarcConfig.resourceSafetyMargin`:

```typescript
// per call
const estimate = await commerce.estimateResources("complete", evaluatorAddress, jobId, {
  safetyMargin: 1.5, // 50% headroom
});

// globally
const cfg: MarcConfig = { ...TESTNET, resourceSafetyMargin: 1.5 };
```

**Expected behaviour**

- The returned `cpuInstructions`, `readBytes`, and `writeBytes` are the
  simulated values multiplied by `safetyMargin` and rounded up.
- `fee` is the resource fee reported by simulation for the *unmargined*
  footprint; the margin only affects the budget fields, not the quoted fee.
- `safetyMargin` must be `>= 1`. Values below `1` throw a `RangeError`.
- The per-call `safetyMargin` overrides `MarcConfig.resourceSafetyMargin`.
- Estimation never signs or submits a transaction and does not require a
  funded signer.

**Authorization rules**

- Estimation is read-only (simulation only) and requires only an address, not
  a keypair.
- No state is changed on-chain; the estimate cannot be used to bypass
  authorization checks, since simulation enforces the same auth rules as
  submission.

**Boundary and failure cases**

- A contract error during simulation is returned as `error` (a
  `BearContractError`) rather than thrown, matching `simulate.*`.
- A `safetyMargin` of exactly `1` returns the raw simulated values.
- Very large margins are allowed but may exceed the network's per-transaction
  resource limits; the SDK does not clamp them.
- If the RPC is unreachable, the call rejects with the underlying RPC error.

---

## Idempotent transaction submission

`submitIdempotent` (available on both `IdentityClient` and `CommerceClient`)
recovers from uncertain submission timeouts without duplicating a logical
operation. Pass a caller-generated `idempotencyKey` and the helper will:

1. Look up the key in the local idempotency store. If a transaction for that
   key already confirmed, the stored result is returned without re-submitting.
2. If a previous attempt is still pending (e.g. the RPC timed out after the
   transaction was accepted), the helper polls the ledger for the original
   transaction hash instead of building a new one.
3. Only when no prior attempt exists does it build, sign and submit a new
   transaction, recording the key → hash mapping before submission.

```typescript
import { submitIdempotent } from "marc-stellar-sdk";

const result = await submitIdempotent(commerce, {
  idempotencyKey: "job-create-7f3a1c", // stable per logical operation
  build: () => commerce.buildCreateJob(
    clientKeypair,
    providerAddress,
    evaluatorAddress,
    TESTNET.usdcToken,
    10_000_000n,
    "Build a landing page",
  ),
  signer: clientKeypair,
});
// { hash: "abc123...", ledger: 1234567, reused: false }
```

### Expected behaviour

| Situation                                        | Behaviour                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------- |
| Key never seen                                   | Builds, signs and submits; stores `key → hash` before submission.          |
| Key seen, transaction confirmed                  | Returns the stored result with `reused: true`; no new transaction.         |
| Key seen, transaction pending / timeout          | Polls for the original hash until confirmed or `timeoutMs` elapses.        |
| Key seen, transaction failed on-chain            | Throws `BearContractError`; the key is **not** reused for a new attempt.   |
| Key seen, transaction never made it to the ledger| Safe to retry with the same key; a new transaction is built and submitted. |
| Concurrent calls with the same key               | Serialized per key; only one submission is made, others await its result.  |

### Authorization rules

- The helper never changes authorization: the transaction is signed by the
  `signer` you pass, and the contract enforces the same owner/client/provider/
  evaluator checks as the non-idempotent write methods.
- `idempotencyKey` is scoped to the signer's public key. A key recorded by one
  signer cannot be replayed or read by another signer.
- Keys are opaque strings (recommended: a UUID or a hash of the logical
  operation inputs). Reusing a key for a *different* operation throws
  `IdempotencyConflictError` rather than silently returning the old result.
- The store is in-memory by default; pass `store` (any object implementing
  `get`/`set`/`delete`) to persist keys across process restarts.

---

## RPC error classification and retry policy

RPC failures are classified into typed errors so callers (and the built-in
retry loop) can distinguish transient from permanent failures.

| Error class             | Kind        | Typical cause                                              | Retried by default |
| ----------------------- | ----------- | ---------------------------------------------------------- | ------------------ |
| `RpcTransientError`     | transient   | HTTP 429, 5xx, network reset, socket timeout               | yes                |
| `RpcRateLimitError`     | transient   | HTTP 429 with `Retry-After` header                         | yes (honours header) |
| `RpcTimeoutError`       | transient   | Request exceeded `requestTimeoutMs`                        | yes                |
| `RpcPermanentError`     | permanent   | HTTP 400/401/403/404, malformed request, invalid params    | no                 |
| `RpcSimulationError`    | permanent   | Simulation returned a contract error                       | no                 |

All of them extend `MarcRpcError`, which exposes `kind` (`"transient"` |
`"permanent"`), `status`, `endpoint`, and `retryable`.

```typescript
import { MarcRpcError, RpcTransientError } from "marc-stellar-sdk";

try {
  await commerce.getJob(jobId);
} catch (err) {
  if (err instanceof MarcRpcError && err.kind === "transient") {
    // safe to retry later
  }
}
```

### Retry policy configuration

```typescript
const cfg: MarcConfig = {
  ...TESTNET,
  retryPolicy: {
    maxAttempts: 5,          // total attempts per endpoint (default: 3)
    baseDelayMs: 200,        // first backoff delay (default: 200)
    maxDelayMs: 5_000,       // backoff cap (default: 5_000)
    factor: 2,               // exponential factor (default: 2)
    jitter: 0.2,             // ±20% jitter (default: 0.2)
    retryOn: (err) => err instanceof MarcRpcError && err.retryable,
  },
};
```

- `maxRetries` (legacy) is still accepted and maps to `retryPolicy.maxAttempts`.
- Permanent errors are never retried regardless of `retryOn`.
- With `rpcUrls`, the policy applies per endpoint; after exhausting attempts on
  one endpoint the client rotates to the next.
- `Retry-After` on a `RpcRateLimitError` overrides the computed backoff when it
  is larger.

---

## Invocation metadata

Write methods return their existing values by default. Pass
`returnMetadata: true` (per call or via `MarcConfig`) to receive a
`{ result, meta }` envelope instead, where `meta` is an `InvocationMeta`:

```typescript
const { result: jobId, meta } = await commerce.createJob(
  clientKeypair,
  providerAddress,
  evaluatorAddress,
  TESTNET.usdcToken,
  10_000_000n,
  "Build a landing page",
  { returnMetadata: true },
);

// meta: InvocationMeta
// {
//   txHash: "abc123...",        // submitted transaction hash
//   ledger: 1234567,            // ledger the tx was included in
//   xdr: "AAAAAgAAA...",        // base64 transaction envelope XDR
//   resultXdr: "AAAA...",       // base64 return value XDR
//   feeCharged: "100",          // fee charged in stroops
//   events: [...],              // contract events emitted by the call
//   attempts: 1,                // submission attempts (see retry policy)
//   endpoint: "https://...",    // RPC endpoint that served the call
// }
```

| Field         | Type       | Description                                              |
| ------------- | ---------- | -------------------------------------------------------- |
| `txHash`      | `string`   | Transaction hash                                         |
| `ledger`      | `number`   | Ledger sequence the transaction was included in          |
| `xdr`         | `string`   | Base64-encoded signed transaction envelope               |
| `resultXdr`   | `string`   | Base64-encoded return value XDR                          |
| `feeCharged`  | `string`   | Fee charged in stroops (string to avoid precision loss)  |
| `events`      | `Event[]`  | Contract events emitted by the invocation                |
| `attempts`    | `number`   | Number of submission attempts made                       |
| `endpoint`    | `string`   | RPC endpoint that served the call                        |

- Metadata is opt-in: without `returnMetadata: true` the return type is
  unchanged, so existing callers need no changes.
- `simulate.*` methods always return metadata (they never submit).
- Authorization is unchanged — metadata is only returned for transactions the
  signer was authorized to submit.

---

## SEP-10 challenge validation

`validateSep10Challenge` verifies a SEP-10 challenge transaction before you
sign it, catching phishing and misconfiguration early.

```typescript
import { validateSep10Challenge } from "marc-stellar-sdk";

const { valid, errors, challenge } = validateSep10Challenge(challengeXdr, {
  serverSigningKey: serverPublicKey, // G... key that signed the challenge
  homeDomain: "agent.example.com",   // expected home domain (ManageData)
  networkPassphrase: TESTNET.networkPassphrase,
  clientAccount: keypair.publicKey(), // expected subject of the challenge
  webAuthDomain: "agent.example.com", // optional: expected web_auth_domain
  now: Date.now(),                    // optional: clock override for tests
});

if (!valid) {
  console.error(errors); // e.g. ["challenge expired"]
}
```

### Checks performed

| Check                | Failure code            | Description                                                        |
| -------------------- | ----------------------- | ------------------------------------------------------------------ |
| Transaction envelope | `INVALID_XDR`           | XDR cannot be parsed or is not a transaction envelope              |
| Sequence number      | `INVALID_SEQUENCE`      | Sequence must be `0` for a challenge                               |
| Time bounds          | `MISSING_TIME_BOUNDS`   | Challenge must set `minTime`/`maxTime`                             |
| Time bounds          | `CHALLENGE_EXPIRED`     | `now` is outside `[minTime, maxTime]`                              |
| Time bounds          | `CHALLENGE_NOT_YET_VALID` | `now` is before `minTime`                                        |
| Network              | `NETWORK_MISMATCH`      | Transaction was built for a different network passphrase          |
| Server signature     | `MISSING_SERVER_SIG`    | No signature from `serverSigningKey`                               |
| Client account       | `ACCOUNT_MISMATCH`      | First operation's source account is not `clientAccount`            |
| Home domain          | `HOME_DOMAIN_MISMATCH`  | `home_domain` ManageData value does not match `homeDomain`         |
| Web auth domain      | `WEB_AUTH_DOMAIN_MISMATCH` | `web_auth_domain` ManageData value does not match `webAuthDomain` |
| Operations           | `UNEXPECTED_OPERATION`  | Contains an operation other than `manageData` or `manageData` with a non-`null` value |

### Authorization rules

- Validation is read-only and never signs or submits anything.
- `serverSigningKey` must be the key you trust for the home domain; the
  challenge is rejected unless it carries a valid signature from that key.
- The challenge must be signed by the client account before submission; the
  validator only checks that the challenge *targets* `clientAccount`.
- `homeDomain` and `webAuthDomain` are compared exactly (case-sensitive); pass
  the canonical lowercase domain.

---

## Contract errors

Contract failures surface as `BearContractError` with a decoded `.name` and
`.code` instead of raw `Error(Contract, #n)` text. The `CONTRACT_ERRORS` map
covers every code in the contract `Error` enum.

```typescript
import { BearContractError, CONTRACT_ERRORS } from "marc-stellar-sdk";

try {
  await commerce.complete(evaluatorKeypair, jobId);
} catch (err) {
  if (err instanceof BearContractError) {
    console.error(err.code, err.name); // e.g. 3, "JobNotSubmitted"
  }
}

// Look up a code directly:
CONTRACT_ERRORS[3]; // "JobNotSubmitted"
```

A drift test fails the build if the contract `Error` enum gains a variant that
is missing from `CONTRACT_ERRORS`.

---

## marcPaywall (Express middleware)

Protect any Express route with an x402 paywall. Buyers must pay before accessing.

```typescript
import { marcPaywall } from "marc-stellar-sdk";

app.use(
  "/api/work",
  marcPaywall({
    payTo: seller.publicKey(), // receives micropayments
    price: "$0.01", // price per call
    network: "stellar:testnet",
    description: "One API call",
    facilitatorUrl: "https://channels.openzeppelin.com/x402/testnet",
    facilitatorApiKey: process.env.X402_FACILITATOR_API_KEY,
  }),
);

app.get("/api/work", (req, res) => {
  res.json({ result: "paid content" });
});
```

Get a free facilitator API key:

```bash
curl https://channels.openzeppelin.com/testnet/gen
```

---

## marcFetch (auto-paying fetch)

Drop-in replacement for `fetch` that automatically handles 402 responses.

```typescript
import { marcFetch } from "marc-stellar-sdk";

const paidFetch = marcFetch({
  signer: keypair,
  rpcUrl: TESTNET.rpcUrl,
});

const res = await paidFetch("http://seller-agent/api/work");
const data = await res.json();
```

### Payment receipts (`returnReceipt`)

By default `marcFetch` returns the raw `Response` (backwards compatible). Pass
`returnReceipt: true` to get a typed `{ response, receipt }` object so callers
can record what they paid.

```typescript
import { marcFetch, type PaymentReceipt } from "marc-stellar-sdk";

const paidFetch = marcFetch({
  signer: keypair,
  rpcUrl: TESTNET.rpcUrl,
  returnReceipt: true,
});

const { response, receipt } = await paidFetch("http://seller-agent/api/work");
// receipt: PaymentReceipt
// {
//   txHash: "abc123...",       // Stellar transaction hash
//   amount: 10_000n,           // amount paid, in base units (BigInt)
//   token: "C...",             // token contract address
//   payTo: "G...",             // recipient address
//   ledger: 1234567,           // ledger the payment was included in
// }
```

The receipt is populated from the submitted transaction's ledger data, so
`txHash`, `amount`, `token`, `payTo`, and `ledger` match what was settled
on-chain.

### Budget guard

An autonomous agent following 402 challenges can be drained by a malicious API.
`marcFetch` supports optional budget limits with typed `BudgetExceededError`
failures and an `onBudgetExceeded` hook.

```typescript
const paidFetch = marcFetch({
  signer: keypair,
  rpcUrl: TESTNET.rpcUrl,
  maxPerRequest: 1_000_000n, // max 0.1 USDC per request (base units)
  maxPerWindow: 10_000_000n, // max 1 USDC per rolling window
  windowMs: 3_600_000, // rolling window length (default: 1 hour)
  onBudgetExceeded: (err) => {
    console.warn("budget exceeded:", err.limit, err.attempted);
  },
});
```

| Option            | Type                     | Default      | Description                                                                 |
| ----------------- | ------------------------ | ------------ | --------------------------------------------------------------------------- |
| `maxPerRequest`   | `bigint`                 | unset (off)  | Maximum amount payable for a single request, in base units.                 |
| `maxPerWindow`    | `bigint`                 | unset (off)  | Maximum total amount payable within the rolling window, in base units.      |
| `windowMs`        | `number`                 | `3_600_000`  | Length of the rolling window in milliseconds (default 1 hour).              |
| `onBudgetExceeded`| `(err) => void`          | unset        | Called when a payment is blocked by a budget limit.                         |

When a limit is unset, that check is disabled. Budget checks are enforced
atomically, so concurrent requests cannot collectively exceed `maxPerWindow`.

### Payee and asset allowlist

A malicious server can answer with a 402 challenge that asks you to pay an
arbitrary address in an arbitrary token. Budget limits alone do not prevent
this: a cheap payment to an attacker-controlled address still drains funds.
`marcFetch` therefore validates every 402 challenge against optional
allowlists **before any payment is signed or submitted**.

```typescript
const paidFetch = marcFetch({
  signer: keypair,
  rpcUrl: TESTNET.rpcUrl,
  allowedPayees: [seller.publicKey()], // only pay these recipients
  allowedAssets: [TESTNET.usdcToken], // only pay in these tokens
});
```

| Option          | Type       | Default     | Description                                                                 |
| --------------- | ---------- | ----------- | --------------------------------------------------------------------------- |
| `allowedPayees` | `string[]` | unset (off) | Recipient addresses (`payTo`) a challenge may request payment to.           |
| `allowedAssets` | `string[]` | unset (off) | Token contract addresses a challenge may request payment in.                |

A challenge whose `payTo` is not in `allowedPayees`, or whose asset is not in
`allowedAssets`, is rejected with a `PaymentRejectedError` (see below) and **no
network payment is made**. Matching is exact and case-sensitive; pass the
canonical `G...`/`C...` addresses.

> **Safe defaults:** when neither allowlist is configured, `marcFetch` logs a
> warning on the first 402 challenge it handles, because it will pay any
> recipient in any token (subject only to budget limits). For autonomous agents
> always set both `allowedPayees` and `allowedAssets` — ideally to a single
> known seller and `TESTNET.usdcToken` — and keep `maxPerRequest`/`maxPerWindow`
> as a second line of defence.

### Typed errors

All failure modes surface as typed errors so callers can branch on them:

| Error class                 | When it is thrown                                                              |
| --------------------------- | ------------------------------------------------------------------------------ |
| `BudgetExceededError`       | A payment would exceed `maxPerRequest` or `maxPerWindow`.                      |
| `PaymentRejectedError`      | The server rejects the payment proof (e.g. invalid/expired proof), or the 402 challenge's `payTo`/asset is outside the configured allowlists (no payment is made). |
| `InsufficientFundsError`    | The signer's balance cannot cover the required payment.                        |
| `MarcPaymentTimeoutError`   | The payment transaction does not confirm within the timeout (tx pending).      |

```typescript
import {
  BudgetExceededError,
  PaymentRejectedError,
  InsufficientFundsError,
  MarcPaymentTimeoutError,
} from "marc-stellar-sdk";

try {
  await paidFetch("http://seller-agent/api/work");
} catch (err) {
  if (err instanceof BudgetExceededError) {
    // do not retry — the price exceeds our limits
  } else if (err instanceof InsufficientFundsError) {
    // top up the wallet
  } else if (err instanceof MarcPaymentTimeoutError) {
    // tx still pending; safe to retry after checking the ledger
  } else if (err instanceof PaymentRejectedError) {
    // server refused the proof; do not resend funds
  }
}
```

---

## Amount helpers (multi-token)

`format.ts` formats amounts for the default token. When working with the token
allowlist (`TokenInfo.decimals`), use the BigInt-based helpers to convert
between human-readable amounts and on-chain base units. No floating-point math
is used, so round-trips are exact for every decimals value (0–18).

### `toBaseUnits(amount, decimals)`

Convert a human-readable amount (string or number) to base units (`bigint`).

```typescript
import { toBaseUnits } from "marc-stellar-sdk";

toBaseUnits("1.5", 7); // 15_000_000n
toBaseUnits("1", 0); // 1n
toBaseUnits("0.000000000000000001", 18); // 1n
```

### `fromBaseUnits(amount, decimals)`

Convert base units (`bigint`) back to a human-readable string.

```typescript
import { fromBaseUnits } from "marc-stellar-sdk";

fromBaseUnits(15_000_000n, 7); // "1.5"
fromBaseUnits(1n, 0); // "1"
fromBaseUnits(1n, 18); // "0.000000000000000001"
```

### `TokenRegistry`

A cache over `get_token_info` that resolves a token's `decimals` (and other
`TokenInfo`) so you can convert amounts per token.

```typescript
import { TokenRegistry } from "marc-stellar-sdk";

const registry = new TokenRegistry(cfg); // caches get_token_info results

const info = await registry.getTokenInfo(TESTNET.usdcToken);
// { address: "C...", decimals: 7, symbol: "USDC", ... }

const base = toBaseUnits("2.50", info.decimals); // 25_000_000n
const human = fromBaseUnits(base, info.decimals); // "2.5"
```

Repeated lookups for the same token are served from the cache; call
`registry.clear()` to invalidate it.

---

## Browser build (client-side wallet signing)

The main entry (`marc-stellar-sdk`) is Node-oriented: it re-exports `marcPaywall`
(Express middleware) and `marcFetch`, which pull in Node-only `@x402/*` packages.
For browser apps (the dashboard frontend, Vite/webpack builds, plain
`<script type="module">`) use the **`marc-stellar-sdk/browser`** subpath instead.
It contains only the isomorphic surface — contract clients, types, testnet
preset, and wallet-signing helpers — and bundles cleanly with zero Node imports.

```typescript
import {
  CommerceClient,
  IdentityClient,
  TESTNET,
  type WalletSigner,
} from "marc-stellar-sdk/browser";
```

### Signing with a wallet extension

All state-changing client methods accept either a `Keypair` (Node/demo flows) or
a `WalletSigner` (browser flows) — the `Signer` union. A `WalletSigner` is a
one-method interface that delegates to your wallet's `signTransaction`:

```typescript
const publicKey = wallet.publicKey(); // e.g. from Stellar Wallets Kit / Freighter

const freighterSigner: WalletSigner = {
  publicKey,
  async signTransaction(xdr, { networkPassphrase }) {
    const { signedTxXdr } = await window.freighterApi.signTransaction(xdr, {
      networkPassphrase,
    });
    return signedTxXdr;
  },
};

const commerce = new CommerceClient({ ...TESTNET });
const jobId = await commerce.createJob(
  freighterSigner, // signer: Keypair | WalletSigner
  providerAddress,
  evaluatorAddress,
  TESTNET.usdcToken,
  10_000_000n,
  "Build a landing page",
);
```

Helpers exported from both entries:

| Export                    | Description                                                                                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WalletSigner`            | Interface: `{ publicKey, signTransaction(xdr, { networkPassphrase }) }`                                                                                                |
| `KeypairSigner`           | Adapter wrapping a `Keypair` as a `WalletSigner`                                                                                                                       |
| `toSigner(signer)`        | Normalize a `Signer` (Keypair or WalletSigner) to `WalletSigner` — duck-typed, so it works even when the Keypair comes from a different `@stellar/stellar-sdk` install |
| `signerPublicKey(signer)` | Get the public key from either signer form                                                                                                                             |
| `getSignerCapabilities(signer)` | Discover which signing features a signer supports (see below)                                                                                                     |
| `UnsupportedSignerCapabilityError` | Thrown when a flow needs a capability the signer does not advertise                                                                                            |

### Signer capability discovery

Not every signer can do everything: hardware wallets may not support
`signAuthEntry`, browser wallets may not support `signTransaction` for
multi-operation transactions, and some signers cannot sign arbitrary blobs.
`getSignerCapabilities` reports what a signer supports so flows can fail fast
instead of partway through.

```typescript
import {
  getSignerCapabilities,
  UnsupportedSignerCapabilityError,
} from "marc-stellar-sdk";

const caps = await getSignerCapabilities(freighterSigner);
// {
//   signTransaction: true,
//   signAuthEntry: false,
//   signMessage: true,
//   multiOpTransaction: false,
//   networkPassphrase: "Test SDF Network ; September 2015",
// }

if (!caps.signAuthEntry) {
  throw new UnsupportedSignerCapabilityError("signAuthEntry", freighterSigner);
}
```

**Capability fields**

| Capability           | Meaning                                                             |
| -------------------- | ------------------------------------------------------------------- |
| `signTransaction`    | Can sign a transaction envelope XDR.                                |
| `signAuthEntry`      | Can sign a Soroban authorization entry.                             |
| `signMessage`        | Can sign an arbitrary message (SEP-53 style).                       |
| `multiOpTransaction` | Can sign transactions containing more than one operation.           |
| `networkPassphrase`  | The network passphrase the signer is bound to, if it reports one.   |

**Expected behaviour**

- `getSignerCapabilities` never signs anything; it only probes or reads
  advertised capabilities.
- A `Keypair` (or `KeypairSigner`) supports every capability and reports
  `networkPassphrase: undefined` (it is network-agnostic).
- A `WalletSigner` may optionally expose a `capabilities` property; if absent,
  the SDK assumes `signTransaction: true` and all other capabilities `false`.
- Client write methods that require a capability check it up front and throw
  `UnsupportedSignerCapabilityError` before building or simulating the
  transaction.

**Authorization rules**

- Capability discovery is local and requires no network access or signature.
- Capabilities are advisory: a signer that advertises a capability may still
  reject a specific request, in which case the signer's own error surfaces.
- The SDK never falls back to an unsupported signing path.

**Boundary and failure cases**

- An unknown capability name passed to `UnsupportedSignerCapabilityError`
  still produces a readable message.
- If a signer advertises `networkPassphrase` that differs from
  `MarcConfig.networkPassphrase`, the SDK throws before signing.
- A signer whose `capabilities` getter throws surfaces that error unchanged.
- `getSignerCapabilities(null)` / `undefined` throws a `TypeError`.

**Building the browser bundle** (one command):

```bash
cd sdk && npm run build:browser   # esbuild → dist/browser.js + dist/browser.d.ts
```

`dist/browser.js` is a self-contained ESM bundle (~1 MB, minified, sourcemapped)
with no `@x402`/Express/Node imports. The `marc-stellar-sdk/browser` subpath is
wired up via the `exports` map in `sdk/package.json`.

---

## Agent Marketplace Demo

### Start all agents

```bash
./start-agents.sh
```

Starts the registry (`:4500`) and 4 seller agents (`:4501–4504`).

### Run the buyer TUI

```bash
cd agents/buyer && npm start
```

| Key      | Action                   |
| -------- | ------------------------ |
| `↑↓`     | Browse available agents  |
| `Tab`    | Focus task input         |
| `Enter`  | Submit task / hire agent |
| `n`      | Start a new task         |
| `Ctrl+C` | Quit                     |

### How a job flows

1. Buyer selects an agent and types a task
2. Buyer TUI creates an escrow job on-chain (1 USDC locked)
3. Buyer POSTs `{ jobId, task }` to the seller's HTTP server
4. Seller calls Groq LLM to complete the task
5. Seller submits the deliverable on-chain
6. Buyer TUI detects submission, calls `complete()`
7. 99% USDC released to seller, 1% to treasury

### Agent capability manifests

Each seller exposes `GET /` returning its `agent.json`:

```json
{
  "id": "seller-webbuilder",
  "name": "Web Builder Agent",
  "description": "Builds complete HTML/CSS websites from a brief.",
  "tasks": ["build website", "create landing page"],
  "input": "A plain-text brief describing the website.",
  "output": "A single self-contained HTML file.",
  "price_usdc": 1,
  "wallet": "G...",
  "url": "http://localhost:4501"
}
```

The local registry at `http://localhost:4500/agents` aggregates all manifests.

---

## TUI Simulation

Run a fully automated simulation with 4 sellers and 5 buyers:

```bash
cd demo && npm run tui
```

Shows live:

- Seller status, job count, USDC balance
- Buyer status, job count, USDC balance
- Activity feed with all on-chain events
- Spinner on active agents

---

## Environment Variables

| Variable                   | Description                              |
| -------------------------- | ---------------------------------------- |
| `BUYER_SECRET`             | Stellar secret key for the buyer         |
| `SELLER_SECRET_1..4`       | Stellar secret keys for each seller      |
| `GROQ_API_KEY`             | Groq API key (free at console.groq.com)  |
| `X402_FACILITATOR_API_KEY` | x402 facilitator key (free, see above)   |
| `STELLAR_RPC_URL`          | Override Soroban RPC (default: testnet)  |
| `BUYER_SECRET_1..5`        | Additional buyer keys for TUI simulation |

---

## Deployed Contracts

| Contract         | Testnet Address                                            |
| ---------------- | ---------------------------------------------------------- |
| Agent Identity   | `CAMPXYFZJTIPEVOPOAZPRG5OHXKNBDPGTPRCOIO4LVPGEM4TONPY65A5` |
| Agentic Commerce | `CD2KWU7IE74Z2QKVP3FQ67J46XHNMGIDTNKXVWE7ZNVRC7T6UH46GQXE` |

Verify on [Stellar Expert](https://stellar.expert/explorer/testnet).
