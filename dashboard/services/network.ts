/**
 * services/network.ts
 *
 * Network/RPC service helpers extracted from server.ts (#878).
 *
 * Provides the active-network resolver (read from the x-bear-network request
 * header), the RPC failover helper, and the cache-clear utility used by the
 * network-switcher endpoint. The composition root wires these into routes.
 */

import { type Request } from "express";
import { rpc, Keypair, Account, TransactionBuilder, BASE_FEE } from "@stellar/stellar-sdk";
import {
  NETWORKS,
  getNetworkPreset,
  resolveNetworkId,
  rpcUrls,
  cfg,
  type NetworkPreset,
  type NetworkId,
} from "../lib/config.js";

// ---------------------------------------------------------------------------
// Active-network resolution
// ---------------------------------------------------------------------------

/** Header name the dashboard client uses to request a specific network. */
export const NETWORK_HEADER = "x-bear-network";

/**
 * Resolve the network preset for a request by reading the x-bear-network
 * header. Falls back to the server's configured active network.
 */
export function getRequestNetwork(req: Request): NetworkPreset {
  const header = req.header(NETWORK_HEADER);
  return getNetworkPreset(header ?? null);
}

/**
 * Build the public-facing network info object (omits secret/internal fields).
 */
export function publicNetworkInfo(preset: NetworkPreset): Record<string, unknown> {
  return {
    id: preset.id,
    label: preset.label,
    rpcUrl: preset.rpcUrl,
    networkPassphrase: preset.networkPassphrase,
    identityContract: preset.identityContract,
    commerceContract: preset.commerceContract,
    usdcToken: preset.usdcToken,
    isMainnet: preset.isMainnet,
  };
}

// ---------------------------------------------------------------------------
// RPC failover
// ---------------------------------------------------------------------------

/** Per-network RPC server pool (lazily constructed). */
const rpcServers = new Map<string, rpc.Server[]>();

function getRpcServers(preset: NetworkPreset): rpc.Server[] {
  const key = preset.id;
  if (rpcServers.has(key)) return rpcServers.get(key)!;
  const servers = [
    new rpc.Server(preset.rpcUrl, { allowHttp: true }),
    ...rpcUrls
      .filter((url) => url !== preset.rpcUrl)
      .map((url) => new rpc.Server(url, { allowHttp: true })),
  ];
  rpcServers.set(key, servers);
  return servers;
}

/**
 * Try each configured RPC node in order, returning the first successful
 * result. Throws if all nodes fail.
 */
export async function withNetworkRpc<T>(
  preset: NetworkPreset,
  fn: (server: rpc.Server) => Promise<T>,
): Promise<T> {
  const servers = getRpcServers(preset);
  let lastError: unknown;
  for (const server of servers) {
    try {
      return await fn(server);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

/**
 * Convenience wrapper using the active cfg network.
 */
export async function withRpcFallback<T>(fn: (server: rpc.Server) => Promise<T>): Promise<T> {
  return withNetworkRpc(getNetworkPreset(), fn);
}

// ---------------------------------------------------------------------------
// Token decimals cache
// ---------------------------------------------------------------------------

const tokenDecimalsCache = new Map<string, number>();

export function clearTokenDecimalsCache(): void {
  tokenDecimalsCache.clear();
}

// ---------------------------------------------------------------------------
// Server-side caches invalidated on network switch
// ---------------------------------------------------------------------------

/** Clear all server-side per-network caches (called by /api/network/clear-cache). */
export function clearNetworkCaches(
  invalidateAgents: () => void,
  invalidateJobs: () => void,
  clearStatsCache: () => void,
): void {
  clearTokenDecimalsCache();
  invalidateAgents();
  invalidateJobs();
  clearStatsCache();
}

// ---------------------------------------------------------------------------
// Network preset listing for the switcher UI
// ---------------------------------------------------------------------------

export function listNetworks(): Array<Record<string, unknown>> {
  return Object.values(NETWORKS).map(publicNetworkInfo);
}
