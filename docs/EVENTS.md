# Soroban event registry

This document is the versioned event registry for `agent-identity` and
`agentic-commerce`. New event layouts must use a new version and must not
reinterpret a historical version.

## Topic header

Soroban reserves topic 0 for the event symbol and reports the emitting
contract separately as `contractId`. Version 2 events use the following
header:

```text
contractId (RPC envelope), EventName, Version (u32), ActorAddress
```

The corresponding Soroban `topic` array is
`[EventName, Version, ActorAddress]`; event-specific data is stored in the
event value. Version 1 events predate versioned headers and use
`[EventName, ActorAddress, ...]`. Consumers MUST treat those as version 1.
Additional topic fields from a historical v1 event remain part of its v1
definition; v2 events keep only the actor in the header.

All addresses are Stellar StrKey strings in the JSON representation below.
`u32` and `u64` values are non-negative integers, `i128` values are signed
integers in token base units, `BytesN<32>` values are 32-byte hex strings,
and Soroban symbols are strings. The `version` is a topic, not part of the
event data object.

## Event JSON Schemas

The following definitions are Draft 2020-12 JSON Schemas for each event's
decoded `value` object. The event name and version are identified by the
topic header above. Every event data object rejects undeclared fields.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://marcprotocol.com/schemas/stellar-events-v2.json",
  "$defs": {
    "Initialized": {
      "type": "object",
      "required": ["treasury"],
      "properties": {"treasury": {"$ref": "#/$defs/Address"}},
      "additionalProperties": false
    },
    "JobCreated": {
      "type": "object",
      "required": ["job_id", "budget"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"},
        "budget": {"$ref": "#/$defs/I128"},
        "metadata_visibility": {"$ref": "#/$defs/VisibilityHint"}
      },
      "additionalProperties": false
    },
    "BatchJobsCreated": {
      "type": "object",
      "required": ["job_ids"],
      "properties": {"job_ids": {"type": "array", "items": {"$ref": "#/$defs/U64"}}},
      "additionalProperties": false
    },
    "JobSubmitted": {
      "type": "object",
      "required": ["job_id", "deliverable_hash"],
      "properties": {"job_id": {"$ref": "#/$defs/U64"}, "deliverable_hash": {"$ref": "#/$defs/Hash32"}},
      "additionalProperties": false
    },
    "JobCompleted": {
      "type": "object",
      "required": ["job_id", "provider", "payout", "fee", "timestamp"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"}, "provider": {"$ref": "#/$defs/Address"},
        "payout": {"$ref": "#/$defs/I128"}, "fee": {"$ref": "#/$defs/I128"},
        "timestamp": {"$ref": "#/$defs/U64"}
      },
      "additionalProperties": false
    },
    "JobExpired": {
      "type": "object",
      "required": ["job_id", "payout", "fee", "timestamp"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"}, "payout": {"$ref": "#/$defs/I128"},
        "fee": {"$ref": "#/$defs/I128"}, "timestamp": {"$ref": "#/$defs/U64"}
      },
      "additionalProperties": false
    },
    "JobRefunded": {
      "type": "object",
      "required": ["job_id"],
      "properties": {"job_id": {"$ref": "#/$defs/U64"}},
      "additionalProperties": false
    },
    "JobCancelled": {
      "type": "object",
      "required": ["job_id"],
      "properties": {"job_id": {"$ref": "#/$defs/U64"}},
      "additionalProperties": false
    },
    "SlaPenaltyApplied": {
      "type": "object",
      "required": ["job_id", "overdue_hours", "penalty_bps", "penalty"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"}, "overdue_hours": {"$ref": "#/$defs/U64"},
        "penalty_bps": {"$ref": "#/$defs/U32"}, "penalty": {"$ref": "#/$defs/I128"}
      },
      "additionalProperties": false
    },
    "JobDisputed": {
      "type": "object",
      "required": ["job_id", "timestamp"],
      "properties": {"job_id": {"$ref": "#/$defs/U64"}, "timestamp": {"$ref": "#/$defs/U64"}},
      "additionalProperties": false
    },
    "Paused": {
      "type": "object",
      "required": ["timestamp"],
      "properties": {
        "timestamp": {"$ref": "#/$defs/U64"},
        "scope": {"type": "string"}
      },
      "additionalProperties": false
    },
    "GuardianPaused": {
      "type": "object",
      "required": ["timestamp"],
      "properties": {"timestamp": {"$ref": "#/$defs/U64"}},
      "additionalProperties": false
    },
    "RevisionRequested": {
      "type": "object",
      "required": ["job_id", "revision_count", "reason_hash"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"},
        "revision_count": {"$ref": "#/$defs/U32"},
        "reason_hash": {"$ref": "#/$defs/Hash32"}
      },
      "additionalProperties": false
    },
    "RevisionSubmitted": {
      "type": "object",
      "required": ["job_id", "revision_count", "deliverable_hash"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"},
        "revision_count": {"$ref": "#/$defs/U32"},
        "deliverable_hash": {"$ref": "#/$defs/Hash32"}
      },
      "additionalProperties": false
    },
    "DisputeEvidenceCommitted": {
      "type": "object",
      "required": ["job_id", "evidence_hash", "reference"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"},
        "evidence_hash": {"$ref": "#/$defs/Hash32"},
        "reference": {"$ref": "#/$defs/BoundedReference"}
      },
      "additionalProperties": false
    },
    "Unpaused": {
      "type": "object",
      "required": ["timestamp"],
      "properties": {
        "timestamp": {"$ref": "#/$defs/U64"},
        "scope": {"type": "string"}
      },
      "additionalProperties": false
    },
    "TokenWhitelisted": {
      "type": "object",
      "required": ["token", "decimals"],
      "properties": {"token": {"$ref": "#/$defs/Address"}, "decimals": {"$ref": "#/$defs/U32"}},
      "additionalProperties": false
    },
    "TokenRemoved": {
      "type": "object",
      "required": ["token"],
      "properties": {"token": {"$ref": "#/$defs/Address"}},
      "additionalProperties": false
    },
    "ReInitialized": {
      "type": "object",
      "required": ["new_admin", "new_treasury"],
      "properties": {
        "new_admin": {"$ref": "#/$defs/Address"}, "new_treasury": {"$ref": "#/$defs/Address"}
      },
      "additionalProperties": false
    },
    "MilestoneJobCreated": {
      "type": "object",
      "required": ["job_id", "budget", "milestone_count"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"}, "budget": {"$ref": "#/$defs/I128"},
        "milestone_count": {"$ref": "#/$defs/U32"},
        "metadata_visibility": {"$ref": "#/$defs/VisibilityHint"}
      },
      "additionalProperties": false
    },
    "MilestoneSubmitted": {
      "type": "object",
      "required": ["job_id", "milestone_index"],
      "properties": {"job_id": {"$ref": "#/$defs/U64"}, "milestone_index": {"$ref": "#/$defs/U32"}},
      "additionalProperties": false
    },
    "MilestoneApproved": {
      "type": "object",
      "required": ["job_id", "milestone_index", "payout", "fee"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"}, "milestone_index": {"$ref": "#/$defs/U32"},
        "payout": {"$ref": "#/$defs/I128"}, "fee": {"$ref": "#/$defs/I128"}
      },
      "additionalProperties": false
    },
    "MilestonesPartialCancelled": {
      "type": "object",
      "required": ["job_id", "refund"],
      "properties": {"job_id": {"$ref": "#/$defs/U64"}, "refund": {"$ref": "#/$defs/I128"}},
      "additionalProperties": false
    },
    "SwapFunded": {
      "type": "object",
      "required": ["job_id", "input_token", "target_token", "input_spent", "refund", "budget"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"}, "input_token": {"$ref": "#/$defs/Address"},
        "target_token": {"$ref": "#/$defs/Address"}, "input_spent": {"$ref": "#/$defs/I128"},
        "refund": {"$ref": "#/$defs/I128"}, "budget": {"$ref": "#/$defs/I128"}
      },
      "additionalProperties": false
    },
    "ChannelOpened": {
      "type": "object",
      "required": ["channel_id", "provider", "deposit"],
      "properties": {
        "channel_id": {"$ref": "#/$defs/U64"}, "provider": {"$ref": "#/$defs/Address"},
        "deposit": {"$ref": "#/$defs/I128"},
        "expires_at": {"$ref": "#/$defs/U64"}
      },
      "additionalProperties": false
    },
    "ChannelToppedUp": {
      "type": "object",
      "required": ["channel_id", "amount", "deposit", "expires_at"],
      "properties": {
        "channel_id": {"$ref": "#/$defs/U64"}, "amount": {"$ref": "#/$defs/I128"},
        "deposit": {"$ref": "#/$defs/I128"}, "expires_at": {"$ref": "#/$defs/U64"}
      },
      "additionalProperties": false
    },
    "ChannelClosing": {
      "type": "object",
      "required": ["channel_id", "amount", "challenge_until"],
      "properties": {
        "channel_id": {"$ref": "#/$defs/U64"}, "amount": {"$ref": "#/$defs/I128"},
        "challenge_until": {"$ref": "#/$defs/U64"}
      },
      "additionalProperties": false
    },
    "ChannelSettled": {
      "type": "object",
      "required": ["channel_id", "amount", "refund"],
      "properties": {
        "channel_id": {"$ref": "#/$defs/U64"}, "amount": {"$ref": "#/$defs/I128"},
        "refund": {"$ref": "#/$defs/I128"}
      },
      "additionalProperties": false
    },
    "ChannelVoucherSignerRotated": {
      "type": "object",
      "required": ["channel_id", "new_voucher_key", "nonce_checkpoint"],
      "properties": {
        "channel_id": {"$ref": "#/$defs/U64"},
        "new_voucher_key": {"$ref": "#/$defs/Address"},
        "nonce_checkpoint": {"$ref": "#/$defs/U64"}
      },
      "additionalProperties": false
    },
    "JobApproved": {
      "type": "object",
      "required": ["job_id", "approvals", "threshold"],
      "properties": {
        "job_id": {"$ref": "#/$defs/U64"}, "approvals": {"$ref": "#/$defs/U32"},
        "threshold": {"$ref": "#/$defs/U32"}
      },
      "additionalProperties": false
    },
    "Registered": {
      "type": "object",
      "required": ["agent_id"],
      "properties": {
        "agent_id": {"$ref": "#/$defs/U64"},
        "metadata_hash": {"$ref": "#/$defs/Hash32"}
      },
      "additionalProperties": false
    },
    "UriUpdated": {
      "type": "object",
      "required": ["agent_id"],
      "properties": {
        "agent_id": {"$ref": "#/$defs/U64"},
        "metadata_hash": {"$ref": "#/$defs/Hash32"}
      },
      "additionalProperties": false
    },
    "UriUpdatedV3": {
      "type": "object",
      "required": ["agent_id", "revision", "content_hash"],
      "properties": {
        "agent_id": {"$ref": "#/$defs/U64"},
        "revision": {"$ref": "#/$defs/U32", "minimum": 1},
        "content_hash": {
          "anyOf": [{"$ref": "#/$defs/Hash32"}, {"type": "null"}]
        }
      },
      "additionalProperties": false
    },
    "AgentDeregistered": {
      "type": "object",
      "required": ["agent_id"],
      "properties": {"agent_id": {"$ref": "#/$defs/U64"}},
      "additionalProperties": false
    },
    "OwnerTransferred": {
      "type": "object",
      "required": ["new_owner", "agent_id"],
      "properties": {
        "new_owner": {"$ref": "#/$defs/Address"}, "agent_id": {"$ref": "#/$defs/U64"}
      },
      "additionalProperties": false
    },
    "DelegateGranted": {
      "type": "object",
      "required": ["agent_id", "delegate", "valid_until", "permissions"],
      "properties": {
        "agent_id": {"$ref": "#/$defs/U64"}, "delegate": {"$ref": "#/$defs/Address"},
        "valid_until": {"$ref": "#/$defs/U64"}, "permissions": {"$ref": "#/$defs/U32"}
      },
      "additionalProperties": false
    },
    "DelegateRevoked": {
      "type": "object",
      "required": ["agent_id", "delegate"],
      "properties": {"agent_id": {"$ref": "#/$defs/U64"}, "delegate": {"$ref": "#/$defs/Address"}},
      "additionalProperties": false
    },
    "BadgeIssued": {
      "type": "object",
      "required": ["agent_id", "tag", "score", "expires_at"],
      "properties": {
        "agent_id": {"$ref": "#/$defs/U64"}, "tag": {"type": "string"},
        "score": {"$ref": "#/$defs/U32"}, "expires_at": {"$ref": "#/$defs/U64"}
      },
      "additionalProperties": false
    },
    "BadgeRevoked": {
      "type": "object",
      "required": ["agent_id", "tag"],
      "properties": {"agent_id": {"$ref": "#/$defs/U64"}, "tag": {"type": "string"}},
      "additionalProperties": false
    },
    "BadgeIssuerGranted": {
      "type": "object",
      "required": ["issuer"],
      "properties": {"issuer": {"$ref": "#/$defs/Address"}},
      "additionalProperties": false
    },
    "BadgeIssuerRevoked": {
      "type": "object",
      "required": ["issuer"],
      "properties": {"issuer": {"$ref": "#/$defs/Address"}},
      "additionalProperties": false
    },
    "RecoveryInitiated": {
      "type": "object",
      "required": ["agent_id", "new_owner", "recovery_until"],
      "properties": {
        "agent_id": {"$ref": "#/$defs/U64"},
        "new_owner": {"$ref": "#/$defs/Address"},
        "recovery_until": {"$ref": "#/$defs/U64"}
      },
      "additionalProperties": false
    },
    "RecoveryCancelled": {
      "type": "object",
      "required": ["agent_id"],
      "properties": {"agent_id": {"$ref": "#/$defs/U64"}},
      "additionalProperties": false
    },
    "RecoveryCompleted": {
      "type": "object",
      "required": ["agent_id", "new_owner"],
      "properties": {
        "agent_id": {"$ref": "#/$defs/U64"},
        "new_owner": {"$ref": "#/$defs/Address"}
      },
      "additionalProperties": false
    },
    "Address": {"type": "string", "pattern": "^[GCA][A-Z2-7]{55}$"},
    "Hash32": {"type": "string", "pattern": "^[0-9a-fA-F]{64}$"},
    "BoundedReference": {"type": "string", "minLength": 1, "maxLength": 256},
    "U32": {"type": "integer", "minimum": 0, "maximum": 4294967295},
    "U64": {"type": "integer", "minimum": 0},
    "I128": {"type": "integer"},
    "VisibilityHint": {"type": "string", "enum": ["public", "private", "restricted"]}
  }
}
```

## Versioned event notes

### `ChannelToppedUp` (v2)

`ChannelToppedUp` is a new v2 event emitted when a payer adds funds to an
existing, active payment channel. It never resets the channel nonce or its
settlement history.

- **Authorization**: only the channel's payer may top up. The payer must
  authorize the call; the contract pulls `amount` from the payer into the
  channel escrow.
- **Data**: `channel_id` identifies the channel, `amount` is the amount
  transferred in this top-up, `deposit` is the channel's total deposit after
  the top-up, and `expires_at` is the channel's lifetime deadline after the
  top-up (unchanged by a top-up unless the contract's configured maximum
  lifetime requires it to be clamped).
- **Failure cases**: topping up a channel that is not active (closing,
  settled, or expired), a zero or negative `amount`, or a top-up that would
  push the total deposit above the configured maximum deposit limit must
  fail and emit no event.
- **Boundary cases**: a top-up that brings the total deposit exactly to the
  maximum deposit limit succeeds; a top-up that would exceed it fails.

### `ChannelVoucherSignerRotated` (v2)

`ChannelVoucherSignerRotated` is a new v2 event emitted when a payer rotates
the authorized voucher signer key for an existing payment channel. Rotation
lets a payer move voucher signing to a new key (for example after key
compromise or device loss) without closing and reopening the channel, while
preserving replay safety through a nonce checkpoint.

- **Authorization**: only the channel's payer may rotate the voucher signer.
  The payer must authorize the call. The provider cannot rotate the signer,
  and neither can any third party.
- **Data**: `channel_id` identifies the channel, `new_voucher_key` is the
  Stellar address of the signer authorized to sign vouchers after the
  rotation, and `nonce_checkpoint` is the channel nonce at the moment of
  rotation. Vouchers signed by the previous key with a nonce at or below
  `nonce_checkpoint` are no longer accepted; the new key must sign vouchers
  with a nonce strictly greater than `nonce_checkpoint`. The checkpoint is
  monotonically non-decreasing across rotations and never resets the channel
  nonce or its settlement history.
- **Failure cases**: rotating the signer of a channel that is not active
  (closing, settled, or expired), rotating to the same key that is already
  authorized, or a rotation whose `nonce_checkpoint` is lower than the
  channel's current nonce must fail and emit no event.
- **Boundary cases**: a rotation whose `nonce_checkpoint` equals the
  channel's current nonce succeeds; a voucher signed by the previous key with
  a nonce equal to `nonce_checkpoint` is rejected, while a voucher signed by
  the new key with a nonce equal to `nonce_checkpoint + 1` is accepted.
- **Liability and settlement preview**: rotation does not change the
  channel's deposit, lifetime deadline, or any pending settlement preview.
  Any settlement preview computed before the rotation remains valid only for
  vouchers signed by the previous key at or below `nonce_checkpoint`; previews
  for higher nonces must be recomputed against the new key. No separate
  liability or settlement-preview event is emitted by a rotation.

### Channel lifetime and deposit limits

`ChannelOpened` gains an optional `expires_at` field (`u64`). When present it
is the absolute ledger timestamp after which the channel can no longer be
used or topped up. Channels opened before this field existed are treated as
having no configured deadline. The maximum lifetime and maximum deposit are
configuration values; exceeding either on `open_channel` fails without
emitting `ChannelOpened`.

### Job metadata visibility hints

`JobCreated` and `MilestoneJobCreated` gain an optional
`metadata_visibility` field (`VisibilityHint`). It is a hint for off-chain
metadata consumers only and does not change on-chain data: all on-chain job
fields remain public. When the field is absent, consumers must treat the
metadata visibility as unspecified. Unknown hint values must be retained as
raw events rather than rejected, per the compatibility rules above.

Historical v1 events and previously published v2 events without these optional
fields remain valid under their original definitions; the optional fields
must not be reinterpreted for older versions.

### `RecoveryInitiated` (v2)

`RecoveryInitiated` is emitted when a designated recovery address starts a
delayed owner-key recovery for an agent. Recovery is opt-in: an agent that
never configured a recovery address can never enter recovery.

- **Authorization**: only the agent's configured recovery address may initiate
  recovery. The recovery address must authorize the call. The current owner,
  delegates, and third parties cannot initiate recovery.
- **Data**: `agent_id` identifies the agent, `new_owner` is the Stellar address
  that will become the owner if recovery completes, and `recovery_until` is the
  absolute ledger timestamp at which the delay elapses and completion becomes
  possible.
- **Failure cases**: initiating recovery for an agent with no configured
  recovery address, for an agent that is deregistered, or while a recovery is
  already pending must fail and emit no event. A `new_owner` equal to the
  current owner must also fail.
- **Boundary cases**: `recovery_until` must be strictly greater than the
  current ledger timestamp; a delay of zero is rejected. Completion at exactly
  `recovery_until` is permitted.

### `RecoveryCancelled` (v2)

`RecoveryCancelled` is emitted when the current owner cancels a pending
recovery before it completes.

- **Authorization**: only the agent's current owner may cancel a pending
  recovery. The owner must authorize the call. The recovery address, delegates,
  and third parties cannot cancel.
- **Data**: `agent_id` identifies the agent whose pending recovery was
  cancelled.
- **Failure cases**: cancelling when no recovery is pending must fail and emit
  no event. Cancelling after `recovery_until` has elapsed but before completion
  is still permitted and emits `RecoveryCancelled`.
- **Boundary cases**: cancellation at exactly `recovery_until` succeeds if
  completion has not yet been executed in the same ledger.

### `RecoveryCompleted` (v2)

`RecoveryCompleted` is emitted when a pending recovery is executed after its
delay has elapsed, transferring ownership to `new_owner`.

- **Authorization**: completion may be executed by the configured recovery
  address (or by anyone, if the contract is configured for permissionless
  completion) and requires the recovery address's authorization when required.
  The current owner cannot block completion once the delay has elapsed except
  by cancelling before completion.
- **Data**: `agent_id` identifies the agent, and `new_owner` is the address
  that became the owner. It matches the `new_owner` recorded in the
  corresponding `RecoveryInitiated` event.
- **Failure cases**: completing before `recovery_until`, completing when no
  recovery is pending, or completing after the recovery was cancelled must
  fail and emit no event.
- **Boundary cases**: completion at exactly `recovery_until` succeeds.
  Completion also emits the existing `OwnerTransferred` event with the same
  `agent_id` and `new_owner`.

### `Registered` and `UriUpdated` metadata content hashes (v2)

`Registered` and `UriUpdated` gain an optional `metadata_hash` field
(`Hash32`). It is the 32-byte content hash of the off-chain metadata document
referenced by the agent's metadata URI, allowing consumers to verify that the
document they fetched matches what the agent committed on-chain.

- **Authorization**: `Registered` is authorized by the registering agent
  address; `UriUpdated` is authorized by the agent's current owner or an
  authorized delegate holding the metadata-update permission. The acting
  address must authorize the call.
- **Data**: `agent_id` identifies the agent and `metadata_hash` is the
  SHA-256 digest of the metadata document bytes. The hash is committed
  alongside the URI in the same call; the contract does not fetch or validate
  the document itself.
- **Failure cases**: a call from an unauthorized address, or a `metadata_hash`
  that is not exactly 32 bytes, must fail and emit no event. Updating the URI
  without supplying a hash is permitted and emits `UriUpdated` with
  `metadata_hash` absent.
- **Boundary cases**: a hash of exactly 32 bytes succeeds; a 31-byte or
  33-byte value fails. When `metadata_hash` is absent, consumers must treat
  the content hash as unspecified and must not infer one from the URI. A
  subsequent `UriUpdated` that omits `metadata_hash` clears any previously
  committed hash for that agent.
- **Compatibility**: historical v1 events and previously published v2 events
  without `metadata_hash` remain valid under their original definitions; the
  field must not be reinterpreted for older versions.

### `UriUpdated` metadata revisions (v3)

`UriUpdated` is emitted with topic version `3` and carries the metadata
revision created by the update. Its value is described by `UriUpdatedV3`
above. Only `UriUpdated` moved to version 3; the other identity events remain
at version 2.

- **Authorization**: only the agent's current owner, who must authorize the
  call. Delegates, including those holding `PERM_UPDATE_URI`, cannot emit it.
- **Data**: `agent_id` identifies the agent, `revision` is the new revision
  number, and `content_hash` is the metadata document hash, or `null` when none
  was supplied. The snapshot itself is available from
  `get_metadata_revision(agent_id, revision)`.
- **Ordering**: revisions increase by exactly one per update, so a gap means
  the consumer missed an event. Registration creates revision `1` and emits
  only `Registered`, so an agent's first `UriUpdated` carries revision `2`.
  The exception is an agent with no tracked history, which starts at `1`.
- **Failure cases**: an unauthorized caller, unknown agent, invalid URI or
  exhausted revision counter fails the call, recording no revision and
  emitting no event.
- **Compatibility**: v1 and v2 `UriUpdated` events carry no revision. Consumers
  must treat it as unknown rather than infer one.

### `BadgeIssuerGranted` and `BadgeIssuerRevoked` (v2)

`BadgeIssuerGranted` is emitted when the contract admin authorizes an address
to issue and revoke capability badges. `BadgeIssuerRevoked` is emitted when
that authorization is withdrawn. Both events are auditable issuer-change
records: the actor in the topic header is the admin who performed the change
and the `issuer` field is the affected address.

- **Authorization**: only the contract admin may grant or revoke badge issuer
  status, and the admin must authorize the call. Issuers cannot grant or
  revoke other issuers, and no third party may do so.
- **Data**: `issuer` is the Stellar address whose badge-issuing authority was
  granted or revoked. The actor in the topic header is the admin address, so
  the pair `(actor, issuer)` fully identifies the change.
- **Failure cases**: granting issuer status to an address that is already an
  issuer, revoking issuer status from an address that is not an issuer, or a
  call from any address other than the admin must fail and emit no event.
  Revoking an issuer does not retroactively revoke badges already issued by
  that address; those badges remain valid until they expire or are revoked.
- **Boundary cases**: granting and then revoking the same address in
  successive ledgers succeeds and emits one event per change. An issuer that
  has been revoked can be granted again later, emitting a new
  `BadgeIssuerGranted`. The admin address itself may be granted issuer status.
- **Downstream effects**: once revoked, an issuer's subsequent `BadgeIssued`
  and `BadgeRevoked` calls fail and emit no event. Indexers must treat the
  most recent issuer-change event per address as authoritative.

### Badge lifecycle status and paginated queries

Badge lifecycle status is derived from the existing `BadgeIssued` and
`BadgeRevoked` events plus the badge's `expires_at`; no new event is emitted
for a status transition caused by expiry. Consumers compute status as
follows:

- `active`: issued, not revoked, and `expires_at` is greater than the current
  ledger timestamp.
- `expired`: issued, not revoked, and `expires_at` is less than or equal to
  the current ledger timestamp.
- `revoked`: a matching `BadgeRevoked` event exists for the same `agent_id`
  and `tag`.

Paginated badge queries are read-only and bounded by a caller-supplied page
size and an opaque cursor. They emit no events. Querying badges for an agent
that does not exist fails rather than returning an empty page. A cursor that
is malformed or refers to a position beyond the end of the result set fails
rather than silently restarting from the beginning. A page size of zero or
above the configured maximum fails.

### Delegate permission inspection

Delegate inspection is read-only and emits no events. It returns, for a given
agent, the list of currently authorized delegates together with each
delegate's permission bitmask and `valid_until` timestamp, matching the data
recorded by `DelegateGranted`. Delegates whose `valid_until` is less than or
equal to the current ledger timestamp are reported as expired and must not be
treated as authorized. Inspecting delegates for an agent that does not exist
fails rather than returning an empty list. Inspection is permitted for the
agent's owner, the delegate itself, and any address permitted by the
contract's read policy; it never mutates state.

### Agent metadata schema versions

Agent metadata carries an explicit schema version. `Registered` and
`UriUpdated` remain unchanged in shape; the metadata schema version is part of
the off-chain metadata document and is validated for compatibility by
consumers. No new event is emitted for a metadata schema version change, and
existing events must not be reinterpreted based on the metadata schema
version. Consumers that encounter an unsupported metadata schema version must
retain the raw event and metadata rather than rejecting it.

### Scoped pause status

`Paused` and `Unpaused` remain the only pause-related events, and each carries
the subsystem scope in addition to `timestamp` when emitted for a scoped
subsystem. The `Paused` and `Unpaused` schemas gain an optional `scope` field
(`string`) identifying the independently pausable subsystem (for example
`jobs`, `channels`, or `identity`). When `scope` is absent, the event applies
to the whole contract, preserving historical behaviour.

- **Authorization**: only the contract admin may pause or unpause a subsystem,
  and the admin must authorize the call.
- **Query behaviour**: the contract exposes a scoped pause status query that
  returns the pause state for a named subsystem. Querying an unknown subsystem
  must fail rather than silently reporting unpaused. A global pause is
  reported as paused for every subsystem.
- **Failure cases**: pausing an already-paused subsystem, unpausing a
  subsystem that is not paused, or naming an unknown subsystem must fail and
  emit no event.
- **Boundary cases**: pausing one subsystem must not affect the pause status
  of any other subsystem; unpausing a subsystem while a global pause is active
  leaves the subsystem reported as paused.

### Voucher signer rotation and nonce checkpointing

Voucher signer rotation is replay-safe: the `nonce_checkpoint` recorded in
`ChannelVoucherSignerRotated` is the highest nonce that may still be settled
under the previous signer key. Indexers and settlement consumers must track
the latest checkpoint per channel and reject any voucher whose nonce is not
strictly greater than the checkpoint when it was signed by a superseded key.
Channels that have never rotated a signer have no checkpoint and accept
vouchers from their original signer key.

### `GuardianPaused` (v2)

`GuardianPaused` is a new v2 event emitted when the configured emergency
guardian pauses the contract. The guardian role is pause-only: it can pause
but cannot unpause, and it has no authority over treasury, token, or job
funds.

- **Authorization**: only the address stored as the emergency guardian may
  emit this event, and it must authorize the call. The admin may also pause
  (emitting `Paused`), but the guardian cannot unpause; unpausing remains
  admin-only and emits `Unpaused`.
- **Data**: `timestamp` is the ledger timestamp at which the pause took
  effect. The actor in the topic header is the guardian address.
- **Failure cases**: a call from any address other than the guardian or admin
  fails and emits no event; pausing an already-paused contract fails and
  emits no event; the guardian calling unpause fails and emits no event.
- **Boundary cases**: the guardian pausing a running contract succeeds and
  emits exactly one `GuardianPaused`; a second pause attempt by the guardian
  fails. The guardian has no other privileged entry points.

### `RevisionRequested` and `RevisionSubmitted` (v2)

These v2 events record the bounded evaluator revision-request loop that may
occur before a job's final evaluation. A job may be sent back for revision at
most the configured maximum number of times; each request and its matching
resubmission is an explicit state transition.

- **Authorization**: only the job's evaluator may request a revision
  (`RevisionRequested`), and only the job's provider may submit the revised
  deliverable (`RevisionSubmitted`). Each call must be authorized by the
  acting address. The client cannot request revisions and the evaluator
  cannot submit them.
- **Data**: `job_id` identifies the job, `revision_count` is the 1-based
  number of the revision request (monotonically increasing per job),
  `reason_hash` is the hash of the off-chain revision rationale, and
  `deliverable_hash` is the hash of the revised deliverable.
- **State transitions**: a job in `Submitted` moves to `RevisionRequested`
  on `RevisionRequested`; a job in `RevisionRequested` moves back to
  `Submitted` on `RevisionSubmitted`. Final evaluation (approval, rejection,
  or dispute) is only permitted from `Submitted`.
- **Failure cases**: requesting a revision when the job is not in `Submitted`,
  requesting more than the configured maximum number of revisions,
  submitting a revision when the job is not in `RevisionRequested`, or a
  call from an unauthorized address must fail and emit no event.
- **Boundary cases**: the request that brings `revision_count` exactly to the
  configured maximum succeeds; the next request fails. A resubmission with
  `revision_count` equal to the pending request succeeds.

### `DisputeEvidenceCommitted` (v2)

`DisputeEvidenceCommitted` is a new v2 event emitted when a party to an open
dispute commits an evidence hash together with a bounded reference to the
off-chain evidence.

- **Authorization**: only the job's client or provider may commit evidence,
  and the committing party must authorize the call. The evaluator, guardian,
  and any third party cannot commit evidence.
- **Data**: `job_id` identifies the disputed job, `evidence_hash` is the
  32-byte hash of the evidence payload, and `reference` is a bounded
  off-chain reference string (1 to 256 bytes) locating the evidence. The
  actor in the topic header is the committing party.
- **Failure cases**: committing evidence for a job that is not in dispute,
  committing an empty or over-long `reference`, or a call from an
  unauthorized address must fail and emit no event.
- **Boundary cases**: a `reference` of exactly 256 bytes succeeds; a
  `reference` of 257 bytes fails. Multiple commits by the same party are
  allowed while the dispute is open and each emits its own event.

## Compatibility rules

- Indexers must use `contractId` as the contract identity and decode the event
  name from topic 0.
- A numeric topic 1 denotes a versioned event; topic 1 is the version and topic
  2 is the actor.
- A non-numeric topic 1 is a legacy actor and the event is version 1.
- Unknown versions must be retained as raw events; do not discard an event
  solely because its schema version is newer than the indexer.
- When changing the data shape, define a new versioned event schema rather
  than silently changing the meaning of an existing version.

## Reorg-safe processing

Stellar finality is fast, but RPC nodes can lag or serve different views of
the ledger chain. The indexer therefore never processes an event from the
latest ledger; it only processes events once they are buried under a
confirmation depth.

### Confirmation depth

The indexer processes events only after `CONFIRMATION_DEPTH` ledgers have
been closed on top of the ledger that emitted them. An event in ledger `L`
becomes eligible for processing once the latest observed ledger is at least
`L + CONFIRMATION_DEPTH`. Events in more recent ledgers are held back until
they reach that depth.

`CONFIRMATION_DEPTH` is a non-negative integer configuration value:

- `0` processes events from the latest ledger immediately. This is only
  appropriate for local development and offers no rollback protection.
- Larger values increase safety at the cost of latency. The default is
  chosen to comfortably exceed the depth of a typical RPC node lag.
- The value is read from the indexer configuration (for example the
  `CONFIRMATION_DEPTH` environment variable) and must be documented wherever
  the indexer is deployed.

### Ledger hash continuity

Before processing events from a ledger, the indexer verifies that the ledger
chain is continuous. Each ledger record carries its own hash and the hash of
its parent ledger. The indexer stores the hash of the last processed ledger
and checks that the parent hash of the next ledger matches it. A mismatch
means the node is serving a different view of the chain than the one the
indexer previously observed.

### Detected rollback

When a hash-continuity check fails, the indexer treats it as a rollback:

1. It rewinds its cursor to the last ledger whose hash is still part of the
   canonical chain, discarding any progress made on the abandoned branch.
2. It purges events that were emitted on the orphaned ledgers so they are
   not left in the index.
3. It resumes processing from the rewound cursor, re-applying events from the
   canonical chain once they again reach `CONFIRMATION_DEPTH`.

Because events are only processed after `CONFIRMATION_DEPTH` ledgers, a
rollback shallower than that depth is detected before any of its events are
processed, and a deeper rollback is corrected by the rewind and purge above.
=======
