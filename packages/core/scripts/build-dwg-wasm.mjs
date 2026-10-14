import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { resolve, isAbsolute, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const core = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const crate = join(core, 'wasm/dwg');
const argv = process.argv.slice(2);
const paths = {};
for (let index = 0; index < argv.length; index += 2) {
  const flag = argv[index],
    value = argv[index + 1];
  if (
    !['--out-dir', '--target-dir', '--sysroot'].includes(flag) ||
    paths[flag] ||
    !value ||
    !isAbsolute(value) ||
    /\s/.test(value)
  )
    throw new Error(
      'Use unique absolute --out-dir, --target-dir and --sysroot paths without whitespace.',
    );
  paths[flag] = resolve(value);
}
for (const flag of ['--out-dir', '--target-dir', '--sysroot'])
  if (!paths[flag]) throw new Error(`Missing ${flag}.`);
if (!process.env.CARGO_HOME || !isAbsolute(process.env.CARGO_HOME))
  throw new Error('Set an isolated absolute CARGO_HOME before building.');
const output = paths['--out-dir'];
assert.notEqual(output, paths['--target-dir']);
await mkdir(output, { recursive: true });
if ((await readdir(output)).length)
  throw new Error('DWG output directory must be empty; preserve previous artifacts.');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sourceLock = JSON.parse(await readFile(join(crate, 'source-lock.json'), 'utf8'));
const lockText = await readFile(join(crate, 'Cargo.lock'), 'utf8');
const lockEntries = lockText
  .split('[[package]]')
  .slice(1)
  .map((block) =>
    Object.fromEntries(
      [...block.matchAll(/^(name|version|checksum) = "([^"]+)"/gm)].map((match) => [
        match[1],
        match[2],
      ]),
    ),
  );
const registryEntries = lockEntries.filter((entry) => entry.checksum);
assert.equal(registryEntries.length, sourceLock.crates.length);
for (const pin of sourceLock.crates) {
  const entry = registryEntries.find(
    (item) => item.name === pin.name && item.version === pin.version,
  );
  assert.equal(entry?.checksum, pin.checksum);
  const archive = await readFile(
    join(
      process.env.CARGO_HOME,
      'registry/cache/index.crates.io-1949cf8c6b5b557f',
      `${pin.name}-${pin.version}.crate`,
    ),
  );
  assert.equal(hash(archive), pin.checksum);
}
for (const file of sourceLock.upstream.sourceFiles) {
  const bytes = await readFile(join(crate, 'third-party/ezdwg-core', file.path));
  assert.equal(bytes.length, file.bytes);
  assert.equal(hash(bytes), file.sha256);
}
const compiler = spawnSync('rustc', ['--version'], { encoding: 'utf8' });
if (compiler.status !== 0 || !compiler.stdout.startsWith('rustc 1.96.0 '))
  throw new Error('DWG requires the verified Rust 1.96.0 toolchain.');
await readdir(join(paths['--sysroot'], 'lib/rustlib/wasm32-unknown-unknown/lib'));
const rustflags = [
  `--sysroot=${paths['--sysroot']}`,
  '-C link-arg=--max-memory=268435456',
  '-C link-arg=--stack-first',
  '-C link-arg=-z',
  '-C link-arg=stack-size=1048576',
  `--remap-path-prefix=${crate}=/wyreup/dwg`,
  `--remap-path-prefix=${process.env.CARGO_HOME}=/wyreup/crates`,
].join(' ');
const compile = spawnSync(
  'cargo',
  [
    'build',
    '--offline',
    '--locked',
    '--release',
    '--target',
    'wasm32-unknown-unknown',
    '--manifest-path',
    join(crate, 'Cargo.toml'),
  ],
  {
    stdio: 'inherit',
    env: { ...process.env, CARGO_TARGET_DIR: paths['--target-dir'], RUSTFLAGS: rustflags },
  },
);
if (compile.status !== 0)
  throw new Error('DWG WASM compilation failed; artifacts are not accepted.');
