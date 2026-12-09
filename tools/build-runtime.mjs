import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { readFile, writeFile, readdir, mkdir, mkdtemp, rm, rename, copyFile, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { x as extract } from 'tar';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const name = process.argv[2];
if (!['onnxruntime-node', 'transformers'].includes(name)) throw new Error('Specify a reviewed runtime package');
const packageDir = join(root, 'packages', name);
const upstream = JSON.parse(await readFile(join(packageDir, 'UPSTREAM.json'), 'utf8'));
const vendor = join(packageDir, 'vendor');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const recipeFiles = ['tools/build-runtime.mjs', `packages/${name}/UPSTREAM.json`, `packages/${name}/NOTICE`];
if (name === 'onnxruntime-node') recipeFiles.push('packages/onnxruntime-node/src/install-utils.cjs', 'packages/onnxruntime-node/src/cuda-package.json', 'packages/onnxruntime-node/src/LICENSE', 'packages/onnxruntime-node/src/ThirdPartyNotices.txt');
const recipeHash = createHash('sha256');
for (const file of recipeFiles) recipeHash.update(file).update(await readFile(join(root, file)));
const recipe = recipeHash.digest('hex');

async function inventory(dir) {
  const files = {};
  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const file = join(current, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (!entry.isFile()) throw new Error(`Unexpected non-regular vendor entry: ${file}`);
      else if (relative(dir, file) !== 'BUILD-MANIFEST.json') {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(file)) hash.update(chunk);
        files[relative(dir, file).replaceAll('\\', '/')] = hash.digest('hex');
      }
    }
  }
  await visit(dir);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}

async function verify() {
  const manifest = JSON.parse(await readFile(join(vendor, 'BUILD-MANIFEST.json'), 'utf8'));
  if (manifest.recipe !== recipe || JSON.stringify(manifest.upstream) !== JSON.stringify(upstream)) {
    throw new Error('Runtime build recipe changed; rebuild before packing');
  }
  if (JSON.stringify(manifest.files) !== JSON.stringify(await inventory(vendor))) {
    throw new Error('Runtime artifact content differs from its build inventory');
  }
}

if (process.argv.includes('--verify')) {
  await verify();
  process.stdout.write(`Verified ${name} artifact\n`);
  process.exit(0);
}

