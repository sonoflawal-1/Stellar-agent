# Runbook: key rotation

**Alert:** suspected compromise of deployer, treasury, or JWT signing material.

## Steps

1. Revoke exposed secrets in vault; issue new deployer/treasury/JWT keys.
2. Rotate `JWT_SECRET` and `STELLAR_SERVER_SECRET` on dashboard; invalidate all sessions.
3. If contract admin key rotated, invoke contract admin transfer functions per deployment script docs.
4. Redeploy agents with updated env; verify registry heartbeats.
5. Post-mortem within 48h; update this runbook if gaps found.

**Dry-run:** rotate JWT in staging only; confirm all users must re-authenticate via SEP-0010.

## Payment-channel voucher signer rotation

### When to rotate

Rotate the voucher signer whenever the key that signs payment-channel vouchers is suspected to be compromised, exposed in logs/CI artifacts, or held by a departing operator. Rotation is also appropriate as a precautionary measure after any incident touching the payer's signing environment.

### Authorization rules

- Only the **channel payer** (the account that opened the payment channel) may call `rotate_voucher_signer`.
- Any other caller — including the current voucher signer, the channel payee, or the contract admin — must be rejected with an authorization error.
- The call must supply the new signer key; the contract records it as the only key whose vouchers are accepted from that point forward.

### Replay protection via nonce checkpoint

- The channel tracks a monotonically increasing voucher nonce. On rotation, the contract advances the nonce checkpoint to the current channel nonce (or the caller-supplied checkpoint, if higher), so that any voucher signed by the old key with a nonce at or below the checkpoint is rejected as a replay.
- Vouchers signed by the old key with a nonce above the checkpoint are also rejected, because the signer key itself is no longer the active signer.
- After rotation, only vouchers signed by the new signer key with a nonce strictly greater than the checkpoint are accepted. This prevents both replay of previously redeemed vouchers and reuse of any old-key voucher that was never submitted.

### Verification steps after rotation

1. Confirm the on-chain signer for the channel now equals the new key (query the channel state / signer getter).
2. Confirm the nonce checkpoint is at least the pre-rotation channel nonce.
3. Attempt to redeem a voucher signed by the old key (in staging or via a dry-run) and verify it is rejected.
4. Submit a fresh voucher signed by the new key with a nonce above the checkpoint and verify it settles successfully.
5. Confirm the old signer key is revoked in vault and no services still reference it.
6. Record the rotation (timestamp, channel id, old/new signer fingerprints) in the incident log and complete the post-mortem within 48h.