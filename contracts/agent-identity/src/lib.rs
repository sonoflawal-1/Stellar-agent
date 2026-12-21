#![no_std]
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, String, Symbol, Vec,
};

const MAX_METADATA_URI_LEN: u32 = 256; // prevents storage-griefing via oversized URI (#320)
const EVENT_VERSION: u32 = 2;

/// Layout version of `UriUpdated`, which gained `revision` in v3. (#1087)
pub const URI_UPDATED_EVENT_VERSION: u32 = 3;

/// Maximum number of revisions returned by `list_metadata_revisions`. (#1087)
pub const MAX_REVISION_PAGE_SIZE: u32 = 50;

/// Maximum number of agents returned in a single `list_agents` call.
const MAX_AGENT_PAGE_SIZE: u32 = 50;

// Soroban rent constants (#322).
// LEDGER_BUMP  — target TTL after every write/read (~30 days at ~5 s/ledger).
// LEDGER_THRESHOLD — minimum TTL before we bother bumping on a read (1 ledger
//                    means "always bump", keeping read-path behaviour simple).
const LEDGER_BUMP: u32 = 518_400; // 30 * 24 * 3_600 / 5
const LEDGER_THRESHOLD: u32 = 1;

// ---------------------------------------------------------------------------
// #696 — Delegate / WebAuthn permission constants
// ---------------------------------------------------------------------------

/// Delegate may call `update_uri` on behalf of the agent owner.
pub const PERM_UPDATE_URI: u32 = 0b0001;
/// Delegate may call `deregister` on behalf of the agent owner.
pub const PERM_DEREGISTER: u32 = 0b0010;
/// Delegate may call `transfer_owner` on behalf of the agent owner.
pub const PERM_TRANSFER: u32 = 0b0100;
/// All permissions combined.
pub const PERM_ALL: u32 = PERM_UPDATE_URI | PERM_DEREGISTER | PERM_TRANSFER;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    AgentNotFound = 1,
    AlreadyRegistered = 2,
    /// The delegate key has passed its `valid_until` timestamp. (#696)
    DelegateExpired = 3,
    /// The caller is not authorized (neither owner nor valid delegate). (#696)
    Unauthorized = 4,
    /// The delegate does not have the required permission bit set. (#696)
    InsufficientPermissions = 5,
    /// The agent has reached the maximum number of delegates allowed. (#1045)
    MaxDelegatesReached = 6,
    /// The supplied metadata URI is empty. (#782)
    UriEmpty = 7,
    /// The supplied metadata URI exceeds `MAX_METADATA_URI_LEN`. (#782)
    UriTooLong = 8,
    /// The supplied metadata URI is malformed (e.g. invalid UTF-8). (#782)
    InvalidUri = 9,
    /// The supplied metadata schema version is not supported. (#1093)
    UnsupportedSchemaVersion = 10,
    /// No delayed owner-key recovery is pending for this agent. (#1092)
    NoPendingRecovery = 11,
    /// The delayed recovery delay has not yet elapsed. (#1092)
    RecoveryDelayNotElapsed = 12,
    /// The supplied recovery delay is invalid (zero or above the maximum). (#1092)
    InvalidRecoveryDelay = 13,
    /// The requested pause scope is not a known subsystem. (#1095)
    UnknownPauseScope = 14,
    /// The supplied metadata content hash is malformed or has the wrong length. (#1088)
    InvalidContentHash = 15,
    /// The caller is not authorized to administer badge issuers. (#1089)
    NotAdmin = 16,
    /// The address is already an authorized badge issuer. (#1089)
    IssuerAlreadyAuthorized = 17,
    /// The address is not an authorized badge issuer. (#1089)
    IssuerNotAuthorized = 18,
    /// The requested badge page size is zero or exceeds `MAX_BADGE_PAGE_SIZE`. (#1090)
    InvalidPageSize = 19,
    /// The supplied badge query cursor is malformed or out of range. (#1090)
    InvalidCursor = 20,
    /// The agent's metadata revision counter is exhausted. (#1087)
    RevisionOverflow = 21,
}

/// Length in bytes of a metadata content hash (SHA-256). (#1088)
pub const CONTENT_HASH_LEN: u32 = 32;

/// Maximum number of badges returned in a single `list_badges` call. (#1090)
pub const MAX_BADGE_PAGE_SIZE: u32 = 50;

/// Lifecycle status of a capability badge. (#1090)
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub enum BadgeStatus {
    /// Badge is issued and not yet expired.
    Active = 0,
    /// Badge's `expires_at` has been reached.
    Expired = 1,
    /// Badge was revoked by its issuer.
    Revoked = 2,
}

/// A single item returned by the paginated badge query. (#1090)
#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct BadgePageItem {
    pub agent_id: u64,
    pub tag: Symbol,
    pub badge: Badge,
    pub status: BadgeStatus,
}

/// A page of badges plus the cursor to fetch the next page. (#1090)
#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct BadgePage {
    pub items: Vec<BadgePageItem>,
    /// Cursor to pass to the next `list_badges` call; `None` when exhausted.
    pub next_cursor: Option<u64>,
}

/// Current agent metadata schema version. (#1093)
pub const METADATA_SCHEMA_VERSION: u32 = 1;

/// Minimum supported agent metadata schema version. (#1093)
pub const MIN_METADATA_SCHEMA_VERSION: u32 = 1;

/// Maximum supported agent metadata schema version. (#1093)
pub const MAX_METADATA_SCHEMA_VERSION: u32 = 1;

/// Default delayed owner-key recovery delay in seconds (7 days). (#1092)
pub const DEFAULT_RECOVERY_DELAY: u64 = 7 * 24 * 60 * 60;

/// Maximum configurable delayed owner-key recovery delay in seconds (30 days). (#1092)
pub const MAX_RECOVERY_DELAY: u64 = 30 * 24 * 60 * 60;

/// Pause scope: agent registration. (#1095)
pub const PAUSE_SCOPE_REGISTER: Symbol = Symbol::short("register");
/// Pause scope: metadata URI updates. (#1095)
///
/// A string rather than a `Symbol` because the name exceeds the 9-character
/// limit for compile-time symbols.
pub const PAUSE_SCOPE_UPDATE_URI: &str = "update_uri";
/// Pause scope: ownership transfers. (#1095)
pub const PAUSE_SCOPE_TRANSFER: Symbol = Symbol::short("transfer");
/// Pause scope: delegate management. (#1095)
pub const PAUSE_SCOPE_DELEGATE: Symbol = Symbol::short("delegate");
/// Pause scope: capability badges. (#1095)
pub const PAUSE_SCOPE_BADGE: Symbol = Symbol::short("badge");
/// Pause scope: delayed owner-key recovery. (#1095)
pub const PAUSE_SCOPE_RECOVERY: Symbol = Symbol::short("recovery");

/// A registered agent in the MARC agent-identity registry.
#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct Agent {
    pub id: u64,
    pub owner: Address,
    pub uri: String,
    /// Explicit metadata schema version for this agent record. (#1093)
    pub schema_version: u32,
    /// Optional 32-byte content hash of the metadata referenced by `uri`. (#1088)
    pub content_hash: Option<soroban_sdk::BytesN<32>>,
}