const temp = await mkdtemp(join(packageDir, '.runtime-build-'));
try {
  const archive = join(temp, 'upstream.tgz');
  const cacheDir = join(root, '.cache/runtime-sources');
  await mkdir(cacheDir, { recursive: true });
  const cached = join(cacheDir, `${digest(upstream.integrity)}.tgz`);
  const existing = await stat(cached).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  let input;
  if (existing) input = createReadStream(cached);
  else {
    const response = await fetch(upstream.url, { redirect: 'error', signal: AbortSignal.timeout(300000) });
    if (!response.ok || !response.body) throw new Error(`Runtime source download failed: ${response.status}`);
    input = Readable.fromWeb(response.body);
  }
  const hash = createHash('sha512');
  let bytes = 0;
  await pipeline(input, new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > 300 * 1024 * 1024) return callback(new Error('Runtime source archive exceeds budget'));
      hash.update(chunk);
      callback(null, chunk);
    },
  }), createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
  if (`sha512-${hash.digest('base64')}` !== upstream.integrity) throw new Error('Runtime upstream integrity mismatch');
  if (!existing) await copyFile(archive, cached);
  const staged = join(temp, 'vendor');
  await mkdir(staged);
  const keep = file => {
    if (file === 'LICENSE' || file === 'NOTICE') return true;
    if (name === 'onnxruntime-node') {
      return file.startsWith('bin/') || file.startsWith('dist/') ||
        ['script/install.js', 'script/install-metadata.js', 'script/install-metadata-versions.js'].includes(file);
    }
    return file.startsWith('types/') || ['dist/transformers.node.mjs', 'dist/transformers.node.cjs',
      'dist/transformers.web.js'].includes(file);
  };
  let archiveViolation;
  await extract({ file: archive, cwd: staged, strip: 1, strict: true, filter(file, entry) {
    if (!file.startsWith('package/') || file.includes('\\') || file.split('/').includes('..')) {
      archiveViolation = 'Unexpected upstream archive path';
      return false;
    }
    if (!['File', 'Directory'].includes(entry.type)) {
      archiveViolation = 'Upstream archive contains links or special entries';
      return false;
    }
    const local = file.slice('package/'.length);
    return entry.type === 'Directory' || (keep(local) && !local.endsWith('.map'));
  } });
  if (archiveViolation) throw new Error(archiveViolation);
  const before = await inventory(staged);
  for (const file of Object.keys(before)) {
    if (!/\.(?:js|mjs|cjs|ts)$/.test(file)) continue;
    const absolute = join(staged, file);
    let source = await readFile(absolute, 'utf8');
    source = source.replace(/^\/\/[#@] sourceMappingURL=.*(?:\r?\n|$)/gm, '');
    if (name === 'onnxruntime-node' && file === 'script/install.js') {
      const needle = 'void installPackages(PACKAGES, INSTALL_MANIFESTS, INSTALL_METADATA.feeds);';
      if (source.split(needle).length !== 2) throw new Error('Native installer call preimage changed');
      source = source.replace(needle, `installPackages(PACKAGES, INSTALL_MANIFESTS, INSTALL_METADATA.feeds).catch(error => {
  if (INSTALL_FLAG === undefined) {
    console.warn('Optional CUDA installation skipped; CPU remains available: ' + error.message);
  } else {
    console.error('Requested CUDA installation failed: ' + error.message);
    process.exitCode = 1;
  }
});`);
    }
    if (name === 'transformers' && /^dist\/transformers\.node\.(mjs|cjs)$/.test(file)) {
      const needle = '"onnxruntime-node"';
      if (source.split(needle).length !== 2) throw new Error(`Native import preimage changed: ${file}`);
      source = source.replace(needle, '"@wyreup/onnxruntime-node"');
      if (file.endsWith('.mjs')) {
        const tensorImport = 'import { Tensor } from "onnxruntime-common";';
        if (source.split(tensorImport).length !== 2) throw new Error(`Tensor import preimage changed: ${file}`);
        source = source.replace(tensorImport, 'import { Tensor } from "@wyreup/onnxruntime-node";');
      } else {
        const tensorImport = 'require("onnxruntime-common")';
        if (source.split(tensorImport).length !== 2) throw new Error(`Tensor require preimage changed: ${file}`);
        source = source.replace(tensorImport, 'require("@wyreup/onnxruntime-node")');
      }
    }
    if (/(?:require\(|from\s*)['"]\.\.?\/[^'"\n]*package\.json['"]/.test(source)) {
      throw new Error(`Vendor entry references an omitted package manifest: ${file}`);
    }
    await writeFile(absolute, source);
    if (/\.(js|mjs|cjs)$/.test(file)) execFileSync(process.execPath, ['--check', absolute]);
  }
  if (name === 'onnxruntime-node') {
    for (const file of ['LICENSE', 'ThirdPartyNotices.txt']) {
      await copyFile(join(packageDir, 'src', file), join(staged, file));
    }
    const target = join(staged, 'script/install-utils.js');
    await writeFile(target, await readFile(join(packageDir, 'src/install-utils.cjs')));
    execFileSync(process.execPath, ['--check', target]);
    await writeFile(join(staged, 'script/cuda-package.json'), await readFile(join(packageDir, 'src/cuda-package.json')));
    for (const platform of ['darwin/arm64', 'linux/arm64', 'linux/x64', 'win32/arm64', 'win32/x64']) {
      if (!Object.keys(before).some(file => file.startsWith(`bin/napi-v6/${platform}/`) && file.endsWith('.node'))) {
        throw new Error(`Upstream lacks expected native CPU platform ${platform}`);
      }
    }
  }
  const files = await inventory(staged);
  if (!files.LICENSE) throw new Error('Runtime distribution is missing its license');
  await writeFile(join(staged, 'BUILD-MANIFEST.json'), JSON.stringify({ upstream, recipe, files,
    modifications: Object.keys(files).filter(file => before[file] !== files[file]).map(file => ({
      file, before: before[file] ?? null, after: files[file],
    })),
  }, null, 2) + '\n');
  // Only the generated package-owned directory is replaced; sources are separate.
  await rm(vendor, { recursive: true, force: true });
  await rename(staged, vendor);
  await verify();
  process.stdout.write(`Built ${name} from verified upstream archive (${Object.keys(files).length} files)\n`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
