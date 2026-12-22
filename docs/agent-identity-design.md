# Agent Identity Contract — Design Notes

This document records design decisions made in
`contracts/agent-identity/src/lib.rs` that were raised as open issues.

---

## ID Semantics — append-only counter (closes #206)

`next_id` is a strictly-incrementing `u64` counter stored in instance storage.
When an agent deregisters, its numeric ID is **never reused**.

**Why not reuse IDs?**

- A free-list/reuse queue would add storage complexity and create
  re-entrancy edge-cases (a new agent at an old ID could be confused for
  the deregistered one by off-chain indexers).
- `u64` gives 18.4 quintillion IDs — practical exhaustion is impossible.
- Off-chain consumers (dashboards, indexers) can safely cache IDs knowing
  that a given number always refers to the same historical registration event.

**Consequence:** `next_id - 1` equals the _total number of registrations ever
made_, not the number of _currently active_ agents. For the live count, use
`registered_count()` (see below).

The docstring on `register()` spells this out explicitly:

```rust
/// # ID Semantics
///
/// Agent IDs are **append-only**. Once assigned, an ID is never reused,
/// even if the corresponding agent is later deregistered. `next_id`
/// therefore represents the total number of registrations ever performed,
/// not the current number of active agents.
```

---

## Duplicate-address guard (closes #207)

`register()` rejects a second registration from the same `owner` address by
checking `OwnerToId` persistent storage before doing any write:

```rust
if env.storage().persistent().has(&DataKey::OwnerToId(owner.clone())) {
    panic_with_error!(&env, Error::AlreadyRegistered);
}
```

The typed error `Error::AlreadyRegistered = 2` surfaces as
`Error(Contract, #2)` on the client, making it pattern-matchable without
parsing strings.

After a `deregister()` call, the `OwnerToId` slot is freed, allowing the
same address to re-register and receive a new (non-reused) ID.

---

## Registered-agent count getter (closes #208)

A `RegisteredCount` key in instance storage tracks the number of currently
active (non-deregistered) agents. It is maintained by:

- `register()` — increments with `checked_add` (panics on overflow)
- `deregister()` — decrements with `saturating_sub` (floors at 0)

The public getter:

```rust
pub fn registered_count(env: Env) -> u32 { … }
```

Returns the _live_ count, suitable for dashboard stats bars and monitoring.
This is intentionally distinct from `next_id - 1`, which is the all-time
registration total.

---

## Paginated agent enumeration (closes #209)

`list_agents(start_id: u32, limit: u32) -> Vec<Agent>` replaces the previous
O(n) one-by-one RPC pattern. It scans IDs from `start_id` up to `next_id`,
collecting up to `limit` active agents and silently skipping gaps left by
deregistered entries:

```rust
pub fn list_agents(env: Env, start_id: u32, limit: u32) -> Vec<Agent> { … }
```

**Pagination recipe** (dashboard example):

```
page 1: list_agents(start_id=1,  limit=20)
page 2: list_agents(start_id=21, limit=20)
…
```

Because IDs are append-only and gaps are skipped, callers do not need to
handle "holes" themselves. The function returns fewer than `limit` items only
when the end of the registry has been reached.

---

## Delayed owner-key recovery (closes #1092)

Owner-key recovery is **opt-in**. An agent owner may nominate a recovery
address (`initiate_recovery`) that can take over ownership of the agent only
after a configurable delay has elapsed. The delay exists so that a
compromised or lost key does not immediately hand control to an attacker: the
current owner retains a window in which to cancel the pending recovery.

### Flow

1. **Initiate** — `initiate_recovery(agent_id, recovery_address, delay_secs)`
   records a pending recovery entry (recovery address, initiation timestamp,
   delay) in persistent storage. Only the agent's current owner may initiate.
2. **Cancel** — `cancel_recovery(agent_id)` clears the pending entry. Only the
   agent's current owner may cancel. Cancellation is always allowed while the
   recovery is pending, including after the delay has elapsed but before it is
   finalized.
