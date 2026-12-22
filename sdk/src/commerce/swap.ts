/**
 * Token swap and allowance types for the agentic-commerce SDK module.
 *
 * Split from commerce.ts (#871) to keep each module under 400 lines.
 * Everything here is re-exported from commerce/index.ts so the public
 * API is unchanged.
 *
 * Token approval (allowance + approve) is a prerequisite for job creation
 * when the caller's allowance to the commerce contract is insufficient.
 * These types are thin documentation aids; the actual implementation lives in
 * CommerceClient.
 */

/** Options accepted by token approval flow helpers. */
export interface TokenApprovalOptions {
  /**
   * Ledger sequence after which the approval expires on-chain.
   * When omitted, defaults to `currentLedger + 1000`.
   */
  expirationLedger?: number;
}
