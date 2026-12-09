import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadArtifacts } from './check-release-artifacts.mjs';
import { build } from 'esbuild';

const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const { artifacts } = await loadArtifacts('artifacts');
const scratch = await mkdtemp(path.join(tmpdir(), 'wyreup-consumers-'));
const npmCli = process.platform === 'win32'
  ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  : await realpath((await exec('which', ['npm'])).stdout.trim());
const pnpmCli = process.env.npm_execpath;
assert(pnpmCli?.includes('pnpm'), 'Run this check through pnpm check:consumers');
const entries = new Map(artifacts.map((artifact) => [artifact.name, artifact]));
let origin;
const server = createServer((request, response) => {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405).end(); return; }
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const artifact = entries.get(pathname.slice(1));
    if (artifact) {
      const body = JSON.stringify({ name: artifact.name, 'dist-tags': { latest: artifact.version }, versions: {
        [artifact.version]: { ...artifact.manifest, dist: { tarball: `${origin}/tar/${path.basename(artifact.file)}`, integrity: artifact.integrity } },
      } });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(request.method === 'HEAD' ? undefined : body);
      return;
    }
    const tarball = artifacts.find((entry) => pathname === `/tar/${path.basename(entry.file)}`);
    if (tarball) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      if (request.method === 'HEAD') response.end();
      else createReadStream(tarball.file).on('error', () => response.destroy()).pipe(response);
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not_found"}');
  } catch { response.writeHead(400).end(); }
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
origin = `http://127.0.0.1:${server.address().port}`;
const userConfig = path.join(scratch, 'user.npmrc');
await writeFile(userConfig, '');
const managerOptions = {
  env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key))),
    npm_config_cache: path.join(scratch, 'npm-cache'),
    npm_config_userconfig: userConfig,
    ONNXRUNTIME_NODE_INSTALL: 'skip',
  },
  maxBuffer: 16 * 1024 * 1024,
  timeout: 300_000,
};

async function run(cli, args, cwd) {
  try {
    return await exec(process.execPath, [cli, ...args], { ...managerOptions, cwd });
  } catch (error) {
    process.stderr.write(error.stdout ?? '');
    process.stderr.write(error.stderr ?? '');
    throw error;
  }
}

try {
  for (const [manager, cli] of [['npm', npmCli], ['pnpm', pnpmCli]]) {
    console.log(`${manager} ${(await run(cli, ['--version'], root)).stdout.trim()}`);
    for (const ignoreScripts of [false, true]) {
      for (const artifact of artifacts) {
        for (const withPeer of artifact.name === '@wyreup/core' ? [false, true] : [false]) {
          const directory = await mkdtemp(path.join(scratch, `${manager}-`));
          const dependencies = { [artifact.name]: artifact.version };
          if (withPeer) dependencies['@wyreup/transformers'] = entries.get('@wyreup/transformers').version;
          await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'wyreup-consumer-check', version: '1.0.0', private: true, type: 'module', dependencies }));
          await writeFile(path.join(directory, '.npmrc'), `registry=https://registry.npmjs.org/\n@wyreup:registry=${origin}/\nallow-scripts=@wyreup/onnxruntime-node\n`);
          if (manager === 'pnpm') {
            await writeFile(path.join(directory, 'pnpm-workspace.yaml'), "onlyBuiltDependencies:\n  - '@wyreup/onnxruntime-node'\n");
          }
          await run(cli, ['install', ...(ignoreScripts ? ['--ignore-scripts'] : []), ...(manager === 'npm' ? ['--no-fund'] : [])], directory);
          await run(cli, ['audit'], directory);
          if (manager === 'npm') await run(cli, ['ls', '--all'], directory);
          const lockfile = await readFile(path.join(directory, manager === 'npm' ? 'package-lock.json' : 'pnpm-lock.yaml'), 'utf8');
          assert(!/(@huggingface\/transformers|node_modules\/onnxruntime-node["/]|\badm-zip\b)/.test(lockfile), 'Unpatched upstream dependency remains in clean consumer');
          const smoke = path.join(directory, 'smoke.mjs');
          await copyFile(path.join(root, 'tools/package-consumer-smoke.mjs'), smoke);
          await exec(process.execPath, ['--check', smoke], { ...managerOptions, cwd: directory });
          const result = await exec(process.execPath, [smoke, artifact.name], { ...managerOptions, cwd: directory });
          process.stdout.write(result.stdout);
          const types = path.join(directory, 'consumer.mts');
          const typeChecks = {
            '@wyreup/core': "import { createDefaultRegistry } from '@wyreup/core';\ncreateDefaultRegistry();\n",
            '@wyreup/onnxruntime-node': "import { Tensor, InferenceSession } from '@wyreup/onnxruntime-node';\nnew Tensor('float32', new Float32Array([1]), [1]);\nvoid InferenceSession;\n",
            '@wyreup/transformers': "import { Tensor, pipeline } from '@wyreup/transformers';\nnew Tensor('float32', new Float32Array([1]), [1]);\nvoid pipeline;\n",
            '@wyreup/exceljs': "import ExcelJS from '@wyreup/exceljs';\nnew ExcelJS.Workbook();\n",
          };
          if (typeChecks[artifact.name]) {
            await writeFile(types, typeChecks[artifact.name]);
            await exec(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--target', 'ES2022', types], { ...managerOptions, cwd: directory });
          }
          if (['@wyreup/transformers', '@wyreup/exceljs'].includes(artifact.name)) {
            const contents = artifact.name === '@wyreup/transformers'
              ? "import { pipeline, Tensor } from '@wyreup/transformers'; console.log(pipeline, Tensor);"
              : "import { Workbook } from '@wyreup/exceljs'; console.log(new Workbook());";
            const browser = await build({ absWorkingDir: directory,
              stdin: { contents, resolveDir: directory, sourcefile: 'browser-consumer.mjs' },
              bundle: true, platform: 'browser', format: 'esm', write: false, logLevel: 'silent' });
            assert(browser.outputFiles[0]?.contents.length > 0, 'Packed browser entrypoint did not bundle');
          }
          console.log(`${manager} ${artifact.name}${withPeer ? ' with optional peer' : ''}: scripts ${ignoreScripts ? 'disabled' : 'enabled'}, audit and smoke passed`);
          await rm(directory, { recursive: true, force: true });
        }
      }
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
}