3. **Finalize** — `finalize_recovery(agent_id)` transfers ownership to the
   nominated recovery address. Only the nominated recovery address may
   finalize, and only once the delay has elapsed.

### Authorization rules

| Action     | Authorized caller                                   |
|------------|-----------------------------------------------------|
| Initiate   | Current agent owner                                 |
| Cancel     | Current agent owner                                 |
| Finalize   | Nominated recovery address (after delay elapsed)    |

Any other caller is rejected with an authorization error. Initiating a
recovery when one is already pending is rejected; the owner must cancel the
existing request first.

### Delay boundary semantics

- The delay is measured in ledger seconds (`env.ledger().timestamp()`).
- Finalization is permitted when `now >= initiated_at + delay_secs`
  (inclusive boundary). A call at exactly `initiated_at + delay_secs`
  succeeds; a call one second earlier fails with a "delay not elapsed" error.
- A delay of `0` is rejected at initiation time: recovery must always have a
  non-zero cancellation window.
- Timestamps are compared with saturating arithmetic so an overflow cannot
  shorten the delay.

### Security constraints

- Recovery is opt-in: no recovery address exists unless the owner explicitly
  initiates one.
- The pending recovery entry is deleted on both cancellation and
  finalization, so a finalized recovery cannot be replayed.
- Ownership transfer via recovery updates `OwnerToId` atomically: the old
  owner's slot is freed and the new owner's slot is claimed, preserving the
  duplicate-address guard.
- Only one pending recovery may exist per agent at a time.

---

## Agent metadata schema versioning (closes #1093)

Agent metadata is versioned explicitly so that off-chain consumers and
on-chain validation can agree on the shape of the data.

### Schema versions

- `METADATA_SCHEMA_VERSION` is the current schema version supported by the
  contract (currently `1`).
- Each stored agent record carries the schema version it was written with.
- Supported versions are the current version and any explicitly listed
  backward-compatible versions. Versions outside the supported set are
  rejected.

### Compatibility validation rules

- On write (`register` / metadata update), the supplied metadata version must
  be in the supported set; unknown or future versions are rejected with a
  typed error.
- On read, records written with an older supported version are upgraded
  in-memory to the current shape before being returned; the stored version is
  not silently rewritten.
- Version `0` (unversioned legacy data) is treated as incompatible and
  rejected rather than guessed at.
- Version comparison is exact-match against the supported list — no range
  assumptions are made about future versions.

### Authorization rules

- Only the agent's current owner may set or update metadata, including its
  schema version.
- Read paths (`get_agent`, `list_agents`) are permissionless and always return
  metadata normalized to the current schema version.

---

## Delegate permission invariants (closes #1094)

Delegates are granted a permission bitmask and an optional expiry. The
following invariants are enforced and covered by property-based tests.

### Permission masks

- Permissions are a bitmask; each defined permission is a single bit.
- A mask of `0` grants no permissions and is rejected at grant time.
- Bits outside the defined permission set are rejected; unknown bits are never
  silently ignored.
- Permission checks use bitwise AND: a caller holds a permission iff the
  corresponding bit is set in the delegate's mask.

### Expiry boundaries

- An expiry of `0` means "no expiry" (permanent delegation).
- A delegation is valid while `now < expires_at`; at `now == expires_at` the
  delegation is expired (exclusive upper bound).
- Expired delegations are treated as absent: they grant no permissions and
  cannot be extended without re-granting.

### Caller authorization

- Only the agent's current owner may grant, revoke, or update a delegate.
- A delegate may exercise only the permissions present in its mask and only
  while unexpired.
- Revocation takes effect immediately, regardless of expiry.
- A delegate cannot grant permissions to another address (no transitive
  delegation).

### Property-test coverage

Property tests generate random permission masks, expiry timestamps, and
caller identities and assert:

- grant/revoke round-trips restore the prior permission state;
- permission checks never succeed for bits not present in the mask;
- expiry boundary behaviour holds at `expires_at - 1`, `expires_at`, and
  `expires_at + 1`;
- unauthorized callers are rejected for every mutating delegate operation.

---

## Scoped pause status (closes #1095)

Independently pausable subsystems expose their pause state through a scoped
status query.

