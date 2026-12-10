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
    const toolPins = [];
    const dependencies = {
      ts, deadlineAt: Date.now() + 30_000, logicalDirectories: [path.join(root, 'node_modules')],
      owners: new Map([['unit-pins', { toolPins }]]),
      async addTool(file) {
        file = await realpath(file);
        if (!toolPins.some(item => item.path === file)) {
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
      await mkdir(dir, { recursive: true });
      await output(platform + '/index.js', "export const optimizer = () => import('./svgo-optimizer-UNIT.js');", { ...map(['../../src/index.ts']), sourcesContent: [source] });
      await output(platform + '/svgo-optimizer-UNIT.js', "import './decode-UNIT.js';\nexport const optimize = () => {};", { ...map([posix(path.relative(dir, physical)), remote]), sourcesContent: [physicalContent, null] });
      await output(platform + '/decode-UNIT.js', 'export const unitOnly = true;', map([remote]));
    }
    const validate = () => mapRelationships(root, outputs, specification, dependencies, derived, sourceInputs);
    const result = await validate();
    assert.equal(result.sourceRelationships.filter(item => item.descriptor === 'bundled-dependency-remote-map-v1').length, 4);
    assert.equal(result.sourceRelationships.filter(item => item.descriptor === 'bundled-dependency-physical-map-v1').length, 2);
    const remoteMap = path.join(outputRoot, 'browser/decode-UNIT.js.map');
    await writeFile(remoteMap, JSON.stringify(map([remote.replace('/src/', '/other/')])));
    await assert.rejects(validate(), /Incomplete output map: browser\/decode-UNIT.js/);
    await writeFile(remoteMap, JSON.stringify(map([remote])));
    const optimizerMap = path.join(outputRoot, 'browser/svgo-optimizer-UNIT.js.map');
    await writeFile(optimizerMap, JSON.stringify({ ...map([posix(path.relative(path.dirname(optimizerMap), physical)), remote]), sourcesContent: ['forged', null] }));
    await assert.rejects(validate(), /Bundled physical map source content mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 40_000);