/// An immutable snapshot of an agent's metadata at one revision. (#1087)
#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct MetadataRevision {
    /// 1-based, strictly increasing per agent.
    pub revision: u32,
    pub uri: String,
    pub schema_version: u32,
    pub content_hash: Option<soroban_sdk::BytesN<32>>,
    /// The owner that authorized this revision.
    pub updated_by: Address,
    /// Ledger timestamp (seconds) at which the revision was recorded.
    pub updated_at: u64,
}

/// A pending delayed owner-key recovery request. (#1092)
///
/// Recovery is opt-in: the current owner initiates it by nominating a
/// `new_owner`. The nomination only takes effect after `delay` seconds have
/// elapsed, during which the current owner may cancel it. Finalization must be
/// authorized by the nominated `new_owner`.
#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct PendingRecovery {
    pub new_owner: Address,
    pub initiated_at: u64,
    pub delay: u64,
}

// ---------------------------------------------------------------------------
// #696 — Delegate struct
// ---------------------------------------------------------------------------

/// A time-bounded delegate key that can act on behalf of an agent owner.
///
/// Designed for autonomous AI agents running on cloud workers that cannot
/// safely store master private keys. The owner grants a scoped `delegate_address`
/// (e.g. an ephemeral session key or a WebAuthn passkey-backed address) with
/// a specific `permissions` bitmask and an expiry timestamp.
///
/// Fields:
/// - `delegate_address` — the address authorised to act as a delegate.
/// - `valid_until`       — Unix timestamp (seconds) after which the delegate
///                         is considered expired and must not be accepted.
/// - `permissions`       — bitmask of allowed operations (see `PERM_*` constants).
#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct Delegate {
    pub delegate_address: Address,
    pub valid_until: u64,
    pub permissions: u32,
}

// ---------------------------------------------------------------------------
// #701 — Capability badge / verifiable credential
// ---------------------------------------------------------------------------

/// An on-chain capability attestation issued by an authorised issuer.
///
/// Badges certify an agent's specialisations (e.g. Code Auditing, Translation,
/// Market Making) with a benchmark `score` and an expiry. They are soulbound:
/// they are bound to the agent id and cannot be transferred independently of
/// the agent.
///
/// Fields:
/// - `issuer`     — the address that minted the badge; the only address
///                  allowed to revoke it.
/// - `tag`        — the capability symbol (e.g. `code_audit`).
/// - `score`      — issuer-attested benchmark score (0..=u32::MAX).
/// - `issued_at`  — Unix timestamp (seconds) at issuance.
/// - `expires_at` — Unix timestamp (seconds) after which the badge is inactive.
#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct Badge {
    pub issuer: Address,
    pub tag: Symbol,
    pub score: u32,
    pub issued_at: u64,
    pub expires_at: u64,
}

#[contracttype]
enum DataKey {
    NextId,
    RegisteredCount,
    Agent(u64),
    OwnerToId(Address),
    Version,
    Admin,
    /// Storage key for a delegate record: (agent_id, delegate_address). (#696)
    Delegate(u64, Address),
    /// Ordered list of delegate addresses for an agent, so ownership changes
    /// can invalidate them all. (#1045)
    DelegateIndex(u64),
    /// Storage key for a capability badge: (agent_id, tag). (#701)
    Badges(u64, Symbol),
    /// Admin-managed allowlist of addresses permitted to mint badges. (#701)
    AuthorizedIssuer(Address),
    /// Ordered badge tags stored for an agent so deregistration can remove them.
    BadgeTags(u64),
    /// #935 — pending proposed owner for the two-step ownership transfer.
    PendingOwner(u64),
    /// #1092 — pending delayed owner-key recovery for an agent.
    PendingRecovery(u64),
    /// #1092 — configured recovery delay (seconds).
    RecoveryDelay,
    /// #1095 — per-subsystem pause flag.
    Paused(Symbol),
    /// #1090 — global ordered index of badge tags for cursor-based queries.
    BadgeIndex(u64),
    /// #1090 — total number of badge index entries ever appended.
    BadgeIndexLen,
    /// #1087 — latest metadata revision number recorded for an agent.
    MetadataRevisionCount(u64),
    /// #1087 — metadata snapshot: (agent_id, revision).
    MetadataRevision(u64, u32),
}

// --- Events ---

/// Emitted when a new agent is registered.
#[contractevent]
pub struct Registered {
    #[topic]
    pub version: u32,
    #[topic]
    pub owner: Address,
    pub agent_id: u64,
}

/// Emitted when an agent owner updates their metadata URI.
#[contractevent]
pub struct UriUpdated {
    #[topic]
    pub version: u32,
    #[topic]
    pub owner: Address,
    pub agent_id: u64,
    /// Metadata revision created by this update. (#1087)
    pub revision: u32,
    /// Content hash of the new metadata, if supplied. (#1088)
    pub content_hash: Option<soroban_sdk::BytesN<32>>,
}

/// Emitted when an agent is removed from the registry.
#[contractevent]
pub struct AgentDeregistered {
    #[topic]
    pub version: u32,
    #[topic]
    pub owner: Address,
    pub agent_id: u64,
}

/// Emitted when an agent's owner address is transferred to a new wallet.
#[contractevent]
pub struct OwnerTransferred {
    #[topic]
    pub version: u32,
    #[topic]
    pub old_owner: Address,
    pub new_owner: Address,
    pub agent_id: u64,
}

/// #935 — Emitted when the current owner proposes a new owner for an agent.
/// The proposed new owner must call `accept_owner` to complete the transfer.
#[contractevent]
pub struct OwnerProposed {
    #[topic]
    pub version: u32,
    #[topic]
    pub current_owner: Address,
    pub proposed_owner: Address,
    pub agent_id: u64,
}

// --- #696 Delegate events ---

/// Emitted when a delegate is granted by an agent owner.
#[contractevent]
pub struct DelegateGranted {
    #[topic]
    pub version: u32,
    #[topic]
    pub owner: Address,
    pub agent_id: u64,
    pub delegate: Address,
    pub valid_until: u64,
    pub permissions: u32,
}

/// Emitted when a delegate is explicitly revoked by an agent owner.
#[contractevent]
pub struct DelegateRevoked {
    #[topic]
    pub version: u32,
    #[topic]
    pub owner: Address,
    pub agent_id: u64,
    pub delegate: Address,
}

// --- #701 Badge events ---

/// Emitted when a capability badge is minted for an agent.
#[contractevent]
pub struct BadgeIssued {
    #[topic]
    pub version: u32,
    #[topic]
    pub issuer: Address,
    pub agent_id: u64,
    pub tag: Symbol,
    pub score: u32,
    pub expires_at: u64,
}

/// Emitted when a capability badge is revoked by its issuer.
#[contractevent]
pub struct BadgeRevoked {
    #[topic]
    pub version: u32,
    #[topic]
    pub issuer: Address,
    pub agent_id: u64,
    pub tag: Symbol,
}

/// Emitted when the admin grants badge-issuer privileges to an address. (#1089)
#[contractevent]
pub struct IssuerGranted {
    #[topic]
    pub version: u32,
    #[topic]
    pub admin: Address,
    pub issuer: Address,
}

/// Emitted when the admin revokes badge-issuer privileges from an address. (#1089)
#[contractevent]
pub struct IssuerRevoked {
    #[topic]
    pub version: u32,
    #[topic]
    pub admin: Address,
    pub issuer: Address,
}

