/**
 * Generate the complete, fail-closed model manifest on stdout.
 *
 * Hugging Face repositories are resolved to immutable commit SHAs. LFS
 * objects reuse the SHA-256 published by the Hub API; ordinary repository
 * files and exact non-HF assets are streamed and hashed locally.
 *
 * Run:
 *   pnpm --filter @wyreup/worker-models populate-manifest
 */

import { createHash } from 'node:crypto';
import { HF_MODEL_SOURCES, MAX_OBJECT_SIZE, PINNED_ASSETS } from '../src/model-sources.js';

interface HfSibling {
  rfilename?: unknown;
  size?: unknown;
  lfs?: { sha256?: unknown; size?: unknown } | null;
}

interface HfModelResponse {
  sha?: unknown;
  siblings?: unknown;
}

interface ManifestEntry {
  sha256: string;
  bytes: number;
}

const QUIET = process.env['WYREUP_MANIFEST_QUIET'] === '1';

function progress(message: string): void {
  if (!QUIET) process.stderr.write(`${message}\n`);
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`${url} returned HTTP ${response.status}`);
  }
  return response;
}

async function hashUrl(url: string, expectedBytes?: number): Promise<ManifestEntry> {
  const response = await fetchOk(url);
  const body = response.body;
  if (!body) throw new Error(`${url} returned no response body`);
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_OBJECT_SIZE) throw new Error(`${url} exceeds the object-size ceiling`);
    hash.update(chunk);
  }
  if (expectedBytes !== undefined && bytes !== expectedBytes) {
    throw new Error(`${url} returned ${bytes} bytes; Hub metadata declared ${expectedBytes}`);
  }
  return { sha256: hash.digest('hex'), bytes };
}

async function loadHfModel(
  model: string,
  requiredFiles: readonly string[],
): Promise<{
  revision: string;
  entries: Array<[string, ManifestEntry]>;
}> {
  progress(`resolving ${model}`);
  const response = await fetchOk(
    `https://huggingface.co/api/models/${encodePath(model)}?blobs=true`,
  );
  const metadata: HfModelResponse = await response.json();
  if (typeof metadata.sha !== 'string' || !/^[0-9a-f]{40}$/.test(metadata.sha)) {
    throw new Error(`${model} did not return an immutable commit SHA`);
  }
  if (!Array.isArray(metadata.siblings)) throw new Error(`${model} returned no file listing`);

  const revision = metadata.sha;
  const entries: Array<[string, ManifestEntry]> = [];
  const required = new Set(requiredFiles);
  const siblings = metadata.siblings as HfSibling[];
  for (const sibling of siblings.sort((a, b) =>
    String(a.rfilename).localeCompare(String(b.rfilename)),
  )) {
    if (typeof sibling.rfilename !== 'string' || !required.has(sibling.rfilename)) continue;
    if (typeof sibling.size !== 'number' || !Number.isSafeInteger(sibling.size)) {
      throw new Error(`${model}/${sibling.rfilename} has no reliable byte size`);
    }
    if (sibling.size > MAX_OBJECT_SIZE) continue;

    const key = `${model}/resolve/main/${sibling.rfilename}`;
    const lfsSha = sibling.lfs?.sha256;
    const lfsSize = sibling.lfs?.size;
    if (typeof lfsSha === 'string' && /^[0-9a-f]{64}$/.test(lfsSha)) {
      if (lfsSize !== sibling.size) throw new Error(`${key} has inconsistent LFS size metadata`);
      entries.push([key, { sha256: lfsSha, bytes: sibling.size }]);
      continue;
    }

    progress(`  hashing ${sibling.rfilename}`);
    const url = `https://huggingface.co/${encodePath(model)}/resolve/${revision}/${encodePath(sibling.rfilename)}`;
    entries.push([key, await hashUrl(url, sibling.size)]);
  }
  const found = new Set(entries.map(([key]) => key.split('/resolve/main/')[1]));
  const missing = requiredFiles.filter((file) => !found.has(file));
  if (missing.length > 0) {
    throw new Error(`${model} is missing required files: ${missing.join(', ')}`);
  }
  return { revision, entries };
}

function writeObject(
  name: string,
  entries: Array<[string, string | ManifestEntry]>,
  valueType: string,
): void {
  process.stdout.write(
    `export const ${name}: Readonly<Record<string, ${valueType}>> = Object.freeze({\n`,
  );
  for (const [key, value] of entries) {
    process.stdout.write(`  ${JSON.stringify(key)}: ${JSON.stringify(value)},\n`);
  }
  process.stdout.write('});\n');
}

async function main(): Promise<void> {
  const revisions: Array<[string, string]> = [];
  const manifest: Array<[string, ManifestEntry]> = [];

  for (const source of HF_MODEL_SOURCES) {
    const resolved = await loadHfModel(source.model, source.files);
    revisions.push([source.model, resolved.revision]);
    manifest.push(...resolved.entries);
  }

  for (const asset of PINNED_ASSETS) {
    progress(`hashing ${asset.key}`);
    manifest.push([asset.key, await hashUrl(asset.upstreamUrl)]);
  }

  manifest.sort(([a], [b]) => a.localeCompare(b));
  process.stdout.write(
    '/** Generated by scripts/populate-manifest.ts. Do not edit by hand. */\n\n',
  );
  process.stdout.write(
    'export interface ManifestEntry {\n  sha256: string;\n  bytes: number;\n}\n\n',
  );
  writeObject('HF_REVISIONS', revisions, 'string');
  process.stdout.write('\n');
  writeObject('MANIFEST', manifest, 'ManifestEntry');
}

main().catch((error: unknown) => {
  process.stderr.write(
    `populate-manifest failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
