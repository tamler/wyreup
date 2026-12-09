import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createModelWorker, type WorkerConfig } from '../src/index.js';
import { HF_REVISIONS, MANIFEST } from '../src/manifest.js';
import { HF_MODEL_SOURCES, PINNED_ASSETS } from '../src/model-sources.js';

class TestDigestStream extends WritableStream<Uint8Array> {
  readonly digest: Promise<ArrayBuffer>;

  constructor(algorithm: string) {
    let resolve!: (value: ArrayBuffer) => void;
    let reject!: (reason: unknown) => void;
    const digest = new Promise<ArrayBuffer>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const hash = createHash(algorithm.toLowerCase().replace('-', ''));
    super({
      write(chunk) {
        hash.update(chunk);
      },
      close() {
        const value = hash.digest();
        resolve(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
      },
      abort(reason) {
        reject(reason);
      },
    });
    this.digest = digest;
  }
}

interface StoredObject {
  bytes: Uint8Array;
  contentType?: string;
  customMetadata?: Record<string, string>;
}

interface BucketHarness {
  bucket: R2Bucket;
  objects: Map<string, StoredObject>;
  putKeys: string[];
  putValues: unknown[];
  deleteKeys: string[];
  getKeys: string[];
}

const encoder = new TextEncoder();

function streamBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice());
      controller.close();
    },
  });
}

async function readPutValue(value: unknown): Promise<Uint8Array> {
  if (typeof value === 'string') return encoder.encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value instanceof ReadableStream) {
    return new Uint8Array(await new Response(value).arrayBuffer());
  }
  throw new Error(`Unsupported R2 test value: ${String(value)}`);
}

function r2Object(key: string, stored: StoredObject): R2ObjectBody {
  return {
    key,
    version: 'test-version',
    size: stored.bytes.byteLength,
    etag: 'test-etag',
    httpEtag: '"test-etag"',
    uploaded: new Date(0),
    httpMetadata: stored.contentType ? { contentType: stored.contentType } : undefined,
    customMetadata: stored.customMetadata,
    range: undefined,
    checksums: {} as R2Checksums,
    storageClass: 'Standard',
    body: streamBytes(stored.bytes),
    bodyUsed: false,
    arrayBuffer: () => Promise.resolve(stored.bytes.slice().buffer),
    text: () => Promise.resolve(new TextDecoder().decode(stored.bytes)),
    json: <T>() => Promise.resolve(JSON.parse(new TextDecoder().decode(stored.bytes)) as T),
    blob: () => Promise.resolve(new Blob([stored.bytes.slice()])),
  } as R2ObjectBody;
}

function makeBucket(initial: Iterable<[string, StoredObject]> = []): BucketHarness {
  const objects = new Map(initial);
  const putKeys: string[] = [];
  const putValues: unknown[] = [];
  const deleteKeys: string[] = [];
  const getKeys: string[] = [];

  const bucket = {
    get(key: string) {
      getKeys.push(key);
      const stored = objects.get(key);
      return Promise.resolve(stored ? r2Object(key, stored) : null);
    },
    async put(
      key: string,
      value: unknown,
      options?: {
        httpMetadata?: R2HTTPMetadata;
        customMetadata?: Record<string, string>;
      },
    ) {
      putKeys.push(key);
      putValues.push(value);
      objects.set(key, {
        bytes: await readPutValue(value),
        contentType: options?.httpMetadata?.contentType,
        customMetadata: options?.customMetadata,
      });
      return null;
    },
    delete(key: string) {
      deleteKeys.push(key);
      objects.delete(key);
      return Promise.resolve();
    },
    head: () => Promise.resolve(null),
    list: () => Promise.resolve({ objects: [], delimitedPrefixes: [], truncated: false }),
    createMultipartUpload: () => Promise.reject(new Error('unused')),
    resumeMultipartUpload: () => Promise.reject(new Error('unused')),
  } as unknown as R2Bucket;

  return { bucket, objects, putKeys, putValues, deleteKeys, getKeys };
}

function makeCtx(): ExecutionContext {
  return {
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
  } as unknown as ExecutionContext;
}

