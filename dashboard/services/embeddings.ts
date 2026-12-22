/**
 * services/embeddings.ts
 *
 * Embeddings model service facade extracted from server.ts (#878).
 *
 * Re-exports the EmbeddingsCache from lib/embeddings.ts and provides
 * the singleton initialisation used by the composition root so that
 * route factories receive a fully-typed cache instance rather than
 * calling the lower-level library directly.
 */

export {
  createEmbeddingsCache,
  isEmbeddingsEnabled,
  getEmbeddingReadiness,
  EMBEDDING_MODEL_ID,
  EMBEDDING_DIMENSIONS,
  type EmbeddingsCache,
  type EmbeddingReadiness,
  type EmbeddingReadinessState,
} from "../lib/embeddings.js";

import { createEmbeddingsCache, isEmbeddingsEnabled, type EmbeddingsCache } from "../lib/embeddings.js";

let _cache: EmbeddingsCache | null = null;

/**
 * Return the singleton EmbeddingsCache. The cache is created lazily on the
 * first call; subsequent calls return the same instance.
 *
 * Respects the EMBEDDINGS_ENABLED environment variable; returns null when
 * embeddings are disabled so callers can skip the ML path entirely.
 */
export function getEmbeddingsCache(): EmbeddingsCache | null {
  if (!isEmbeddingsEnabled()) return null;
  if (_cache) return _cache;
  _cache = createEmbeddingsCache();
  return _cache;
}
