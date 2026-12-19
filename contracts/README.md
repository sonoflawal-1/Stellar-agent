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

## Emergency guardian (pause-only)

The contract stores an optional emergency guardian address, set by the admin.
The guardian role is deliberately narrow: it can only pause the contract.

Authorization rules:

- Only the contract admin may set or clear the guardian address; any other
  authorizer is rejected.
- Only the current guardian may call `guardian_pause`. The admin, the client,
  the provider, and any other address are rejected unless they are the
  guardian.
- The guardian has no unpause authority and no asset authority. It cannot
  unpause the contract, release escrow, settle channels, or move funds; those
  calls require the admin or the relevant party as usual.
- Pausing is idempotent: pausing an already-paused contract succeeds without
  changing state. Unpausing remains admin-only.
- Clearing the guardian revokes the role immediately; the former guardian's
  subsequent pause attempts are rejected.

## Evaluator revision requests

Before final evaluation, a job's client may request a bounded number of
revisions from the evaluator. Revision requests follow an explicit state
machine: a request is only valid while the job is in an evaluable state, and
each request moves the job into a pending-revision state that must be resolved
before evaluation can complete.

Authorization rules and limits:

- Only the job's client may open a revision request; the provider, evaluators,
  and any other address are rejected.
- Only the assigned evaluator may resolve (approve or reject) an open revision
  request; the client cannot resolve its own request.
- The number of revision requests per job is capped. A request at the cap is
  rejected; a request one below the cap is accepted.
- Requests are rejected once the job has been finalized or settled, and a
  second request cannot be opened while one is already open.
- Resolving a request returns the job to the evaluable state so the evaluator
  can approve or reject as normal.

## Dispute evidence hash commitments

During a dispute, each party may commit to evidence by submitting a hash of the
evidence together with a bounded reference (for example, a short URI or
identifier). Only the commitment is stored on-chain; the evidence itself stays
off-chain.

Authorization rules and format:

- Only the job's client or provider may commit evidence for that dispute; any
  other address, including evaluators, is rejected.
- Each party may commit at most one evidence hash per dispute; a second
  commitment from the same party is rejected.
- The evidence hash must be a non-empty 32-byte value; empty or wrongly sized
  hashes are rejected.
- The reference is bounded in length; a reference at the maximum length is
  accepted and one beyond it is rejected. An empty reference is rejected.
- Commitments are immutable once recorded and are readable by anyone.

## Dispute evidence submission window

Evidence commitments are only accepted within an explicit submission window
that opens when the dispute is raised and closes after a configured duration.

Semantics and boundary behavior:

- A commitment submitted before the window opens or after it closes is
  rejected. A commitment at the exact opening timestamp and at the exact
  closing timestamp is accepted; one unit past the closing timestamp is
  rejected.
- The window duration is configured by the admin and must be strictly
  positive; a zero duration is rejected.
- Closing the window does not erase existing commitments; they remain readable
  and are used for dispute resolution.
- The window applies uniformly to both parties; neither party can extend it.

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