const TEST_KEY = 'Xenova/whisper-tiny/resolve/main/config.json';
const TEST_REVISION = '0123456789abcdef0123456789abcdef01234567';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function testConfig(expectedBody: string): WorkerConfig {
  return {
    manifest: {
      [TEST_KEY]: { sha256: sha256(expectedBody), bytes: encoder.encode(expectedBody).byteLength },
    },
    hfRevisions: { 'Xenova/whisper-tiny': TEST_REVISION },
    pinnedAssets: [],
    maxObjectSize: 1024,
  };
}

async function run(
  config: WorkerConfig,
  bucket: R2Bucket,
  path = `/${TEST_KEY}`,
  init?: RequestInit,
): Promise<Response> {
  return createModelWorker(config).fetch(
    new Request(`https://models.example${path}`, init),
    { MODELS: bucket } satisfies Env,
    makeCtx(),
  );
}

describe('generated manifest', () => {
  it('is non-empty and contains only complete integrity entries', () => {
    expect(Object.keys(MANIFEST).length).toBeGreaterThan(50);
    for (const [key, entry] of Object.entries(MANIFEST)) {
      expect(entry.sha256, key).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isSafeInteger(entry.bytes), key).toBe(true);
      expect(entry.bytes, key).toBeGreaterThan(0);
    }
  });

  it('pins every Hugging Face route to a commit SHA', () => {
    for (const key of Object.keys(MANIFEST).filter((candidate) =>
      candidate.includes('/resolve/main/'),
    )) {
      const model = key.split('/resolve/main/')[0];
      expect(HF_REVISIONS[model], model).toMatch(/^[0-9a-f]{40}$/);
    }
  });

  it('covers exactly the files declared by the browser tools', () => {
    const expectedKeys = [
      ...HF_MODEL_SOURCES.flatMap(({ model, files }) =>
        files.map((file) => `${model}/resolve/main/${file}`),
      ),
      ...PINNED_ASSETS.map(({ key }) => key),
    ].sort();

    expect(Object.keys(MANIFEST).sort()).toEqual(expectedKeys);
    expect(Object.keys(HF_REVISIONS).sort()).toEqual(
      HF_MODEL_SOURCES.map(({ model }) => model).sort(),
    );
  });
});