// --- #1092 Delayed owner-key recovery events ---

/// Emitted when the current owner initiates a delayed owner-key recovery.
#[contractevent]
pub struct RecoveryInitiated {
    #[topic]
    pub version: u32,
    #[topic]
    pub current_owner: Address,
    pub new_owner: Address,
    pub agent_id: u64,
    pub initiated_at: u64,
    pub delay: u64,
}

/// Emitted when the current owner cancels a pending delayed recovery.
#[contractevent]
pub struct RecoveryCancelled {
    #[topic]
    pub version: u32,
    #[topic]
    pub current_owner: Address,
    pub agent_id: u64,
}

/// Emitted when a delayed owner-key recovery is finalized after the delay.
#[contractevent]
pub struct RecoveryCompleted {
    #[topic]
    pub version: u32,
    #[topic]
    pub old_owner: Address,
    pub new_owner: Address,
    pub agent_id: u64,
}

// --- #1095 Pause status events ---

/// Emitted when a subsystem pause flag is changed.
#[contractevent]
pub struct PauseStatusChanged {
    #[topic]
    pub version: u32,
    #[topic]
    pub admin: Address,
    pub scope: Symbol,
    pub paused: bool,
}

#[contract]
pub struct AgentIdentityContract;

/// Validate a metadata URI against the contract's strict bounds. (#782)
///
/// Fuzz-resilience guard: every write path (`register`, `update_uri`) funnels
/// through this helper so oversized or malformed inputs are rejected with a
/// clean `Error` variant instead of an unhandled panic.
///
/// Checks, in order:
/// 1. Non-empty — `Error::UriEmpty`.
/// 2. Length within `MAX_METADATA_URI_LEN` — `Error::UriTooLong`.
/// 3. Valid UTF-8 — `Error::InvalidUri`.
fn validate_uri(env: &Env, uri: &String) {
    let len = uri.len();
    if len == 0 {
        panic_with_error!(env, Error::UriEmpty);
    }
    if len > MAX_METADATA_URI_LEN {
        panic_with_error!(env, Error::UriTooLong);
    }
    // `String::to_bytes` yields the raw byte buffer; `Bytes::to_array` is
    // bounded, so we validate UTF-8 by round-tripping through `str::from_utf8`.
    let bytes = uri.to_bytes();
    let mut buf = [0u8; MAX_METADATA_URI_LEN as usize];
    let n = bytes.len() as usize;
    bytes.copy_into_slice(&mut buf[..n]);
    if core::str::from_utf8(&buf[..n]).is_err() {
        panic_with_error!(env, Error::InvalidUri);
    }
}

/// Validate an agent metadata schema version. (#1093)
///
/// Rejects missing (zero) or unsupported versions with a clean contract error.
fn validate_schema_version(env: &Env, schema_version: u32) {
    if schema_version < MIN_METADATA_SCHEMA_VERSION || schema_version > MAX_METADATA_SCHEMA_VERSION {
        panic_with_error!(env, Error::UnsupportedSchemaVersion);
    }
}

/// Validate an optional metadata content hash. (#1088)
///
/// A `None` hash is always accepted (hash is optional). A `Some` hash must be
/// exactly `CONTENT_HASH_LEN` bytes; the fixed-width `BytesN` type guarantees
/// the length at the type level, so this helper documents and centralises the
/// check for future variable-length encodings.
fn validate_content_hash(
    env: &Env,
    hash: &Option<soroban_sdk::BytesN<32>>,
) {
    if let Some(h) = hash {
        if h.len() != CONTENT_HASH_LEN {
            panic_with_error!(env, Error::InvalidContentHash);
        }
    }
}

/// Append the agent's current metadata to its revision history and return the
/// new revision number. (#1087)
///
/// Callers must already have authorized `agent.owner`. Each revision has its
/// own storage entry, so the cost of an update does not grow with history.
fn record_metadata_revision(env: &Env, agent: &Agent) -> u32 {
    let storage = env.storage().persistent();
    let count_key = DataKey::MetadataRevisionCount(agent.id);
    let revision = storage
        .get::<_, u32>(&count_key)
        .unwrap_or(0)
        .checked_add(1)
        .unwrap_or_else(|| panic_with_error!(env, Error::RevisionOverflow));

    let revision_key = DataKey::MetadataRevision(agent.id, revision);
    storage.set(
        &revision_key,
        &MetadataRevision {
            revision,
            uri: agent.uri.clone(),
            schema_version: agent.schema_version,
            content_hash: agent.content_hash.clone(),
            updated_by: agent.owner.clone(),
            updated_at: env.ledger().timestamp(),
        },
    );
    storage.extend_ttl(&revision_key, LEDGER_THRESHOLD, LEDGER_BUMP);
    storage.set(&count_key, &revision);
    storage.extend_ttl(&count_key, LEDGER_THRESHOLD, LEDGER_BUMP);
    revision
}

/// Return whether the given scope is a known pausable subsystem. (#1095)
fn is_known_pause_scope(env: &Env, scope: &Symbol) -> bool {
    *scope == PAUSE_SCOPE_REGISTER
        || *scope == Symbol::new(env, PAUSE_SCOPE_UPDATE_URI)
        || *scope == PAUSE_SCOPE_TRANSFER
        || *scope == PAUSE_SCOPE_DELEGATE
        || *scope == PAUSE_SCOPE_BADGE
        || *scope == PAUSE_SCOPE_RECOVERY
}

#[contractimpl]
impl AgentIdentityContract {
    /// Initializer. Sets the contract admin address.
    /// Panics if the contract has already been initialized.
    ///
    /// The admin is the only address authorised to call `upgrade()` and to
    /// manage the badge issuer allowlist. This must be called once after
    /// deployment before any `upgrade` can be performed.
    pub fn init(env: Env, admin: Address) {
        admin.require_auth();
        if env.storage().instance().has(&DataKey::Admin) {
            panic!("already initialized");
        }
        env.storage().instance().set(&DataKey::Admin, &admin);
    }

    /// Upgrade the contract's WASM executable to a new hash.
    ///
    /// Only the current admin (set via `init`) may call this. After the call
    /// the contract immediately executes the new WASM for all future
    /// invocations while all persistent storage (agents, owner mappings, etc.)
    /// is preserved unchanged.
    ///
    /// # Panics
    /// - `"not initialized"` if `init()` has never been called.
    /// - `"not admin"` if `admin` does not match the stored admin.
    pub fn upgrade(env: Env, admin: Address, new_wasm_hash: soroban_sdk::BytesN<32>) {
        admin.require_auth();
        let current_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        if admin != current_admin {
            panic!("not admin");
        }
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }

    /// Register a new agent owned by `owner`. Caller must sign for `owner`.
    /// Returns the newly-assigned sequential agent id (starts at 1).
    ///
    /// # ID Semantics
    ///
    /// Agent IDs are **append-only**. Once assigned, an ID is never reused,
    /// even if the corresponding agent is later deregistered. `next_id`
    /// therefore represents the total number of registrations ever performed,
    /// not the current number of active agents.
    ///
    /// # URI Bounds (#782)
    ///
    /// The `uri` is validated via `validate_uri`: empty, oversized, or
    /// malformed (non-UTF-8) inputs are rejected with a clean contract error.
    pub fn register(env: Env, owner: Address, uri: String) -> u64 {
        owner.require_auth();

        validate_uri(&env, &uri);
        validate_schema_version(&env, METADATA_SCHEMA_VERSION);
        validate_content_hash(&env, &None);

        if env
            .storage()
            .persistent()
            .has(&DataKey::OwnerToId(owner.clone()))
        {
            panic_with_error!(&env, Error::AlreadyRegistered);
        }

        let next: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1u64);

