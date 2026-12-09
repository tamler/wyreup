/**
 * models.wyreup.com — verified first-party model asset proxy.
 *
 * Public URLs retain the `/resolve/main/` shape expected by Transformers.js,
 * but Hugging Face is always fetched at the immutable commit recorded in the
 * generated manifest. A cold object is streamed to a private staging key,
 * hashed, and promoted to its public R2 key only after both its size and
 * SHA-256 match. Unverified bytes are never returned to a caller.
 */

import { HF_REVISIONS, MANIFEST, type ManifestEntry } from './manifest.js';
import { MAX_OBJECT_SIZE, PINNED_ASSETS } from './model-sources.js';

interface PinnedAsset {
  key: string;
  upstreamUrl: string;
}

export interface WorkerConfig {
  manifest: Readonly<Record<string, ManifestEntry>>;
  hfRevisions: Readonly<Record<string, string>>;
  pinnedAssets: readonly PinnedAsset[];
  maxObjectSize: number;
}

interface RouteMatch {
  upstreamUrl: string;
}

export interface ModelWorker {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response>;
}

const DEFAULT_CONFIG: WorkerConfig = {
  manifest: MANIFEST,
  hfRevisions: HF_REVISIONS,
  pinnedAssets: PINNED_ASSETS,
  maxObjectSize: MAX_OBJECT_SIZE,
};

const UPSTREAM_TIMEOUT_MS = 10 * 60 * 1000;
const STAGING_PREFIX = '__wyreup_staging/';

const BASE_HEADERS: Record<string, string> = {
  'Cache-Control': 'public, max-age=300',
  'CDN-Cache-Control': 'public, max-age=300',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

function errorResponse(body: string, status: number, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(BASE_HEADERS);
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((value, name) => headers.set(name, value));
  }
  return new Response(body, { status, headers });
}

function logError(event: string, key: string, error?: unknown): void {
  const errorMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string' || typeof error === 'number' || typeof error === 'boolean'
        ? String(error)
        : error === undefined
          ? undefined
          : 'Unknown error';
  console.error(
    JSON.stringify({
      event,
      key,
      error: errorMessage,
    }),
  );
}

/** Reject every path with ambiguous or multiple decoding interpretations. */
function canonicalKey(pathname: string): string | null {
  if (!pathname.startsWith('/')) return null;
  if (/%25|%(?:2e|2f|5c)/i.test(pathname)) return null;

  let key: string;
  try {
    key = decodeURIComponent(pathname.slice(1));
  } catch {
    return null;
  }

  if (key === '') return '';
  if (key.includes('\\') || key.includes('?') || key.includes('#')) return null;
  if ([...key].some((character) => character.charCodeAt(0) <= 31 || character === '\u007f')) {
    return null;
  }

  const segments = key.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null;
  }
  return key;
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

function routeRequest(key: string, config: WorkerConfig): RouteMatch | null {
  const hf = key.match(/^([^/]+\/[^/]+)\/resolve\/main\/(.+)$/);
  if (hf?.[1] && hf[2]) {
    const revision = config.hfRevisions[hf[1]];
    if (!revision || !/^[0-9a-f]{40}$/.test(revision)) return null;
    return {
      upstreamUrl: `https://huggingface.co/${encodePath(hf[1])}/resolve/${revision}/${encodePath(hf[2])}`,
    };
  }

  const asset = config.pinnedAssets.find((candidate) => candidate.key === key);
  return asset ? { upstreamUrl: asset.upstreamUrl } : null;
}

function contentTypeFor(path: string): string {
  if (path.endsWith('.wasm')) return 'application/wasm';
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.js')) return 'application/javascript';
  if (path.endsWith('.txt')) return 'text/plain';
  return 'application/octet-stream';
}

function verifiedObject(object: R2ObjectBody, entry: ManifestEntry): boolean {
  return object.size === entry.bytes && object.customMetadata?.['sha256'] === entry.sha256;
}

function responseHeaders(
  key: string,
  entry: ManifestEntry,
  cacheStatus: 'hit' | 'miss',
  contentType?: string,
): Headers {
  const headers = new Headers(BASE_HEADERS);
  headers.set('Content-Type', contentType ?? contentTypeFor(key));
  headers.set('Content-Length', String(entry.bytes));
  headers.set('ETag', `"${entry.sha256}"`);
  headers.set('X-Wyreup-Cache', cacheStatus);
  return headers;
}

function hexDigest(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Stream an upstream response through DigestStream and into a staging object.
 * TransformStream backpressure prevents the model from accumulating in Worker
 * memory while the R2 upload is in progress.
 */
async function stageAndHash(
  bucket: R2Bucket,
  stagingKey: string,
  body: ReadableStream<Uint8Array>,
  contentType: string,
  maxBytes: number,
): Promise<{ bytes: number; sha256: string }> {
  const workerCrypto = crypto as typeof crypto & { DigestStream: typeof DigestStream };
  const digestStream = new workerCrypto.DigestStream('SHA-256');
  const digestWriter = digestStream.getWriter();
  let bytes = 0;

  const verifiedInput = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      async transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > maxBytes) throw new Error(`object exceeded ${maxBytes} bytes`);
        await digestWriter.write(chunk);
        controller.enqueue(chunk);
      },
      async flush() {
        await digestWriter.close();
      },
    }),
  );

  try {
    await bucket.put(stagingKey, verifiedInput, {
      httpMetadata: { contentType },
      customMetadata: { state: 'unverified' },
    });
  } catch (error) {
    await digestWriter.abort(error).catch(() => undefined);
    throw error;
  }

  return { bytes, sha256: hexDigest(await digestStream.digest) };
}