describe('worker model verification', () => {
  beforeEach(() => {
    const workerCrypto = {
      randomUUID: () => '00000000-0000-4000-8000-000000000000',
      DigestStream: TestDigestStream,
    };
    vi.stubGlobal('crypto', workerCrypto);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('rejects methods other than GET, HEAD, and OPTIONS', async () => {
    const bucket = makeBucket();
    const response = await run(testConfig('ok'), bucket.bucket, undefined, { method: 'POST' });
    expect(response.status).toBe(405);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
  });

  it('rejects paths absent from the exact manifest before reading R2 or fetching', async () => {
    const bucket = makeBucket();
    const upstreamFetch = vi.fn(() => Promise.resolve(new Response('unexpected')));
    vi.stubGlobal('fetch', upstreamFetch);

    const response = await run(
      testConfig('ok'),
      bucket.bucket,
      '/Xenova/whisper-tiny/resolve/main/not-listed.json',
    );

    expect(response.status).toBe(403);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(bucket.getKeys).toEqual([]);
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it.each([
    '/Xenova/whisper-tiny/resolve/main/%252e%252e/config.json',
    '/Xenova/whisper-tiny/resolve/main/model%2fother.bin',
    '/Xenova/whisper-tiny/resolve/main/%25%32%65%25%32%65/config.json',
    '/Xenova/whisper-tiny/resolve/main/model.bin%3fdownload=true',
  ])('rejects ambiguous encoded path %s', async (path) => {
    const bucket = makeBucket();
    const upstreamFetch = vi.fn(() => Promise.resolve(new Response('unexpected')));
    vi.stubGlobal('fetch', upstreamFetch);
    expect((await run(testConfig('ok'), bucket.bucket, path)).status).toBe(403);
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it('serves only R2 objects carrying the expected digest and byte size', async () => {
    const body = 'verified';
    const config = testConfig(body);
    const entry = config.manifest[TEST_KEY];
    const bucket = makeBucket([
      [
        TEST_KEY,
        {
          bytes: encoder.encode(body),
          contentType: 'application/json',
          customMetadata: { sha256: entry.sha256 },
        },
      ],
    ]);
    const upstreamFetch = vi.fn(() => Promise.resolve(new Response('unexpected')));
    vi.stubGlobal('fetch', upstreamFetch);

    const response = await run(config, bucket.bucket);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(body);
    expect(response.headers.get('X-Wyreup-Cache')).toBe('hit');
    expect(response.headers.get('ETag')).toBe(`"${entry.sha256}"`);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(response.headers.get('Cache-Control')).not.toContain('immutable');
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it('deletes an unverified R2 hit and replaces it with verified upstream bytes', async () => {
    const body = 'trusted';
    const config = testConfig(body);
    const bucket = makeBucket([
      [
        TEST_KEY,
        { bytes: encoder.encode('poison!'), customMetadata: { sha256: sha256('poison!') } },
      ],
    ]);
    const upstreamFetch = vi.fn(() =>
      Promise.resolve(
        new Response(body, {
          headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length) },
        }),
      ),
    );
    vi.stubGlobal('fetch', upstreamFetch);

    const response = await run(config, bucket.bucket);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(body);
    expect(response.headers.get('X-Wyreup-Cache')).toBe('miss');
    expect(bucket.deleteKeys).toContain(TEST_KEY);
    expect(bucket.objects.get(TEST_KEY)?.customMetadata?.['sha256']).toBe(
      config.manifest[TEST_KEY]?.sha256,
    );
  });

  it('fetches Hugging Face at the pinned commit instead of mutable main', async () => {
    const body = 'pinned';
    const bucket = makeBucket();
    const upstreamFetch = vi.fn(() =>
      Promise.resolve(new Response(body, { headers: { 'Content-Length': String(body.length) } })),
    );
    vi.stubGlobal('fetch', upstreamFetch);

    expect((await run(testConfig(body), bucket.bucket)).status).toBe(200);
    const requestedUrl = String((upstreamFetch.mock.calls as unknown[][])[0]?.[0]);
    expect(requestedUrl).toContain(`/resolve/${TEST_REVISION}/config.json`);
    expect(requestedUrl).not.toContain('/resolve/main/');
  });

  it('never serves or promotes bytes whose digest differs from the manifest', async () => {
    const config = testConfig('trusted');
    const bucket = makeBucket();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('altered', { headers: { 'Content-Length': '7' } }))),
    );

    const response = await run(config, bucket.bucket);

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('altered');
    expect(bucket.objects.has(TEST_KEY)).toBe(false);
    expect(bucket.putKeys).toHaveLength(1);
    expect(bucket.putKeys[0]).toMatch(/^__wyreup_staging\//);
    expect(bucket.deleteKeys.some((key) => key.startsWith('__wyreup_staging/'))).toBe(true);
  });

  it('rejects a declared byte size mismatch before writing to R2', async () => {
    const bucket = makeBucket();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response('trusted', { headers: { 'Content-Length': '99' } })),
      ),
    );

    const response = await run(testConfig('trusted'), bucket.bucket);

    expect(response.status).toBe(502);
    expect(bucket.putKeys).toEqual([]);
  });

  it('uses streams for both staging and promotion writes', async () => {
    const body = 'streamed';
    const bucket = makeBucket();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(body, { headers: { 'Content-Length': String(body.length) } })),
      ),
    );

    expect((await run(testConfig(body), bucket.bucket)).status).toBe(200);
    expect(bucket.putValues).toHaveLength(2);
    expect(bucket.putValues.every((value) => value instanceof ReadableStream)).toBe(true);
  });

  it('returns headers without a body for HEAD after verification', async () => {
    const body = 'head';
    const config = testConfig(body);
    const entry = config.manifest[TEST_KEY];
    const bucket = makeBucket([
      [TEST_KEY, { bytes: encoder.encode(body), customMetadata: { sha256: entry.sha256 } }],
    ]);

    const response = await run(config, bucket.bucket, undefined, { method: 'HEAD' });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(response.headers.get('Content-Length')).toBe(String(body.length));
  });
});