const wasm = await readFile(
  join(paths['--target-dir'], 'wasm32-unknown-unknown/release/wyreup_dwg_wasm.wasm'),
);
const wasmHash = hash(wasm);
const defines = {
  WYREUP_DWG_WASM_SHA256: JSON.stringify(wasmHash),
  WYREUP_DWG_WASM_BYTES: String(wasm.length),
};
for (const [name, platform] of [
  ['node-host', 'node'],
  ['node-worker', 'node'],
  ['browser-host', 'browser'],
  ['browser-worker', 'browser'],
]) {
  const bundled = await build({
    entryPoints: [join(core, 'src/lib/dwg', `${name}.ts`)],
    bundle: true,
    write: false,
    format: 'esm',
    platform,
    target: 'es2022',
    define: defines,
    legalComments: 'none',
  });
  await writeFile(join(output, `${name}.js`), bundled.outputFiles[0].contents, { flag: 'wx' });
  const checked = spawnSync('node', ['--check', join(output, `${name}.js`)], { encoding: 'utf8' });
  if (checked.status !== 0) throw new Error(`Generated ${name}.js failed node --check.`);
}
await writeFile(join(output, 'decoder.wasm'), wasm, { flag: 'wx' });
const { inspectDwgWasm } = await import(pathToFileURL(join(output, 'node-host.js')).href);
const inspected = inspectDwgWasm(wasm);
const instance = new WebAssembly.Instance(inspected.module, {});
const memory = instance.exports.memory;
assert(memory instanceof WebAssembly.Memory);
assert.equal(memory.grow(4096 - inspected.initialPages), inspected.initialPages);
assert.equal(memory.buffer.byteLength, 268435456);
assert.throws(() => memory.grow(1), RangeError);

// The pinned stack-first linker output has one mutable i32 global: its initial stack pointer.
let position = 8;
const u32 = () => {
  let value = 0;
  for (let shift = 0; shift < 35; shift += 7) {
    const byte = wasm[position++];
    if (byte === undefined) throw new Error('Truncated WASM integer.');
    value += (byte & 127) * 2 ** shift;
    if (!(byte & 128)) return value;
  }
  throw new Error('Invalid WASM integer.');
};
const signed = () => {
  let value = 0,
    shift = 0,
    byte;
  do {
    byte = wasm[position++];
    if (byte === undefined || shift >= 35) throw new Error('Invalid WASM global initializer.');
    value += (byte & 127) * 2 ** shift;
    shift += 7;
  } while (byte & 128);
  return byte & 64 ? value - 2 ** shift : value;
};
const mutable = [];
while (position < wasm.length) {
  const section = wasm[position++],
    length = u32(),
    end = position + length;
  if (section === 6) {
    const count = u32();
    for (let index = 0; index < count; index++) {
      const type = wasm[position++],
        mutability = wasm[position++],
        opcode = wasm[position++];
      assert.equal(type, 0x7f);
      assert.equal(opcode, 0x41);
      const value = signed();
      assert.equal(wasm[position++], 0x0b);
      if (mutability === 1) mutable.push(value);
    }
    assert.equal(position, end);
  }
  assert(end <= wasm.length);
  position = end;
}
assert.deepEqual(mutable, [1048576]);
const assets = [];
for (const name of [
  'decoder.wasm',
  'node-host.js',
  'node-worker.js',
  'browser-host.js',
  'browser-worker.js',
]) {
  const bytes = await readFile(join(output, name));
  assets.push({
    name,
    bytes: bytes.length,
    gzipBytes: gzipSync(bytes).length,
    sha256: hash(bytes),
  });
}
const manifest = {
  schema: 1,
  stage: 'A',
  acceptedVersions: [],
  compiler: compiler.stdout.trim(),
  upstreamCommit: sourceLock.upstream.commit,
  sourceLockSha256: hash(await readFile(join(crate, 'source-lock.json'))),
  cargoLockSha256: hash(await readFile(join(crate, 'Cargo.lock'))),
  imports: WebAssembly.Module.imports(inspected.module),
  exports: WebAssembly.Module.exports(inspected.module),
  memory: {
    initialPages: inspected.initialPages,
    maximumPages: inspected.maximumPages,
    maximumGrowVerified: true,
    stackInitialBytes: mutable[0],
  },
  assets,
};
const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
const bytes = assets.reduce((sum, asset) => sum + asset.bytes, manifestBytes.length);
const gzipBytes = assets.reduce(
  (sum, asset) => sum + asset.gzipBytes,
  gzipSync(manifestBytes).length,
);
assert(bytes <= 8 * 1024 * 1024);
assert(gzipBytes <= 3 * 1024 * 1024);
assert(assets.length + 1 <= 10);
await writeFile(join(output, 'manifest.json'), manifestBytes, { flag: 'wx' });
await writeFile(
  join(output, 'THIRD-PARTY-NOTICES.txt'),
  await readFile(join(crate, 'THIRD-PARTY-NOTICES.txt')),
  { flag: 'wx' },
);
console.log(
  JSON.stringify({
    stage: 'A',
    runtimeAssets: assets.length + 1,
    bytes,
    gzipBytes,
    wasmSha256: wasmHash,
    memory: manifest.memory,
    producesSceneOrPdf: false,
  }),
);
