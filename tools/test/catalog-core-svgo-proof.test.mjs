import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { test } from 'vitest';
import { deriveGraphs, mapRelationships, recipe } from '../catalog-core-build-proof.mjs';

const checkout = fileURLToPath(new URL('../..', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const posix = file => file.split(path.sep).join('/');

test('SVGO proof joins installed maps to the lazy output and refuses unpinned origins', async () => {
  const config = await readFile(path.join(checkout, 'packages/core/tsup.config.ts'));
  const packageBytes = await readFile(path.join(checkout, 'packages/core/package.json'));
  const specification = recipe(ts, config, packageBytes);
  assert.throws(() => recipe(ts, Buffer.concat([config, Buffer.from('\n')]), packageBytes), /Unknown compiler recipe/);
  specification.configurations = specification.configurations.map(config => ({ ...config, entries: [config.entries[0]], formats: ['esm'] }));

  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'wyreup-svgo-proof-unit-')));
  try {
    const core = path.join(root, 'packages/core');
    const outputRoot = path.join(core, 'dist');
    const sourcePath = 'packages/core/src/index.ts';
    const source = "export const optimizer = () => import('svgo');\nexport { decodeHTML } from 'entities';\n";
    await mkdir(path.join(core, 'src'), { recursive: true });
    await symlink(await realpath(path.join(checkout, 'packages/core/node_modules')), path.join(core, 'node_modules'), 'dir');
    await writeFile(path.join(root, sourcePath), source);
    await writeFile(path.join(core, 'package.json'), packageBytes);
    const sourceInputs = [{ path: sourcePath, bytes: Buffer.byteLength(source), sha256: digest(source) }];
    const owners = new Map();
    const dependencies = {
      ts, deadlineAt: Date.now() + 30_000, logicalDirectories: [path.join(root, 'node_modules')],
      owners,
      async addTool(file) {
        file = await realpath(file);
        const packageRoot = posix(file).match(/^(.*\/node_modules\/\.pnpm\/[^/]+\/node_modules\/[^/]+)\//)?.[1];
        assert(packageRoot);
        if (!owners.has(packageRoot)) {
          const manifestPath = path.join(packageRoot, 'package.json');
          const manifestBytes = await readFile(manifestPath);
          const { name, version } = JSON.parse(manifestBytes);
          owners.set(packageRoot, { packageRoot, name, version, packageJson: { path: manifestPath, bytes: manifestBytes.length, sha256: digest(manifestBytes) }, toolPins: [] });
        }
        const { packageJson, toolPins } = owners.get(packageRoot);
        if (file !== packageJson.path && !toolPins.some(item => item.path === file)) {
          const bytes = await readFile(file);
          toolPins.push({ path: file, bytes: bytes.length, sha256: digest(bytes) });
        }
        return file;
      },
    };
    const derived = await deriveGraphs(root, root, specification, dependencies, sourceInputs);
    for (const graph of derived.graphs) {
      const files = graph.files.map(posix);
      assert(files.some(file => file.endsWith('/svgo/lib/svgo.js')));
      assert(!files.some(file => file.endsWith('/svgo/lib/svgo-node.js')));
      assert(files.some(file => file.endsWith('/css-what/dist/parse.js')));
      assert(files.some(file => file.includes('/entities/lib/')));
      assert(files.some(file => file.endsWith(graph.platform === 'browser' ? '/css-tree/dist/data.cjs' : '/css-tree/cjs/data.cjs')));
    }
    const origins = [...derived.bundledMapOrigins.keys()];
    const remote = origins.find(origin => origin.startsWith('https://') && origin.includes('/css-select/'));
    const physical = origins.find(origin => posix(origin).endsWith('/css-what/src/parse.ts'));
    assert(remote && physical);
    const physicalContent = await readFile(physical, 'utf8');
    const outputs = [];
    async function output(name, text, map) {
      for (const [filename, bytes] of [[name, text + '\n//# sourceMappingURL=' + path.basename(name) + '.map\n'], [name + '.map', JSON.stringify(map)]]) {
        await writeFile(path.join(outputRoot, filename), bytes);
        outputs.push({ path: filename, bytes: Buffer.byteLength(bytes), sha256: digest(bytes) });
      }
    }
    const map = sources => ({ version: 3, names: [], mappings: '', sources });
    for (const { platform } of specification.configurations) {
      const dir = path.join(outputRoot, platform);
      const graph = derived.graphs.find(graph => graph.platform === platform);
      const manifest = graph.files.find(file => posix(file).includes('/css-tree@2.3.1/') && posix(file).endsWith('/css-tree/package.json'));
      const data = graph.files.find(file => posix(file).endsWith(platform === 'browser' ? '/css-tree/dist/data.cjs' : '/mdn-data/css/at-rules.json'));
      if (platform === 'node') assert(manifest);
      assert(data);
      const sources = [physical, data, ...(manifest ? [manifest] : [])];
      await mkdir(dir, { recursive: true });
      await output(platform + '/index.js', "export const optimizer = () => import('./svgo-optimizer-UNIT.js');", { ...map(['../../src/index.ts']), sourcesContent: [source] });
      await output(platform + '/svgo-optimizer-UNIT.js', "import './decode-UNIT.js';\nexport const optimize = () => {};", {
        ...map([...sources.map(file => posix(path.relative(dir, file))), remote]),
        sourcesContent: [...await Promise.all(sources.map(file => readFile(file, 'utf8'))), null],
      });
      await output(platform + '/decode-UNIT.js', 'export const unitOnly = true;', map([remote]));
    }
    const validate = () => mapRelationships(root, outputs, specification, dependencies, derived, sourceInputs);
    const result = await validate();
    assert.equal(result.sourceRelationships.filter(item => item.descriptor === 'bundled-dependency-remote-map-v1').length, 4);
    assert.equal(result.sourceRelationships.filter(item => item.descriptor === 'bundled-dependency-physical-map-v1').length, 2);
    const cssTree = [...owners.values()].find(owner => owner.name === 'css-tree' && owner.version === '2.3.1');
    assert(result.sourceRelationships.some(item => item.input?.path === cssTree.packageJson.path));
    assert(!cssTree.toolPins.some(item => item.path === cssTree.packageJson.path));
    assert(result.sourceRelationships.some(item => posix(item.input?.path ?? '').endsWith('/mdn-data/css/at-rules.json')));
    cssTree.version = '2.3.2';
    await assert.rejects(validate(), /Unreviewed installed map source identity: css-tree@2\.3\.2\//);
    cssTree.version = '2.3.1';
    const remoteMap = path.join(outputRoot, 'browser/decode-UNIT.js.map');
    await writeFile(remoteMap, JSON.stringify(map([remote.replace('/src/', '/other/')])));
    await assert.rejects(validate(), /Incomplete output map: browser\/decode-UNIT.js/);
    await writeFile(remoteMap, JSON.stringify(map([remote])));
    const optimizerMap = path.join(outputRoot, 'browser/svgo-optimizer-UNIT.js.map');
    const physicalMap = JSON.parse(await readFile(optimizerMap, 'utf8'));
    assert.equal(physicalMap.sourcesContent[0], physicalContent);
    physicalMap.sourcesContent[0] = 'forged';
    await writeFile(optimizerMap, JSON.stringify(physicalMap));
    await assert.rejects(validate(), /Bundled physical map source content mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 40_000);