### Behaviour

- `pause_status(scope)` returns whether the given subsystem scope is paused.
- Each subsystem (e.g. registration, metadata, delegation, recovery) has its
  own pause flag; pausing one scope does not affect others.
- An unknown scope is rejected with a typed error rather than defaulting to
  "not paused".
- A global pause, if configured, is reported as paused for every scope.

### Authorization rules

- `pause_status` is a read-only, permissionless query: any caller may inspect
  pause state.
- Mutating pause/unpause operations are restricted to the contract admin and
  are rejected for all other callers.
- Pausing an already-paused scope (or unpausing an unpaused scope) is a no-op
  and does not error.

---

## Metadata content hashes (closes #1088)

Agent metadata may carry a content hash alongside its URI so that off-chain
consumers can verify the integrity of the referenced document.

### Behaviour

- A metadata record stores an optional `content_hash` next to the metadata
  URI. The hash is a fixed-size digest (e.g. 32-byte SHA-256) and is stored
  verbatim; the contract does not interpret or recompute it.
- The hash is committed at the same time as the URI: setting or updating the
  metadata URI replaces the stored hash, and clearing the URI clears the hash.
  A hash can never outlive the URI it describes.
- A hash supplied without a URI is rejected with a typed error.
- A hash whose length does not match the expected digest size is rejected with
  a typed error; empty hashes are treated as "no hash" only when explicitly
  omitted, never as a zero-length value.
- Read paths (`get_agent`, `list_agents`) return the stored hash unchanged so
  clients can compare it against the fetched document.

### Authorization rules

- Only the agent's current owner may set, update, or clear the metadata URI
  and its content hash.
- Read paths are permissionless.

### Boundary and failure cases

- Updating the URI without supplying a hash clears any previously stored hash
  (no stale hash is retained).
- Supplying a hash of exactly the expected length succeeds; one byte shorter
  or longer fails with a typed error.
- Metadata updates are rejected when the metadata scope is paused.

---

## Capability badge issuer administration (closes #1089)

Capability badges are issued by addresses explicitly granted the issuer role
by the contract admin. Issuer administration is audited.

### Behaviour

- `grant_issuer(issuer)` and `revoke_issuer(issuer)` add and remove an address
  from the issuer set. Both are idempotent-safe: granting an existing issuer
  or revoking a non-issuer is rejected with a typed error rather than silently
  succeeding.
- Every successful grant or revoke emits an issuer-change event containing the
  affected issuer address, the acting admin, and the new state (granted or
  revoked). Failed calls emit no event.
- Revocation takes effect immediately: badges issued by a revoked issuer can
  no longer be minted, but previously issued badges remain valid unless
  separately revoked.
- An issuer cannot grant or revoke issuer roles (no self-escalation or
  transitive administration).

### Authorization rules

| Action          | Authorized caller |
|-----------------|-------------------|
| Grant issuer    | Contract admin    |
| Revoke issuer   | Contract admin    |
| Issue badge     | Granted issuer    |
| Revoke badge    | Contract admin or the badge's issuer |

Any other caller is rejected with an authorization error.

### Boundary and failure cases

- Granting the zero/placeholder address is rejected.
- Revoking the last remaining issuer is allowed; badge issuance then fails
  until a new issuer is granted.
- A revoked issuer attempting to issue a badge fails with an authorization
  error and emits no badge event.
- Issuer-change events are emitted exactly once per successful state change.

---

## Paginated badge queries (closes #1090)

Badge listing is bounded and cursor-based so that large badge sets can be
enumerated without unbounded reads.

### Behaviour

- `list_badges(cursor, limit)` returns up to `limit` badges starting after
  `cursor`, together with a next-cursor value. A `cursor` of `None`/`0` starts
  from the beginning of the badge set.
- Each returned badge includes its lifecycle status: `Active`, `Revoked`, or
  `Expired` (derived from the badge's expiry, if any, at the current ledger
  timestamp).
- Results are ordered deterministically by badge ID so cursors are stable
  across calls.
- When fewer than `limit` badges remain, the returned next-cursor is `None`,
  signalling the end of the set.

