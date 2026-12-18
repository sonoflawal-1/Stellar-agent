# Contracts

Soroban crates: `agent-identity`, `agentic-commerce`.

## Evaluator quorum recovery

The client and provider must both authorize `replace_evaluator` in the same
invocation. This works for funded, submitted, and disputed multi-evaluator
jobs. The replacement must be a different address from the provider and all
current evaluators. It inherits the former evaluator's weight, and any approval
from the former evaluator is removed. The replacement can then approve the job
with that weight. The quorum threshold and escrow balance stay the same.

A job can have at most five evaluators or twenty milestones. Weighted quorums
require one positive weight per evaluator and a reachable threshold. The sum
of evaluator weights must fit in a `u32`.

## Payment-channel top-ups

A payer may top up an active payment channel at any time by calling
`top_up_channel`. The top-up only increases the channel's deposit; it never
resets the channel nonce, the settled amount, or the settlement history, so
previously signed vouchers remain valid against the same nonce sequence.

Authorization rules:

- Only the channel's payer may authorize a top-up. The provider cannot top up
  a channel on the payer's behalf, and any other address is rejected.
- The channel must be active (not closed or expired). Top-ups to a closed or
  expired channel fail.
- The top-up amount must be strictly positive; a zero amount is rejected.
- The resulting deposit must respect the configured maximum deposit limit
  (see below); a top-up that would exceed it fails.

## Channel lifetime and deposit limits

The contract stores a configurable maximum channel lifetime and a configurable
maximum deposit, both applied to newly created channels. Only the contract
admin may update these limits, via the admin-only setters; any other
authorizer is rejected. Limits are validated on update (a zero lifetime or
zero deposit cap is rejected).

When a channel is created, its expiry must fall within the maximum lifetime
and its deposit must not exceed the maximum deposit. Boundary values (exactly
the maximum lifetime and exactly the maximum deposit) are accepted; values
one unit beyond either limit are rejected. Channels created before a limit
change keep their original terms.

## Job metadata visibility hints

Jobs may carry optional visibility hints for off-chain metadata. A hint is
advisory only: it signals the intended audience of metadata stored off-chain
and never restricts or grants access to on-chain state.

All on-chain job data — parties, amounts, milestones, evaluator weights,
approvals, and settlement state — is public and readable by anyone regardless
of any visibility hint. Hints are set by the job's client at creation (or by
the client while the job is still open) and are not authorization controls;
contract authorization checks never consult them.

## Cross-token escrow accounting

Escrow liabilities are tracked independently per token. For every token, the
contract's recorded liability equals the sum of all outstanding escrowed
amounts for that token across every escrow path (job funding, milestone
escrow, dispute resolution, and refunds). Operations on one token never
change the recorded liability of another token, and no path may release more
of a token than is currently owed for it.

Property tests exercise these invariants across all escrow paths, including
boundary cases (full release, full refund, partial milestone settlement) and
failure cases (over-release, cross-token withdrawal, and settlement of an
already-settled escrow), asserting that per-token liabilities remain
consistent after every step.

## Build & test

```bash
rustup target add wasm32v1-none
stellar contract build --optimize
cargo test -p agent-identity -p agentic-commerce
```

## Boundary gas measurements

The `local_wasm_operations` entries in `.gas-baseline.json` record Soroban
host measurements for the five-evaluator and twenty-milestone fixtures. To
reproduce them from the repository root, build the release Wasm and run the
boundary test against it:

```bash
cargo build --release -p agentic-commerce --target wasm32v1-none
COMMERCE_TEST_WASM="$PWD/target/wasm32v1-none/release/agentic_commerce.wasm" \
  cargo test -p agentic-commerce --test evaluator_quorum creation_caps_and_gas_at_the_boundary -- --nocapture
```

The RPC gas check uses the `operations` entries, which come from deployed
contract simulations.

## Mock RPC

Unit tests use `soroban_sdk::Env::default()` with `mock_all_auths()` — no live RPC required. Integration tests may use local standalone via `docker compose up stellar init`.