        let agent = Agent {
            id: next,
            owner: owner.clone(),
            uri,
            schema_version: METADATA_SCHEMA_VERSION,
            content_hash: None,
        };
        env.storage().persistent().set(&DataKey::Agent(next), &agent);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Agent(next), LEDGER_THRESHOLD, LEDGER_BUMP);
        record_metadata_revision(&env, &agent);
        env.storage()
            .persistent()
            .set(&DataKey::OwnerToId(owner.clone()), &next);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::OwnerToId(owner.clone()), LEDGER_THRESHOLD, LEDGER_BUMP);
        env.storage()
            .instance()
            .set(&DataKey::NextId, &next.checked_add(1).expect("agent id overflow"));

        let count: u32 = env
            .storage()
            .instance()
            .get(&DataKey::RegisteredCount)
            .unwrap_or(0u32);
        env.storage()
            .instance()
            .set(&DataKey::RegisteredCount, &count.checked_add(1).expect("count overflow"));

        Registered {
            version: EVENT_VERSION,
            owner,
            agent_id: next,
        }
        .publish(&env);

        next
    }

    /// Update the metadata URI of an agent. Caller must be the current owner.
    ///
    /// # URI Bounds (#782)
    ///
    /// The `new_uri` is validated via `validate_uri`: empty, oversized, or
    /// malformed (non-UTF-8) inputs are rejected with a clean contract error.
    ///
    /// Equivalent to `update_uri_with_hash` with no hash: any previously stored
    /// content hash is cleared and a new metadata revision is recorded.
    pub fn update_uri(env: Env, caller: Address, id: u64, new_uri: String) {
        Self::update_uri_with_hash(env, caller, id, new_uri, None);
    }

    /// Update the metadata URI of an agent together with a content hash.
    /// (#1088)
    ///
    /// Authorization: caller must be the current agent owner.
    ///
    /// The `new_uri` is validated exactly as in `update_uri`. The optional
    /// `content_hash` must be a 32-byte digest (`CONTENT_HASH_LEN`); passing
    /// `None` clears any previously stored hash. The hash is persisted on the
    /// agent record, exposed via `get_content_hash`, and included in the
    /// emitted `UriUpdated` event.
    ///
    /// Every successful call records a new metadata revision (#1087), even if
    /// the URI and hash are unchanged. A failed call records nothing.
    pub fn update_uri_with_hash(
        env: Env,
        caller: Address,
        id: u64,
        new_uri: String,
        content_hash: Option<soroban_sdk::BytesN<32>>,
    ) {
        caller.require_auth();

        validate_uri(&env, &new_uri);
        validate_schema_version(&env, METADATA_SCHEMA_VERSION);
        validate_content_hash(&env, &content_hash);

        let mut agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::AgentNotFound));
        if agent.owner != caller {
            panic!("not agent owner");
        }
        agent.uri = new_uri;
        agent.schema_version = METADATA_SCHEMA_VERSION;
        agent.content_hash = content_hash.clone();
        env.storage().persistent().set(&DataKey::Agent(id), &agent);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Agent(id), LEDGER_THRESHOLD, LEDGER_BUMP);
        let revision = record_metadata_revision(&env, &agent);

        UriUpdated {
            version: URI_UPDATED_EVENT_VERSION,
            owner: caller,
            agent_id: id,
            revision,
            content_hash,
        }
        .publish(&env);
    }

    /// Return the stored metadata content hash for an agent, if any. (#1088)
    ///
    /// Read-only: no authorization is required. Returns `None` if the agent
    /// does not exist or has no content hash recorded.
    pub fn get_content_hash(
        env: Env,
        id: u64,
    ) -> Option<soroban_sdk::BytesN<32>> {
        let agent: Option<Agent> = env.storage().persistent().get(&DataKey::Agent(id));
        agent.and_then(|a| a.content_hash)
    }

    /// Return the latest metadata revision number for an agent. (#1087)
    ///
    /// Read-only: no authorization is required. Returns `0` if no revision has
    /// been recorded, which includes agents that were never registered.
    pub fn metadata_revision(env: Env, id: u64) -> u32 {
        env.storage()
            .persistent()
            .get(&DataKey::MetadataRevisionCount(id))
            .unwrap_or(0)
    }

    /// Return the metadata snapshot recorded at `revision`, if any. (#1087)
    ///
    /// Read-only: no authorization is required. History outlives
    /// `deregister`, so this may return a snapshot for a removed agent.
    pub fn get_metadata_revision(env: Env, id: u64, revision: u32) -> Option<MetadataRevision> {
        env.storage()
            .persistent()
            .get(&DataKey::MetadataRevision(id, revision))
    }

    /// Return a page of metadata revisions in ascending order. (#1087)
    ///
    /// Read-only: no authorization is required. Starts at `start_revision`
    /// (`0` is treated as `1`); a start past the latest revision yields an
    /// empty page. `limit` must be in `1..=MAX_REVISION_PAGE_SIZE` or
    /// `Error::InvalidPageSize` is raised.
    pub fn list_metadata_revisions(
        env: Env,
        id: u64,
        start_revision: u32,
        limit: u32,
    ) -> Vec<MetadataRevision> {
        if limit == 0 || limit > MAX_REVISION_PAGE_SIZE {
            panic_with_error!(&env, Error::InvalidPageSize);
        }
        let start = start_revision.max(1);
        let end = Self::metadata_revision(env.clone(), id).min(start.saturating_add(limit - 1));
        let mut out = Vec::new(&env);
        for revision in start..=end {
            if let Some(record) = Self::get_metadata_revision(env.clone(), id, revision) {
                out.push_back(record);
            }
        }
        out
    }

    /// Remove an agent from the registry. Caller must be the current owner.
    /// Frees the OwnerToId slot so the same address can re-register later.
    ///
    /// Any capability badges associated with the agent are archived (removed)
    /// so that stale credentials cannot outlive the agent they attest to.
    ///
    /// Metadata history is retained (#1087): ids are never reused, so it stays
    /// unambiguous, and deleting it would make this call's cost unbounded.
    pub fn deregister(env: Env, caller: Address, id: u64) {
        caller.require_auth();
        let agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(id))
            .unwrap_or_else(|| panic!("agent not found"));
        if agent.owner != caller {
            panic!("not agent owner");
        }
        env.storage().persistent().remove(&DataKey::Agent(id));
        // Only remove the OwnerToId mapping if it still points to this agent.
        // If the owner has since re-registered (getting a new agent id), the
        // mapping now points to the newer agent and must NOT be wiped. This
        // prevents a stale or replayed deregister call from corrupting the
        // registry. (Fixes issue #321.)
        let current_id: Option<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::OwnerToId(agent.owner.clone()));
        if current_id == Some(id) {
            env.storage()
                .persistent()
                .remove(&DataKey::OwnerToId(agent.owner.clone()));
        }

        // #701 — archive/remove all badges bound to this agent so that
        // credentials cannot be resolved for a deregistered agent.
        let tags: Vec<Symbol> = env
            .storage()
            .persistent()
            .get(&DataKey::BadgeTags(id))
            .unwrap_or_else(|| Vec::new(&env));
        for tag in tags.iter() {
            env.storage().persistent().remove(&DataKey::Badges(id, tag));
        }
        env.storage().persistent().remove(&DataKey::BadgeTags(id));
        env.storage().persistent().remove(&DataKey::BadgeIndex(id));

        // #1045 — Clear any delegates bound to the deregistered agent.
        let delegates: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::DelegateIndex(id))
            .unwrap_or_else(|| Vec::new(&env));
        for delegate in delegates.iter() {
            env.storage()
                .persistent()
                .remove(&DataKey::Delegate(id, delegate));
        }
        env.storage().persistent().remove(&DataKey::DelegateIndex(id));

        let count: u32 = env
            .storage()
            .instance()
            .get(&DataKey::RegisteredCount)
            .unwrap_or(0u32);
        env.storage()
            .instance()
            .set(&DataKey::RegisteredCount, &count.saturating_sub(1));

        AgentDeregistered {
            version: EVENT_VERSION,
            owner: agent.owner,
            agent_id: id,
        }
        .publish(&env);
    }

    /// Propose a transfer of agent ownership to a new wallet (step 1 of 2).
    ///
    /// The current owner calls this to nominate `new_owner`. The nomination is
    /// stored under `DataKey::PendingOwner(id)`. The transfer is not final
    /// until the nominated address calls `accept_owner`.
    ///
    /// # Panics
    /// - `"agent not found"` if no agent exists for `id`.
    /// - `"not agent owner"` if `caller` is not the current owner.
    /// - `"new owner already registered"` if `new_owner` already owns an agent.
    ///
    /// Emits an `OwnerProposed` event.
    pub fn propose_owner(env: Env, caller: Address, id: u64, new_owner: Address) {
        caller.require_auth();
        let agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(id))
            .unwrap_or_else(|| panic!("agent not found"));
        if agent.owner != caller {
            panic!("not agent owner");
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::OwnerToId(new_owner.clone()))
        {
            panic_with_error!(&env, Error::AlreadyRegistered);
        }
        env.storage()
            .persistent()
            .set(&DataKey::PendingOwner(id), &new_owner);

        OwnerProposed {
            version: EVENT_VERSION,
            current_owner: caller,
            proposed_owner: new_owner,
            agent_id: id,
        }
        .publish(&env);
    }

    /// Accept a pending ownership transfer (step 2 of 2).
    ///
    /// The nominated address (set by a prior `propose_owner` call) calls this
    /// to complete the transfer. On success the caller becomes the new owner,
    /// all previous delegates are invalidated, and the pending nomination is
    /// cleared.
    ///
    /// # Panics
    /// - `"agent not found"` if no agent exists for `id`.
    /// - `"no pending transfer"` if `propose_owner` was never called for `id`.
    /// - `"not the proposed owner"` if `caller` is not the nominated address.
    /// - `"new owner already registered"` if `caller` already owns an agent
    ///   (double-registered between proposal and acceptance).
    ///
    /// Emits an `OwnerTransferred` event.
    pub fn accept_owner(env: Env, caller: Address, id: u64) {
        caller.require_auth();
        let mut agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(id))
            .unwrap_or_else(|| panic!("agent not found"));
        let pending: Address = env
            .storage()
            .persistent()
            .get(&DataKey::PendingOwner(id))
            .unwrap_or_else(|| panic!("no pending transfer"));
        if caller != pending {
            panic!("not the proposed owner");
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::OwnerToId(caller.clone()))
        {
            panic_with_error!(&env, Error::AlreadyRegistered);
        }

        // Clear the pending nomination.
        env.storage().persistent().remove(&DataKey::PendingOwner(id));

        // Update ownership mappings.
        env.storage()
            .persistent()
            .remove(&DataKey::OwnerToId(agent.owner.clone()));
        env.storage()
            .persistent()
            .set(&DataKey::OwnerToId(caller.clone()), &id);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::OwnerToId(caller.clone()), LEDGER_THRESHOLD, LEDGER_BUMP);
        let old_owner = agent.owner.clone();
        agent.owner = caller.clone();
        env.storage().persistent().set(&DataKey::Agent(id), &agent);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Agent(id), LEDGER_THRESHOLD, LEDGER_BUMP);

        // #1045 — Invalidate all delegates granted by the previous owner.
        let old_delegates: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::DelegateIndex(id))
            .unwrap_or_else(|| Vec::new(&env));
        for delegate in old_delegates.iter() {
            env.storage()
                .persistent()
                .remove(&DataKey::Delegate(id, delegate));
        }
        env.storage().persistent().remove(&DataKey::DelegateIndex(id));

        OwnerTransferred {
            version: EVENT_VERSION,
            old_owner,
            new_owner: caller,
            agent_id: id,
        }
        .publish(&env);
    }

    /// Deprecated — use `propose_owner` + `accept_owner` instead.
    ///
    /// This entry point previously combined both steps of an ownership
    /// transfer into a single transaction. It has been replaced by the safer
    /// two-step flow to prevent accidental or malicious misdirection of
    /// ownership. Calling this function will always panic with a migration
    /// note.
    ///
    /// # Migration
    /// Replace:
    /// ```
    /// contract.update_owner(caller, id, new_owner)
    /// ```
    /// With:
    /// ```
    /// // Step 1 (current owner):
    /// contract.propose_owner(caller, id, new_owner)
    /// // Step 2 (new owner, in a separate transaction):
    /// contract.accept_owner(new_owner, id)
    /// ```
    #[allow(unused_variables)]
    pub fn update_owner(env: Env, caller: Address, id: u64, new_owner: Address) {
        panic!(
            "update_owner is deprecated: use propose_owner + accept_owner (#935)"
        );
    }

    /// Deprecated alias for `update_owner`. See `update_owner` for the
    /// migration guide.
    #[allow(unused_variables)]
    pub fn transfer_owner(env: Env, caller: Address, id: u64, new_owner: Address) {
        panic!(
            "transfer_owner is deprecated: use propose_owner + accept_owner (#935)"
        );
    }

    // -----------------------------------------------------------------------
    // #696 — Delegate management (WebAuthn passkey / session key support)
    // -----------------------------------------------------------------------

    /// Grant a delegate key for an agent.
    ///
    /// The `owner` must sign the transaction. The delegate is stored under
    /// `DataKey::Delegate(agent_id, delegate_address)` with the supplied
    /// `valid_until` Unix timestamp and `permissions` bitmask.
    ///
    /// # Parameters
    /// - `owner`       — current agent owner; must authorize this call.
    /// - `agent_id`    — the agent the delegate will act for.
    /// - `delegate`    — address of the delegate key (ephemeral key or passkey address).
    /// - `ttl`         — seconds from the current ledger timestamp until expiry.
    /// - `permissions` — bitmask of `PERM_*` constants (e.g. `PERM_UPDATE_URI`).
    ///
    /// Emits a `DelegateGranted` event on success.
    const MAX_DELEGATES: u32 = 10;

    pub fn add_delegate(
        env: Env,
        owner: Address,
        agent_id: u64,
        delegate: Address,
        ttl: u64,
        permissions: u32,
    ) {
        owner.require_auth();

        // Enforce maximum number of delegates per agent.
        let index_key = DataKey::DelegateIndex(agent_id);
        let delegates: Vec<Address> = env
            .storage()
            .persistent()
            .get(&index_key)
            .unwrap_or_else(|| Vec::new(&env));
        if delegates.len() >= Self::MAX_DELEGATES as u32 {
            panic_with_error!(&env, Error::MaxDelegatesReached);
        }

        // Verify the agent exists and is owned by `owner`.
        let agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(agent_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::AgentNotFound));
        if agent.owner != owner {
            panic_with_error!(&env, Error::Unauthorized);
        }

        let now: u64 = env.ledger().timestamp();
        let valid_until: u64 = now.saturating_add(ttl);

        let record = Delegate {
            delegate_address: delegate.clone(),
            valid_until,
            permissions,
        };

        let key = DataKey::Delegate(agent_id, delegate.clone());
        env.storage().persistent().set(&key, &record);
        env.storage()
            .persistent()
            .extend_ttl(&key, LEDGER_THRESHOLD, LEDGER_BUMP);

        // #1045 — Track the delegate address so an ownership change can
        // invalidate every delegate granted by the previous owner.
        let index_key = DataKey::DelegateIndex(agent_id);
        let mut delegates: Vec<Address> = env
            .storage()
            .persistent()
            .get(&index_key)
            .unwrap_or_else(|| Vec::new(&env));
        let mut present = false;
        for existing in delegates.iter() {
            if existing == delegate {
                present = true;
                break;
            }
        }
        if !present {
            delegates.push_back(delegate.clone());
            env.storage().persistent().set(&index_key, &delegates);
            env.storage()
                .persistent()
                .extend_ttl(&index_key, LEDGER_THRESHOLD, LEDGER_BUMP);
        }

        DelegateGranted {
            version: EVENT_VERSION,
            owner,
            agent_id,
            delegate,
            valid_until,
            permissions,
        }
        .publish(&env);
    }

    /// Revoke a previously-granted delegate for an agent (owner-only).
    ///
    /// Removes the `DataKey::Delegate(agent_id, delegate)` entry from
    /// persistent storage. The delegate will no longer be accepted by
    /// `check_delegate`. Emits a `DelegateRevoked` event on success.
    pub fn revoke_delegate(env: Env, owner: Address, agent_id: u64, delegate: Address) {
        owner.require_auth();

        let agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(agent_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::AgentNotFound));
        if agent.owner != owner {
            panic_with_error!(&env, Error::Unauthorized);
        }

        let key = DataKey::Delegate(agent_id, delegate.clone());
        if env.storage().persistent().has(&key) {
            env.storage().persistent().remove(&key);
        }

        // #1045 — Drop the address from the delegate index as well.
        let index_key = DataKey::DelegateIndex(agent_id);
        let delegates: Vec<Address> = env
            .storage()
            .persistent()
            .get(&index_key)
            .unwrap_or_else(|| Vec::new(&env));
        let mut remaining: Vec<Address> = Vec::new(&env);
        for existing in delegates.iter() {
            if existing != delegate {
                remaining.push_back(existing);
            }
        }
        if remaining.is_empty() {
            env.storage().persistent().remove(&index_key);
        } else {
            env.storage().persistent().set(&index_key, &remaining);
            env.storage()
                .persistent()
                .extend_ttl(&index_key, LEDGER_THRESHOLD, LEDGER_BUMP);
        }

        DelegateRevoked {
            version: EVENT_VERSION,
            owner,
            agent_id,
            delegate,
        }
        .publish(&env);
    }

    /// Read a delegate record for a given (agent_id, delegate_address) pair.
    ///
    /// Returns `None` if no delegate is stored, or if the record has expired.
    /// Callers should use this for informational purposes; the contract itself
    /// enforces expiry inside `check_delegate`.
    pub fn get_delegate(env: Env, agent_id: u64, delegate: Address) -> Option<Delegate> {
        let key = DataKey::Delegate(agent_id, delegate);
        let record: Option<Delegate> = env.storage().persistent().get(&key);
        match record {
            Some(ref d) if d.valid_until > env.ledger().timestamp() => {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, LEDGER_THRESHOLD, LEDGER_BUMP);
                record
            }
            _ => None,
        }
    }

    /// List all delegate records for an agent, including expired ones. (#1091)
    ///
    /// Read-only: no authorization is required and no state is mutated.
    /// Returns the delegate addresses, permission masks and expiry timestamps
    /// for every delegate currently indexed for `agent_id`. Expired delegates
    /// are included so callers can inspect and clean them up; use
    /// `check_delegate` for authorization decisions.
    pub fn list_delegates(env: Env, agent_id: u64) -> Vec<Delegate> {
        let index_key = DataKey::DelegateIndex(agent_id);
        let addresses: Vec<Address> = env
            .storage()
            .persistent()
            .get(&index_key)
            .unwrap_or_else(|| Vec::new(&env));
        let mut out: Vec<Delegate> = Vec::new(&env);
        for addr in addresses.iter() {
            let key = DataKey::Delegate(agent_id, addr.clone());
            if let Some(record) = env.storage().persistent().get::<_, Delegate>(&key) {
                out.push_back(record);
            }
        }
        out
    }

    /// Inspect a single delegate's permissions and expiry. (#1091)
    ///
    /// Read-only: no authorization is required and no state is mutated.
    /// Unlike `get_delegate`, this returns the raw record even if it has
    /// expired, so callers can distinguish "never granted" (`None`) from
    /// "granted but expired" (`Some` with `valid_until <= now`).
    pub fn inspect_delegate(
        env: Env,
        agent_id: u64,
        delegate: Address,
    ) -> Option<Delegate> {
        env.storage()
            .persistent()
            .get(&DataKey::Delegate(agent_id, delegate))
    }

    /// Verify that `caller` is either the agent owner OR a non-expired delegate
    /// with at least `required_permission` bits set.
    ///
    /// Returns `Ok(())` if authorised, otherwise panics with:
    /// - `Error::AgentNotFound`           — agent does not exist
    /// - `Error::DelegateExpired`         — delegate record past `valid_until`
    /// - `Error::InsufficientPermissions` — delegate lacks the required bit
    /// - `Error::Unauthorized`            — caller is neither owner nor delegate
    pub fn check_delegate(
        env: Env,
        agent_id: u64,
        caller: Address,
        required_permission: u32,
    ) {
        let agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(agent_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::AgentNotFound));

        // Owner passes unconditionally.
        if agent.owner == caller {
            return;
        }

        // Check delegate record.
        let key = DataKey::Delegate(agent_id, caller.clone());
        let record: Option<Delegate> = env.storage().persistent().get(&key);

        match record {
            None => panic_with_error!(&env, Error::Unauthorized),
            Some(d) => {
                let now = env.ledger().timestamp();
                // #1045 — Expired at the exact boundary: a delegate is valid
                // only while `now < valid_until`.
                if now >= d.valid_until {
                    panic_with_error!(&env, Error::DelegateExpired);
                }
                if d.permissions & required_permission == 0 {
                    panic_with_error!(&env, Error::InsufficientPermissions);
                }
                // Valid non-expired delegate with sufficient permissions — pass.
            }
        }
    }

    // -----------------------------------------------------------------------
    // #701 — Capability badges / verifiable credentials
    // -----------------------------------------------------------------------

    /// Fetch an agent by its id. Returns `None` if no such agent exists.
    pub fn get_agent(env: Env, id: u64) -> Option<Agent> {
        let key = DataKey::Agent(id);
        let agent: Option<Agent> = env.storage().persistent().get(&key);
        if agent.is_some() {
            env.storage()
                .persistent()
                .extend_ttl(&key, LEDGER_THRESHOLD, LEDGER_BUMP);
        }
        agent
    }

    /// Fetch an agent directly by its owner address in a single call.
    ///
    /// Resolves the owner's agent id from the `OwnerToId` index and returns
    /// the full `Agent` record, or `None` if the owner has no registered
    /// agent. This avoids the two-call `agent_of` + `get_agent` round trip.
    pub fn get_agent_by_owner(env: Env, owner: Address) -> Option<Agent> {
        let key = DataKey::OwnerToId(owner);
        let agent_id: Option<u64> = env.storage().persistent().get(&key);
        match agent_id {
            Some(id) => Self::get_agent(env, id),
            None => None,
        }
    }

    /// Return the agent id owned by `owner`, or `None` if none is registered.
    pub fn agent_of(env: Env, owner: Address) -> Option<u64> {
        env.storage().persistent().get(&DataKey::OwnerToId(owner))
    }

    /// Return whether an owner currently has a registered agent.
    pub fn is_registered(env: Env, owner: Address) -> bool {
        env.storage().persistent().has(&DataKey::OwnerToId(owner))
    }

    /// Return a bounded page of agents, skipping deregistered IDs.
    pub fn list_agents(env: Env, start_id: u32, limit: u32) -> Vec<Agent> {
        if limit > MAX_AGENT_PAGE_SIZE {
            panic!("page limit exceeds maximum");
        }
        let next_id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
        let mut agents = Vec::new(&env);
        let mut id = start_id as u64;
        let mut included = 0u32;
        while id < next_id && included < limit {
            if let Some(agent) = Self::get_agent(env.clone(), id) {
                agents.push_back(agent);
                included += 1;
            }
            id += 1;
        }
        agents
    }

    // -----------------------------------------------------------------------
    // #1089 — Capability badge issuer administration
    // -----------------------------------------------------------------------

    /// Grant badge-issuer privileges to `issuer` (admin-only). (#1089)
    ///
    /// Authorization: caller must be the contract admin set via `init`.
    /// Rejects non-admin callers with `Error::NotAdmin` and duplicate grants
    /// with `Error::IssuerAlreadyAuthorized`. Emits an `IssuerGranted` event
    /// containing the acting admin and the target issuer.
    pub fn grant_issuer(env: Env, admin: Address, issuer: Address) {
        admin.require_auth();
        let current_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        if admin != current_admin {
            panic_with_error!(&env, Error::NotAdmin);
        }
        let key = DataKey::AuthorizedIssuer(issuer.clone());
        if env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::IssuerAlreadyAuthorized);
        }
        env.storage().persistent().set(&key, &true);
        env.storage()
            .persistent()
            .extend_ttl(&key, LEDGER_THRESHOLD, LEDGER_BUMP);

        IssuerGranted {
            version: EVENT_VERSION,
            admin,
            issuer,
        }
        .publish(&env);
    }

    /// Revoke badge-issuer privileges from `issuer` (admin-only). (#1089)
    ///
    /// Authorization: caller must be the contract admin set via `init`.
    /// Rejects non-admin callers with `Error::NotAdmin` and revoking an
    /// address that is not currently authorized with
    /// `Error::IssuerNotAuthorized`. Emits an `IssuerRevoked` event
    /// containing the acting admin and the target issuer.
    pub fn revoke_issuer(env: Env, admin: Address, issuer: Address) {
        admin.require_auth();
        let current_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        if admin != current_admin {
            panic_with_error!(&env, Error::NotAdmin);
        }
        let key = DataKey::AuthorizedIssuer(issuer.clone());
        if !env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::IssuerNotAuthorized);
        }
        env.storage().persistent().remove(&key);

        IssuerRevoked {
            version: EVENT_VERSION,
            admin,
            issuer,
        }
        .publish(&env);
    }

    /// Return whether `issuer` is currently authorized to mint badges. (#1089)
    ///
    /// Read-only: no authorization is required.
    pub fn is_authorized_issuer(env: Env, issuer: Address) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::AuthorizedIssuer(issuer))
    }

    // -----------------------------------------------------------------------
    // #1090 — Paginated badge queries
    // -----------------------------------------------------------------------

    /// Return a bounded, cursor-based page of badges. (#1090)
    ///
    /// Read-only: no authorization is required.
    ///
    /// `cursor` is an opaque offset into the global badge index; pass `None`
    /// to start from the beginning. `limit` must be in `1..=MAX_BADGE_PAGE_SIZE`
    /// or `Error::InvalidPageSize` is raised. A cursor beyond the end of the
    /// index raises `Error::InvalidCursor`. Each returned item carries its
    /// lifecycle `BadgeStatus` (`Active`, `Expired` or `Revoked`).
    pub fn list_badges(
        env: Env,
        cursor: Option<u64>,
        limit: u32,
    ) -> BadgePage {
        if limit == 0 || limit > MAX_BADGE_PAGE_SIZE {
            panic_with_error!(&env, Error::InvalidPageSize);
        }
        let total: u64 = env
            .storage()
            .instance()
            .get(&DataKey::BadgeIndexLen)
            .unwrap_or(0u64);
        let start = cursor.unwrap_or(0u64);
        if start > total {
            panic_with_error!(&env, Error::InvalidCursor);
        }

        let now = env.ledger().timestamp();
        let mut items: Vec<BadgePageItem> = Vec::new(&env);
        let mut idx = start;
        let mut taken = 0u32;
        while idx < total && taken < limit {
            let entry: Option<(u64, Symbol)> = env
                .storage()
                .persistent()
                .get(&DataKey::BadgeIndex(idx));
            if let Some((agent_id, tag)) = entry {
                if let Some(badge) = env
                    .storage()
                    .persistent()
                    .get::<_, Badge>(&DataKey::Badges(agent_id, tag.clone()))
                {
                    let status = if now >= badge.expires_at {
                        BadgeStatus::Expired
                    } else {
                        BadgeStatus::Active
                    };
                    items.push_back(BadgePageItem {
                        agent_id,
                        tag,
                        badge,
                        status,
                    });
                    taken += 1;
                }
            }
            idx += 1;
        }

        let next_cursor = if idx < total { Some(idx) } else { None };
        BadgePage {
            items,
            next_cursor,
        }
    }

    /// Return the total number of agents ever registered (append-only).
    pub fn registered_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::RegisteredCount)
            .unwrap_or(0u32)
    }

    /// Return the next agent id that will be assigned on the next `register`.
    pub fn next_id(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1u64)
    }

    /// Return the contract version marker.
    pub fn version(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::Version)
            .unwrap_or(0u32)
    }

    // -----------------------------------------------------------------------
    // #1092 — Delayed owner-key recovery (opt-in)
    // -----------------------------------------------------------------------

    /// Configure the delayed recovery delay in seconds (admin-only).
    ///
    /// The delay must be non-zero and at most `MAX_RECOVERY_DELAY`.
    pub fn set_recovery_delay(env: Env, admin: Address, delay: u64) {
        admin.require_auth();
        let current_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        if admin != current_admin {
            panic!("not admin");
        }
        if delay == 0 || delay > MAX_RECOVERY_DELAY {
            panic_with_error!(&env, Error::InvalidRecoveryDelay);
        }
        env.storage().instance().set(&DataKey::RecoveryDelay, &delay);
    }

    /// Return the configured recovery delay in seconds.
    pub fn recovery_delay(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::RecoveryDelay)
            .unwrap_or(DEFAULT_RECOVERY_DELAY)
    }

    /// Initiate a delayed owner-key recovery (current owner only).
    ///
    /// The current owner nominates `new_owner`. The nomination becomes
    /// finalizable only after the configured delay has elapsed. The current
    /// owner may cancel at any time before finalization.
    pub fn initiate_recovery(env: Env, caller: Address, id: u64, new_owner: Address) {
        caller.require_auth();
        let agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::AgentNotFound));
        if agent.owner != caller {
            panic_with_error!(&env, Error::Unauthorized);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::OwnerToId(new_owner.clone()))
        {
            panic_with_error!(&env, Error::AlreadyRegistered);
        }
        let delay = Self::recovery_delay(env.clone());
        let initiated_at = env.ledger().timestamp();
        let pending = PendingRecovery {
            new_owner: new_owner.clone(),
            initiated_at,
            delay,
        };
        let key = DataKey::PendingRecovery(id);
        env.storage().persistent().set(&key, &pending);
        env.storage()
            .persistent()
            .extend_ttl(&key, LEDGER_THRESHOLD, LEDGER_BUMP);

        RecoveryInitiated {
            version: EVENT_VERSION,
            current_owner: caller,
            new_owner,
            agent_id: id,
            initiated_at,
            delay,
        }
        .publish(&env);
    }

    /// Cancel a pending delayed recovery (current owner only).
    pub fn cancel_recovery(env: Env, caller: Address, id: u64) {
        caller.require_auth();
        let agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::AgentNotFound));
        if agent.owner != caller {
            panic_with_error!(&env, Error::Unauthorized);
        }
        let key = DataKey::PendingRecovery(id);
        if !env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::NoPendingRecovery);
        }
        env.storage().persistent().remove(&key);

        RecoveryCancelled {
            version: EVENT_VERSION,
            current_owner: caller,
            agent_id: id,
        }
        .publish(&env);
    }

    /// Finalize a pending delayed recovery (nominated new owner only).
    ///
    /// Rejects early finalization, stale/cancelled recoveries, and callers
    /// other than the nominated `new_owner`.
    pub fn finalize_recovery(env: Env, caller: Address, id: u64) {
        caller.require_auth();
        let mut agent: Agent = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::AgentNotFound));
        let key = DataKey::PendingRecovery(id);
        let pending: PendingRecovery = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, Error::NoPendingRecovery));
        if caller != pending.new_owner {
            panic_with_error!(&env, Error::Unauthorized);
        }
        let now = env.ledger().timestamp();
        let ready_at = pending.initiated_at.saturating_add(pending.delay);
        if now < ready_at {
            panic_with_error!(&env, Error::RecoveryDelayNotElapsed);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::OwnerToId(caller.clone()))
        {
            panic_with_error!(&env, Error::AlreadyRegistered);
        }

        env.storage().persistent().remove(&key);

        let old_owner = agent.owner.clone();
        env.storage()
            .persistent()
            .remove(&DataKey::OwnerToId(old_owner.clone()));
        env.storage()
            .persistent()
            .set(&DataKey::OwnerToId(caller.clone()), &id);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::OwnerToId(caller.clone()), LEDGER_THRESHOLD, LEDGER_BUMP);
        agent.owner = caller.clone();
        env.storage().persistent().set(&DataKey::Agent(id), &agent);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Agent(id), LEDGER_THRESHOLD, LEDGER_BUMP);

        // Invalidate all delegates granted by the previous owner.
        let old_delegates: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::DelegateIndex(id))
            .unwrap_or_else(|| Vec::new(&env));
        for delegate in old_delegates.iter() {
            env.storage()
                .persistent()
                .remove(&DataKey::Delegate(id, delegate));
        }
        env.storage().persistent().remove(&DataKey::DelegateIndex(id));

        RecoveryCompleted {
            version: EVENT_VERSION,
            old_owner,
            new_owner: caller,
            agent_id: id,
        }
        .publish(&env);
    }

    /// Return the pending recovery record for an agent, if any. (#1092)
    pub fn get_pending_recovery(env: Env, id: u64) -> Option<PendingRecovery> {
        env.storage().persistent().get(&DataKey::PendingRecovery(id))
    }

    // -----------------------------------------------------------------------
    // #1095 — Scoped pause status
    // -----------------------------------------------------------------------

    /// Set the pause flag for a subsystem scope (admin-only). (#1095)
    pub fn set_paused(env: Env, admin: Address, scope: Symbol, paused: bool) {
        admin.require_auth();
        let current_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        if admin != current_admin {
            panic!("not admin");
        }
        if !is_known_pause_scope(&env, &scope) {
            panic_with_error!(&env, Error::UnknownPauseScope);
        }
        env.storage()
            .instance()
            .set(&DataKey::Paused(scope.clone()), &paused);

        PauseStatusChanged {
            version: EVENT_VERSION,
            admin,
            scope,
            paused,
        }
        .publish(&env);
    }

    /// Return whether the given subsystem scope is paused. (#1095)
    ///
    /// Read-only: no authorization is required. Unknown scopes are rejected
    /// with `Error::UnknownPauseScope`.
    pub fn is_paused(env: Env, scope: Symbol) -> bool {
        if !is_known_pause_scope(&env, &scope) {
            panic_with_error!(&env, Error::UnknownPauseScope);
        }
        env.storage()
            .instance()
            .get(&DataKey::Paused(scope))
            .unwrap_or(false)
    }

    /// Return the pause status for every independently pausable subsystem.
    /// (#1095)
    ///
    /// Read-only: no authorization is required. The returned vector contains
    /// `(scope, paused)` pairs in a stable order.
    pub fn pause_status(env: Env) -> Vec<(Symbol, bool)> {
        let scopes = [
            PAUSE_SCOPE_REGISTER,
            Symbol::new(&env, PAUSE_SCOPE_UPDATE_URI),
            PAUSE_SCOPE_TRANSFER,
            PAUSE_SCOPE_DELEGATE,
            PAUSE_SCOPE_BADGE,
            PAUSE_SCOPE_RECOVERY,
        ];
        let mut out: Vec<(Symbol, bool)> = Vec::new(&env);
        for scope in scopes.iter() {
            let paused: bool = env
                .storage()
                .instance()
                .get(&DataKey::Paused(scope.clone()))
                .unwrap_or(false);
            out.push_back((scope.clone(), paused));
        }
        out
    }
}

#[cfg(test)]
mod test;