async function fetchAndPromote(
  key: string,
  route: RouteMatch,
  entry: ManifestEntry,
  env: Env,
  maxObjectSize: number,
): Promise<R2ObjectBody | Response> {
  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(route.upstreamUrl, {
      cf: { cacheTtl: 0 },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    logError('model_upstream_fetch_failed', key, error);
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return errorResponse(
      timedOut ? 'Upstream fetch timed out' : 'Upstream fetch failed',
      timedOut ? 504 : 502,
    );
  }

  if (!upstreamResponse.ok) {
    logError('model_upstream_http_error', key, new Error(`HTTP ${upstreamResponse.status}`));
    return errorResponse('Upstream model asset unavailable', 502);
  }
  if (!upstreamResponse.body) return errorResponse('Upstream returned no body', 502);

  const declaredLength = upstreamResponse.headers.get('Content-Length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return errorResponse('Upstream returned an invalid content length', 502);
    }
    if (parsedLength > maxObjectSize) {
      return errorResponse('Upstream object exceeds the size limit', 413);
    }
    if (parsedLength !== entry.bytes) {
      logError(
        'model_upstream_size_mismatch',
        key,
        new Error(`expected ${entry.bytes}, received ${parsedLength}`),
      );
      return errorResponse('Upstream model asset failed verification', 502);
    }
  }

  const contentType = upstreamResponse.headers.get('Content-Type') ?? contentTypeFor(key);
  const stagingKey = `${STAGING_PREFIX}${entry.sha256}/${crypto.randomUUID()}`;

  try {
    const stagedDigest = await stageAndHash(
      env.MODELS,
      stagingKey,
      upstreamResponse.body,
      contentType,
      Math.min(maxObjectSize, entry.bytes),
    );
    if (stagedDigest.bytes !== entry.bytes || stagedDigest.sha256 !== entry.sha256) {
      logError(
        'model_upstream_digest_mismatch',
        key,
        new Error(`received ${stagedDigest.bytes} bytes with SHA-256 ${stagedDigest.sha256}`),
      );
      return errorResponse('Upstream model asset failed verification', 502);
    }

    const stagedObject = await env.MODELS.get(stagingKey);
    if (!stagedObject || stagedObject.size !== entry.bytes) {
      logError('model_staging_read_failed', key);
      return errorResponse('Model cache staging failed', 502);
    }

    await env.MODELS.put(key, stagedObject.body, {
      httpMetadata: { contentType },
      customMetadata: { sha256: entry.sha256 },
    });

    const promoted = await env.MODELS.get(key);
    if (!promoted || !verifiedObject(promoted, entry)) {
      await env.MODELS.delete(key).catch(() => undefined);
      logError('model_cache_promotion_failed', key);
      return errorResponse('Model cache promotion failed', 502);
    }
    return promoted;
  } catch (error) {
    logError('model_verification_failed', key, error);
    return errorResponse('Upstream model asset failed verification', 502);
  } finally {
    await env.MODELS.delete(stagingKey).catch((error: unknown) => {
      logError('model_staging_cleanup_failed', key, error);
    });
  }
}

export function createModelWorker(config: WorkerConfig = DEFAULT_CONFIG): ModelWorker {
  return {
    async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: BASE_HEADERS });
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return errorResponse('Method Not Allowed', 405, { Allow: 'GET, HEAD, OPTIONS' });
      }

      const key = canonicalKey(new URL(request.url).pathname);
      if (key === '') return errorResponse('Not Found', 404);
      if (key === null) {
        return errorResponse('Forbidden — path is not canonical', 403);
      }

      const entry = config.manifest[key];
      const route = routeRequest(key, config);
      if (!entry || !route || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
        return errorResponse('Forbidden — path is not in the verified model manifest', 403);
      }
      if (
        !Number.isSafeInteger(entry.bytes) ||
        entry.bytes < 0 ||
        entry.bytes > config.maxObjectSize
      ) {
        logError('model_manifest_entry_invalid', key);
        return errorResponse('Model manifest entry is invalid', 500);
      }

      let object = await env.MODELS.get(key);
      let cacheStatus: 'hit' | 'miss' = 'hit';
      if (object && !verifiedObject(object, entry)) {
        await env.MODELS.delete(key);
        object = null;
      }

      if (!object) {
        cacheStatus = 'miss';
        const fetched = await fetchAndPromote(key, route, entry, env, config.maxObjectSize);
        if (fetched instanceof Response) return fetched;
        object = fetched;
      }

      const headers = responseHeaders(key, entry, cacheStatus, object.httpMetadata?.contentType);
      if (request.method === 'HEAD') return new Response(null, { headers });
      return new Response(object.body, { headers });
    },
  };
}

export default createModelWorker();