### Authorization rules

- Badge listing is a read-only, permissionless query: any caller may page
  through badges.
- Lifecycle status is computed at read time and never mutates stored state.

### Boundary and failure cases

- `limit` of `0` is rejected with a typed error.
- `limit` above the configured maximum page size is rejected (or clamped, per
  the contract's documented maximum) rather than performing an unbounded read.
- A cursor pointing past the end of the badge set returns an empty page with
  no next-cursor.
- A badge whose expiry equals the current ledger timestamp is reported as
  `Expired` (exclusive upper bound, consistent with delegate expiry).
- Revoked badges are still returned with status `Revoked`; they are not
  silently filtered out.

---

## Delegate permission inspection (closes #1091)

Owners and auditors can inspect delegate grants without mutating state.

### Behaviour

- `list_delegates(agent_id)` returns the delegates currently recorded for the
  agent, each with its permission bitmask and expiry.
- `get_delegate_permission(agent_id, delegate)` returns the delegate's
  permission mask and expiry, or a typed "not found" error if no grant exists.
- Inspection reports the stored grant as-is; it does not filter out expired
  delegations. Callers can compare the returned expiry against the current
  ledger timestamp to determine validity (a delegation is expired when
  `now >= expires_at`, with `expires_at == 0` meaning no expiry).
- Inspection never modifies storage and emits no events.

### Authorization rules

- Delegate inspection is read-only and permissionless: any caller may inspect
  an agent's delegates and their permissions.
- Only the agent's current owner may grant, revoke, or update a delegate (see
  the delegate permission invariants above).

### Boundary and failure cases

- Inspecting an agent with no delegates returns an empty list.
- Inspecting a delegate that was never granted (or has been revoked) returns a
  typed "not found" error.
- An expired-but-not-revoked delegation is still returned by inspection with
  its original mask and expiry; it simply grants no permissions.
- Inspection of a non-existent agent is rejected with a typed error.

---

## Metadata version history (closes #1087)

Every change to an agent's metadata is kept as an immutable, numbered revision.

### Behaviour

- `register` records revision `1`. Each successful `update_uri` or
  `update_uri_with_hash` records the next revision, even if the URI and hash
  are unchanged.
- A `MetadataRevision` holds `revision`, `uri`, `schema_version`,
  `content_hash`, `updated_by` (the authorizing owner) and `updated_at` (ledger
  timestamp in seconds). Recorded revisions are never modified.
- `metadata_revision(id)` returns the latest revision number.
  `get_metadata_revision(id, revision)` returns one snapshot, and
  `list_metadata_revisions(id, start_revision, limit)` returns an ascending
  page of up to `MAX_REVISION_PAGE_SIZE` (50).
- Updates emit `UriUpdated` v3, which includes the revision number. See
  [EVENTS.md](./EVENTS.md).
- Transferring ownership does not create a revision; numbering continues under
  the new owner.
- History is retained after `deregister`. IDs are never reused, so it stays
  unambiguous, and deleting it would make the cost of `deregister` unbounded.
- Each revision has its own persistent storage entry, so the cost of an update
  does not grow with history. Entries get the standard 30-day TTL when written
  and reads do not extend it, so older revisions may need a footprint restore.

### Authorization rules

- Only the agent's current owner may create a revision, and must authorize the
  call. Previous owners and delegates (including those with `PERM_UPDATE_URI`)
  are rejected.
- Reading history is permissionless.

### Boundary and failure cases

- A rejected update (non-owner, unknown agent, or empty or oversized URI)
  records no revision and emits no event.
- An unknown agent has revision `0` and an empty history. Revision `0` and
  revisions past the latest return `None`.
- `start_revision = 0` is treated as `1`; a start past the latest revision
  returns an empty page. A `limit` of `0` or above 50 fails with
  `InvalidPageSize`.
- Agents stored without a revision counter report `0`, and their next update
  becomes revision `1`. Earlier metadata is not backfilled.
- The counter does not wrap: updating at revision `u32::MAX` fails with
  `RevisionOverflow`.
