/**
 * Payment-channel types for the agentic-commerce SDK module.
 *
 * Split from commerce.ts (#871) to keep each module under 400 lines.
 * Everything here is re-exported from commerce/index.ts so the public
 * API is unchanged.
 */

export type { ChannelVoucher } from "../paymentChannels.js";

/** An open payment-channel session with an in-memory voucher factory. */
export interface PaymentChannelSession {
  channelId: bigint;
  createVoucher: (paymentAmount: bigint) => import("../paymentChannels.js").ChannelVoucher;
}
