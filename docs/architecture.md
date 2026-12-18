# Bear Protocol — Architecture

Bear Protocol is a 3-layer commerce stack that gives AI agents on-chain identity, escrow-based job markets, and per-call micropayments — all built on Stellar/Soroban.

---

## Table of Contents

1. [System Overview](#system-overview)
2. [Layer Breakdown](#layer-breakdown)
3. [Contract Interactions](#contract-interactions)
4. [Agent Communication Flow](#agent-communication-flow)
5. [Dashboard Request Flow](#dashboard-request-flow-freighter-vs-server-keypair)
6. [x402 Micropayment Lifecycle](#x402-micropayment-lifecycle)
7. [Payment Channels](#payment-channels)
8. [Layer Sequence Diagrams](#layer-sequence-diagrams)
9. [Dependency Graph](#dependency-graph)
10. [Data Model](#data-model)
11. [Capability Tag Taxonomy](#capability-tag-taxonomy)
12. [Dashboard Security Headers (CSP)](#dashboard-security-headers-csp)

---

## System Overview

```mermaid
graph TD
    subgraph Layer3["Layer 3 — Micropayments (x402)"]
        MF[marcFetch]
        MP[marcPaywall middleware]
    end

    subgraph Layer2["Layer 2 — Agentic Commerce"]
        AC[agentic-commerce contract\nERC-8183]
    end

    subgraph Layer1["Layer 1 — Agent Identity"]
        AI[agent-identity contract\nERC-8004]
    end

    MF -->|HTTP 402 auto-pay| MP
    MP -->|verify payment| AC
    AC -->|lookup provider| AI
```

---

## Layer Breakdown

```mermaid
block-beta
  columns 3

  block:identity["Layer 1 — Identity"]:1
    id1["agent-identity\nSoroban contract"]
    id2["ERC-8004 compliant"]
    id3["On-chain registry\naddress → agentId"]
  end

  block:commerce["Layer 2 — Commerce"]:1
    c1["agentic-commerce\nSoroban contract"]
    c2["ERC-8183 compliant"]
    c3["Escrow lifecycle\nlock → submit → complete/cancel"]
  end

  block:micropay["Layer 3 — Micropayments"]:1
    m1["marc-stellar-sdk\nTypeScript"]
    m2["x402 / HTTP 402"]
    m3["Per-API-call payments\nno pre-approval"]
  end

  identity --> commerce
  commerce --> micropay
```

---

## Contract Interactions

High-value jobs can be configured to require M-of-N evaluator approval. The
admin sets a token-smallest-unit threshold; ordinary `create_job` calls above
it are rejected, while `create_job_multi_eval` stores up to five evaluators
and an approval threshold. `approve_job` records each evaluator once and
releases escrow automatically when quorum is reached. Job quorum data is kept
separate from the existing `Job` record to preserve its stored XDR layout.

```mermaid
sequenceDiagram
    participant Buyer as Buyer Agent
    participant Identity as agent-identity<br/>contract
    participant Commerce as agentic-commerce<br/>contract
    participant Token as MUSD Token<br/>(SAC)
    participant Seller as Seller Agent

    Buyer->>Identity: register(address, uri)
    Identity-->>Buyer: agentId

    Seller->>Identity: register(address, uri)
    Identity-->>Seller: agentId

    Buyer->>Identity: agentOf(sellerAddress)
    Identity-->>Buyer: agentId (validates seller is registered)

    Buyer->>Token: approve(commerce, budget)
    Buyer->>Commerce: create_job(provider, evaluator, token, budget, desc)
    Commerce->>Token: transfer(buyer → escrow)
    Commerce-->>Buyer: jobId

    Seller->>Commerce: submit(jobId, deliverableUri)
    Commerce-->>Seller: ok

    Buyer->>Commerce: complete(jobId)
    Commerce->>Token: transfer(escrow → seller 99%)
    Commerce->>Token: transfer(escrow → treasury 1%)
```

---

## Agent Communication Flow

```mermaid
graph LR
    subgraph Agents
        B[Buyer Agent]
        Registry[Agent Registry<br/>port 4500]
        S1[Seller: WebBuilder<br/>port 4501]
        S2[Seller: Copywriter<br/>port 4502]
        S3[Seller: Researcher<br/>port 4503]
        S4[Seller: Namer<br/>port 4504]
    end

    subgraph Dashboard
        DS[Dashboard Server<br/>port 3000]
    end

    subgraph Stellar
        RPC[Soroban RPC]
        IC[agent-identity]
        CC[agentic-commerce]
    end

    B -->|GET /agents| Registry
    Registry --> S1 & S2 & S3 & S4
    B -->|POST /api/work<br/>HTTP 402| S1
    S1 -->|marcPaywall verify| RPC

    DS -->|read state| RPC
    RPC --> IC & CC
    DS -->|build unsigned XDR| B
```

---

## Dashboard Request Flow (Freighter vs Server-keypair)

```mermaid
flowchart TD
    Client([Browser / Client])
    DS[Dashboard Server]
    Freighter[Freighter Wallet]
    RPC[Soroban RPC]

    Client -->|POST /api/build/createJob<br/>publicKey| DS
    DS -->|agentOf provider| RPC
    RPC -->|agentId or null| DS
    DS -->|null → 400 error| Client
    DS -->|unsigned XDR| Client
    Client -->|sign XDR| Freighter
    Freighter -->|signedXDR| Client
    Client -->|POST /api/submit<br/>signedXDR| DS
    DS -->|sendTransaction| RPC
    RPC -->|tx hash| DS
    DS -->|hash + returnValue| Client
```

---

## x402 Micropayment Lifecycle

```mermaid
sequenceDiagram
    participant Client as marcFetch<br/>(Buyer Agent)
    participant Server as Seller API<br/>(marcPaywall)
    participant Facilitator as @x402/stellar<br/>Facilitator
    participant Stellar as Stellar Network

    Client->>Server: POST /api/work (no payment header)
    Server-->>Client: 402 Payment Required<br/>{ price, token, payTo, network }

    Client->>Client: build & sign payment XDR

    Client->>Facilitator: verify payment intent
    Facilitator->>Stellar: check balance & validity
    Stellar-->>Facilitator: ok
    Facilitator-->>Client: payment token

    Client->>Server: POST /api/work<br/>X-PAYMENT: <token>
    Server->>Facilitator: settle(token)
    Facilitator->>Stellar: submit payment tx
    Stellar-->>Facilitator: confirmed
    Facilitator-->>Server: settled
    Server-->>Client: 200 OK + response body
```

### HTTP 402 Challenge / Resolution Handshake

A detailed view of the full HTTP-level exchange between the client and server during an x402 micropayment, including the challenge/response cycle and on-chain settlement:

```mermaid
sequenceDiagram
    participant Client as Client<br/>(marcFetch)
    participant Server as Server<br/>(marcPaywall)
    participant Facilitator as Facilitator<br/>(@x402/stellar)
    participant Stellar as Stellar Network

    Client->>Server: HTTP POST /api/resource<br/>(no payment header)
    Server-->>Client: 402 Payment Required<br/>WWW-Authenticate: x402<br/>{ price, token, payTo, network }

    Note over Client: Parse payment requirements<br/>price · token · payTo · network

    Client->>Client: Build Stellar payment transaction<br/>Sign transaction → XDR envelope

    Client->>Server: HTTP POST /api/resource<br/>X-PAYMENT: <signed XDR>
    Server->>Facilitator: verify(signedXDR, paymentRequirements)
    Facilitator->>Stellar: Submit payment transaction
    Stellar-->>Facilitator: Transaction confirmed (ledger close)
    Facilitator-->>Server: Settlement confirmation (txHash)
    Server-->>Client: 200 OK<br/>{ response body }
```

---

## Payment Channels

High-frequency one-way micropayments use an escrowed Soroban payment channel.
The payer opens a channel with a fixed token deposit and an Ed25519 public key
dedicated to voucher signing. Each API payment is a cumulative voucher signed
off-chain over the domain-separated payload `BEAR_CHANNEL_V1 || channel_id ||
amount || nonce`, encoded as big-endian integers. The SDK's
`PaymentChannelSession.createVoucher()` returns these signatures locally; it
does not submit a Stellar transaction per request.

```mermaid
sequenceDiagram
  participant Payer
  participant Provider
  participant Contract as agentic-commerce

  Payer->>Contract: open_channel(provider, deposit, voucher key)
  Contract-->>Payer: channel_id
  loop Each API call
    Payer->>Payer: sign cumulative amount + increasing nonce
    Payer-->>Provider: signed voucher (off-chain)
  end
  Provider->>Contract: close_channel(highest voucher, signature)
  Note over Contract: 24-hour challenge period
  Payer->>Contract: close_channel(newer voucher, signature) (optional)
  Provider->>Contract: force_close(channel_id) after challenge period
  Contract->>Provider: pay accepted voucher amount
  Contract->>Payer: refund unused deposit
```

The contract verifies vouchers against the payer-selected key and accepts only
non-decreasing amounts with strictly increasing nonces. Either participant
can submit a fresher voucher during the 24-hour challenge window and either
can finalize after it; settlement pays the provider the latest accepted
amount and returns the unused deposit to the payer. If no voucher is submitted,
the payer can reclaim the full deposit after the same timeout.

### Voucher Signer Rotation

A payer may rotate the Ed25519 key used to sign channel vouchers without
closing the channel. `rotate_channel_key` (or the equivalent rotation entry
point) takes the channel id, the new voucher public key, and a nonce
checkpoint, and is authorized **only** by the channel's `payer` address; any
other caller — including the provider and the contract admin — is rejected.

Rotation is replay-safe and monotonic:

- The new key is stored together with a **nonce checkpoint** equal to the
  highest nonce already accepted for the channel. Vouchers signed by the old
  key with a nonce at or below the checkpoint are permanently rejected, so a
  previously issued voucher cannot be replayed after rotation.
- The checkpoint can never move backwards: a rotation request whose checkpoint
  is lower than the channel's current highest accepted nonce is rejected.
- Vouchers signed by the new key are accepted only for nonces strictly greater
  than the checkpoint, and the usual strictly-increasing-nonce rule continues
  to apply across rotations.
- Rotation is rejected once a close has been initiated or the channel is no
  longer active (expired, closed, or past its maximum lifetime), since the
  challenge window is already settling against a fixed key and deposit.
- The cumulative accepted voucher amount is preserved across rotation; only
  the signing key and nonce checkpoint change.

### Settlement Preview

`preview_channel_settlement` (read-only) exposes settlement eligibility and the
remaining channel balance without mutating state or transferring tokens. It
returns whether the channel can currently be settled (active, expired, or in
its challenge window, and whether the caller-supplied voucher, if any, would be
accepted), the latest accepted voucher amount, and the remaining balance
(`deposit - accepted amount`) that would be refunded to the payer.

The preview is a pure view: it performs **no authorization checks** beyond
reading public channel state, accepts any caller, and never writes storage or
emits events. It is intended for dashboards, SDKs, and providers deciding
whether to submit a voucher or wait for the challenge period to elapse.
=======

### Active Channel Top-Ups

A payer may add funds to an open channel without closing it. `top_up_channel`
transfers additional tokens of the channel's original token into escrow and
increases the channel's deposit. Top-ups deliberately do **not** reset the
channel nonce, the highest accepted voucher amount, or any settlement history:
vouchers already issued remain valid, and the provider's cumulative claim is
unchanged. Only the payer (the channel's `payer` address) may top up, and the
channel must still be active (not closed, not expired, and not past its
maximum lifetime). Top-ups are rejected once a close has been initiated, since
the challenge window is already settling a fixed deposit. The amount must be
strictly positive and must not push the total deposit above the configured
maximum deposit cap.

### Channel Lifetime and Deposit Caps

The contract admin configures two global bounds that apply to every newly
opened channel:

- **Maximum lifetime** — `open_channel` rejects any requested expiry further
  in the future than `max_channel_lifetime` seconds from the current ledger
  timestamp. Channels that reach their expiry can no longer accept vouchers or
  top-ups and may be finalized by either participant.
- **Maximum deposit** — `open_channel` (and `top_up_channel`) reject deposits
  that would exceed `max_channel_deposit` in the channel token's smallest
  unit.

Both limits are set through admin-only setters and are validated to be
non-zero. Existing channels are unaffected by later changes to the limits;
the bounds are enforced at open time and on each top-up. Authorization for
these setters is restricted to the contract admin, matching the other
protocol-wide configuration calls.

### Cross-Token Escrow Accounting

Escrow is tracked per token, never as a single aggregate balance. Every path
that moves funds — `create_job`, `create_job_multi_eval`, `complete`,
`cancel`, `approve_job`, channel `open_channel`, `top_up_channel`,
`close_channel`, and `force_close` — updates a per-token liability counter
alongside the actual token transfer. The invariant is that, for each token,
the contract's on-chain balance is always greater than or equal to the sum of
all outstanding liabilities for that token (job escrows plus channel
deposits). Property tests exercise arbitrary sequences of operations across
multiple tokens to confirm that no path can credit one token's liability from
another token's balance, and that refunds and payouts never exceed the
liabilities recorded for the token being transferred.

#### Per-Token Liability Totals

The contract maintains two per-token outstanding liability counters:

- **Job escrow liability** — the sum of budgets locked in open jobs for a
  given token, incremented on `create_job` / `create_job_multi_eval` and
  decremented when the job is completed, cancelled, or approved to quorum.
- **Channel deposit liability** — the sum of deposits held in active payment
  channels for a given token, incremented on `open_channel` and
  `top_up_channel` and decremented on `close_channel` / `force_close` as the
  deposit is paid out and refunded.

Both counters are exposed through a read-only getter (e.g.
`get_token_liability(token)`) returning the job total, the channel total, and
their sum. The getter is a pure view: it requires **no authorization**, accepts
any caller, and never mutates state. Counters are keyed by token address, so
liabilities for one token can never be satisfied from another token's balance,
and a token with no recorded activity reports zero totals. Counters are
decremented by exactly the amount transferred out on each settlement path, so
they can never underflow or drift from the actual escrowed funds.
=======

## Job Metadata Visibility Hints

Jobs carry an optional `metadata_visibility` hint that tells off-chain indexers
and dashboards how the job's free-form metadata URI should be treated. The hint
is advisory only: it does not encrypt anything and does not change what is
stored on-chain.

- `Public` (default) — metadata may be displayed and indexed freely.
- `Unlisted` — metadata should not be surfaced in public listings, though it
  remains readable by anyone who knows the URI.
- `Private` — metadata is intended for the job's participants only; indexers
  should not cache or display it.

Regardless of the hint, the following job fields are **always public on-chain
data** and are readable by any caller: job id, buyer, provider, evaluator(s),
token address, budget, status, timestamps, and the metadata URI itself. The
visibility hint is set by the buyer at job creation and can only be changed by
the buyer while the job is still open; it is never interpreted by the contract
for authorization decisions.

## Layer Sequence Diagrams

End-to-end sequence diagrams for each of the three protocol layers, showing how the Buyer, Seller, Soroban smart contracts, and x402 Facilitators interact.

### Layer 1: Identity Registration & Deregistration

```mermaid
sequenceDiagram
    autonumber
    participant Agent as Agent<br/>(Buyer / Seller)
    participant Identity as agent-identity<br/>contract
    participant RPC as Soroban RPC

    Note over Agent,RPC: Registration
    Agent->>RPC: simulateTransaction(register(owner, uri))
    RPC-->>Agent: simulation result (footprint, fees)
    Agent->>Agent: sign transaction envelope
    Agent->>RPC: sendTransaction(signed register)
    RPC->>Identity: register(owner, uri)
    Identity->>Identity: assert owner not already registered
    Identity->>Identity: store address → agentId, uri, active = true
    Identity-->>RPC: agentId
    RPC-->>Agent: tx hash + agentId

    Note over Agent,RPC: Lookup
    Agent->>RPC: simulateTransaction(agentOf(address))
    RPC->>Identity: agentOf(address)
    Identity-->>RPC: agentId or null
    RPC-->>Agent: agentId or null

    Note over Agent,RPC: Deregistration
    Agent->>RPC: sendTransaction(deregister(owner))
    RPC->>Identity: deregister(owner)
    Identity->>Identity: assert caller == owner
    Identity->>Identity: set active = false
    Identity-->>RPC: ok
    RPC-->>Agent: tx hash
```

### Layer 2: Job Escrow Lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant Buyer as Buyer Agent<br/>(client)
    participant Commerce as agentic-commerce<br/>contract
    participant Token as MUSD Token<br/>(SAC)
    participant Seller as Seller Agent<br/>(provider)
    participant Evaluator as Evaluator

    Note over Buyer,Eva

/* … truncated 6016 chars — edit only what you need near the top … */

---

## Dashboard Security Headers (CSP)

The dashboard server (`dashboard/server.ts`) applies security headers via [Helmet.js](https://helmetjs.github.io/) to mitigate XSS, clickjacking, and MIME-sniffing attacks. The Content Security Policy is intentionally minimal and only whitelists the origins the dashboard actually needs.

```typescript
import helmet from 'helmet'

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'", "https://soroban-testnet.stellar.org"],
      imgSrc: ["'self'", "data:"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      frameAncestors: ["'none'"],
    }
  }
}))
```

### Directive Rationale

| Directive | Value | Reason |
| --- | --- | --- |
| `default-src` | `'self'` | Deny-by-default fallback for any directive not explicitly set. |
| `script-src` | `'self'` | Only same-origin scripts may execute; blocks inline and third-party script injection. |
| `connect-src` | `'self'`, `https://soroban-testnet.stellar.org` | Allows the dashboard to reach the Stellar Soroban RPC endpoint for state reads and transaction submission. |
| `img-src` | `'self'`, `data:` | Same-origin images plus inline `data:` URIs used by the UI. |
| `style-src` | `'self'`, `'unsafe-inline'`, `https://fonts.googleapis.com` | Same-origin styles, inline styles required by the UI, and Google Fonts stylesheets. |
| `font-src` | `'self'`, `https://fonts.gstatic.com` | Google Fonts webfont files. |
| `frame-ancestors` | `'none'` | Prevents the dashboard from being embedded in any frame (clickjacking protection). |

### Additional Headers

Helmet also sets the following headers by default, satisfying the remaining acceptance criteria:

- `X-Frame-Options: DENY` — legacy clickjacking protection for browsers that do not support `frame-ancestors`.
- `X-Content-Type-Options: nosniff` — prevents MIME-type sniffing.
- `Referrer-Policy: strict-origin-when-cross-origin` — limits referrer leakage to cross-origin requests.

### Updating the Policy

When adding a new external dependency (e.g. a new RPC endpoint or CDN), add its origin to the relevant directive in `dashboard/server.ts` and update the table above. Keep the policy as tight as possible — prefer `'self'` over wildcards and avoid `'unsafe-inline'`/`'unsafe-eval'` unless strictly required.
