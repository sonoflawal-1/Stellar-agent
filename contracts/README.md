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

Per-token liability totals are exposed through a read-only getter that returns
the outstanding escrowed amount recorded for a given token. The getter requires
no authorization: anyone may read the totals, and reading never mutates state.
Recorded totals are always non-negative, increase only when funds are escrowed
for that token, and are decremented on every release, refund, and settlement
path by exactly the amount leaving escrow. A token with no outstanding escrow
reports zero.

## Token allowlist and removal

The allowlist managed by `add_token` / `remove_token` controls which tokens can
enter escrow. It does not affect settlement. After `remove_token`:

- `create_job`, `batch_create_jobs`, and the multi-evaluator variants reject the
  token with `UnsupportedToken`, as does `fund_job_with_swap`.
- Jobs already funded in the token are unaffected. `submit`, `dispute`,
  `complete`, `approve_job`, `cancel`, `claim_refund`, `claim_expired`, and the
  milestone approval and cancellation calls use the token stored on the job and
  pay out or refund in full.

An empty allowlist means "no restriction", so removing the last listed token
re-opens creation to every token. To retire a token, keep at least one other
token listed. `create_milestone_job` does not currently check the allowlist.

`contracts/agentic-commerce/tests/token_removal.rs` covers settlement after
removal. Any new settlement path must not read the allowlist.

## Payment-channel state transitions

Payment channels follow a strict state machine. Each channel tracks a nonce
that is monotonically increasing: a voucher is only accepted when its nonce is
strictly greater than the channel's current nonce, so replaying or reordering a
voucher is rejected. Voucher amounts are bounded — a voucher must be strictly
positive and must not exceed the channel's deposit, and the cumulative settled
amount can never exceed the deposit.

Closing and settlement are ordered: a channel must be closed (or expired) before
its final balance can be settled, and settlement happens at most once. After
settlement the channel is terminal; further vouchers, top-ups, and settlements
are rejected. Model-based tests drive randomized sequences of nonce advances,
voucher submissions, top-ups, closes, and settlements, checking these
invariants after every step, including boundary cases (voucher equal to the
deposit, settlement of the full balance) and failure cases (stale nonce,
over-deposit voucher, double settlement, settlement of an open channel).

## Payment-channel voucher signer rotation

A payer may rotate the voucher signing key for their channel by authorizing a
rotation call. Only the channel's payer may authorize a rotation; the provider
and any other address are rejected. Rotation records a nonce checkpoint equal
to the channel's current nonce. Vouchers signed by the previous key with a
nonce less than or equal to the checkpoint are rejected, and vouchers signed by
the new key are only accepted with a nonce strictly greater than the
checkpoint. This keeps the nonce sequence replay-safe across rotations: no
voucher accepted before the rotation can be replayed afterwards, and the new
key cannot reuse an already-consumed nonce.

## Payment-channel settlement preview

A read-only preview call reports whether a channel is currently eligible for
settlement and the remaining channel balance. It requires no authorization and
never mutates state. For an open channel the preview reports ineligible with
the full remaining balance; for a closing channel it reports eligibility and
the balance available to settle; for a settled channel it reports ineligible
with a zero remaining balance; and for an unknown channel it reports
ineligible with a zero balance rather than failing.

## Scoped pause status

Each independently pausable contract subsystem exposes its pause state through a
read-only status query. The query takes a scope identifier and returns whether
that scope is currently paused.

Scopes are independent: pausing one scope never changes the pause state of any
other scope, and each scope can be paused and unpaused on its own. The
independently pausable scopes are:

- `jobs` — job creation, funding, and lifecycle transitions.
- `milestones` — milestone submission, approval, and settlement.
- `disputes` — dispute opening and resolution.
- `channels` — payment-channel creation, top-ups, vouchers, and settlement.
- `escrow` — escrow funding, release, and refund paths.

Authorization rules:

- The status query requires no authorization. Anyone may read the pause state
  of any scope, and reading never mutates state.
- Only the contract admin may pause or unpause a scope; any other authorizer is
  rejected.
- Pausing an already-paused scope and unpausing an already-unpaused scope are
  rejected rather than treated as no-ops, so transitions are explicit.

Unknown scope handling: querying a scope identifier that is not one of the
supported scopes fails with an error rather than reporting a default pause
state, so callers cannot mistake a typo for an unpaused subsystem.

Transition behavior: a scope starts unpaused. While a scope is paused, every
state-changing entry point belonging to that scope is rejected; read-only
queries, including this status query, remain available. Unpausing restores the
scope's normal behavior without altering any stored state.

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