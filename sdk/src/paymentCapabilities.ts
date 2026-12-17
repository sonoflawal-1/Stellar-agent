import type { PaymentReceipt } from "./types.js";

export type FacilitatorCapability = {
  name: string;
  version?: string;
  schemes?: string[];
};

export type FacilitatorCapabilities = {
  network: string;
  capabilities: FacilitatorCapability[];
};

export function verifyPaymentReceipt(
  receipt: PaymentReceipt,
  expected: Pick<PaymentReceipt, "payTo" | "token" | "amount">,
): PaymentReceipt {
  if (!receipt.txHash || receipt.ledger < 1) throw new Error("Invalid payment receipt");
  if (receipt.payTo !== expected.payTo || receipt.token !== expected.token) {
    throw new Error("Payment receipt recipient or token does not match the request");
  }
  if (BigInt(receipt.amount) < BigInt(expected.amount)) {
    throw new Error("Payment receipt amount is below the requested amount");
  }
  return receipt;
}

export async function discoverFacilitatorCapabilities(
  facilitatorUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FacilitatorCapabilities> {
  const response = await fetchImpl(new URL("/capabilities", facilitatorUrl));
  if (!response.ok) throw new Error(`Facilitator capability discovery failed: ${response.status}`);
  const body = (await response.json()) as Partial<FacilitatorCapabilities>;
  if (typeof body.network !== "string" || !Array.isArray(body.capabilities)) {
    throw new Error("Facilitator returned an invalid capabilities response");
  }
  return { network: body.network, capabilities: body.capabilities };
}

const SECRET_KEYS = /authorization|api[-_]?key|token|secret|password|private[-_]?key/i;

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, SECRET_KEYS.test(key) ? "[REDACTED]" : redactSecrets(item)]),
  );
}

export function namespaceEvent(network: string, eventType: string): string {
  const normalizedNetwork = network.trim().toLowerCase();
  const normalizedType = eventType.trim();
  if (!normalizedNetwork || !normalizedType) throw new Error("Event network and type are required");
  return `${normalizedNetwork}:${normalizedType}`;
}
