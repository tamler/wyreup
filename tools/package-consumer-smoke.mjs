import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const target = process.argv[2];
const targetRequire = createRequire(require.resolve(target));
const load = async (resolver, name) => import(pathToFileURL(resolver.resolve(name)).href);
if (target === '@wyreup/cli') {
  const help = execFileSync(process.execPath, [require.resolve(target), '--help'], { encoding: 'utf8', timeout: 30_000 });
  assert(help.includes('Usage: wyreup'), 'Published CLI entrypoint did not print its command help');
}
if (target === '@wyreup/mcp') {
  const { Client } = await load(targetRequire, '@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await load(targetRequire, '@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'packed-consumer-check', version: '1.0.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({ command: process.execPath, args: [require.resolve(target)] });
  try {
    await client.connect(transport);
    const result = await client.listTools();
    assert(result.tools.length > 200, 'Published MCP entrypoint did not expose its tools');
  } finally {
    await client.close();
  }
}
let excelRequire;
let excelEntry;

if (['@wyreup/core', '@wyreup/cli', '@wyreup/mcp'].includes(target)) {
  const coreEntry = targetRequire.resolve('@wyreup/core');
  const core = await import(pathToFileURL(coreEntry).href);
  assert(core.createDefaultRegistry().toolsById.size > 200);
  const coreRequire = createRequire(coreEntry);
  excelEntry = coreRequire.resolve('@wyreup/exceljs');
  excelRequire = createRequire(excelEntry);
  const { PDFDocument } = await load(coreRequire, 'pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.addPage([72, 72]);
  const bytes = await pdf.save();
  const { getDocument, version } = await load(coreRequire, 'pdfjs-dist/legacy/build/pdf.mjs');
  assert(Number(version.split('.')[0]) >= 6, 'Old PDF.js runtime installed');
  const loadingTask = getDocument({ data: bytes, useSystemFonts: true });
  try {
    const document = await loadingTask.promise;
    assert.equal(document.numPages, 1);
  } finally {
    await loadingTask.destroy();
  }
}

if (target === '@wyreup/exceljs') {
  excelRequire = targetRequire;
  excelEntry = require.resolve(target);
}
if (excelRequire) {
  const ExcelJS = excelRequire(excelEntry);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Smoke');
  sheet.addRow(['secure workbook', 3]);
  sheet.addConditionalFormatting({ ref: 'B1', rules: [{ type: 'iconSet', iconSet: '3Triangles',
    cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }, { type: 'num', value: 2 }] }] });
  const bytes = await workbook.xlsx.writeBuffer();
  const archive = await excelRequire('jszip').loadAsync(bytes);
  const xml = await archive.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(xml, /\{[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\}/);
  const restored = new ExcelJS.Workbook();
  await restored.xlsx.load(bytes);
  assert.equal(restored.getWorksheet('Smoke').getCell('A1').value, 'secure workbook');
}

let transformer;
let transformerCjs;
let transformerRequire;
try {
  transformerRequire = createRequire(targetRequire.resolve('@wyreup/transformers'));
  const packageRoot = path.resolve(path.dirname(targetRequire.resolve('@wyreup/transformers')), '../..');
  const manifest = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
  transformer = await import(pathToFileURL(path.join(packageRoot, manifest.exports.node.import.default)).href);
  transformerCjs = transformerRequire('@wyreup/transformers');
} catch (error) {
  if (!['@wyreup/core', '@wyreup/onnxruntime-node', '@wyreup/exceljs'].includes(target)) throw error;
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}

if (transformer || target === '@wyreup/onnxruntime-node') {
  const resolver = transformerRequire ?? targetRequire;
  const nativeEntry = resolver.resolve('@wyreup/onnxruntime-node');
  const native = createRequire(nativeEntry)(nativeEntry);
  const common = createRequire(nativeEntry)('onnxruntime-common');
  assert.equal(native.Tensor, common.Tensor, 'Native runtime/common Tensor identity differs');
  const scalar = (field, value) => Buffer.from([field << 3, value]);
  const message = (field, value) => {
    const bytes = typeof value === 'string' ? Buffer.from(value) : Buffer.concat(value);
    assert(bytes.length < 128, 'Identity fixture exceeds one-byte protobuf length');
    return Buffer.concat([Buffer.from([(field << 3) | 2, bytes.length]), bytes]);
  };
  const valueInfo = (name) => [message(1, name), message(2, [message(1, [scalar(1, 1), message(2, [message(1, [scalar(1, 1)])])])])];
  const graph = [
    message(1, [message(1, 'input'), message(2, 'output'), message(4, 'Identity')]),
    message(2, 'consumer-identity'), message(11, valueInfo('input')), message(12, valueInfo('output')),
  ];
  const model = Buffer.concat([scalar(1, 8), message(7, graph), message(8, [scalar(2, 13)])]);
  const session = await native.InferenceSession.create(model, { executionProviders: ['cpu'] });
  try {
    const tensor = transformer
      ? new transformer.Tensor('float32', Float32Array.of(1.25), [1]).ort_tensor
      : new native.Tensor('float32', Float32Array.of(1.25), [1]);
    assert(tensor instanceof native.Tensor, 'Transformer uses a different Tensor backend');
    const result = await session.run({ input: tensor });
    assert.equal(result.output.data[0], 1.25);
    if (transformerCjs) {
      const cjsTensor = new transformerCjs.Tensor('float32', Float32Array.of(2.5), [1]).ort_tensor;
      assert(cjsTensor instanceof native.Tensor, 'CommonJS transformer uses a different Tensor backend');
      assert.equal((await session.run({ input: cjsTensor })).output.data[0], 2.5);
    }
  } finally { await session.release(); }
}

if (transformer) {
  const { default: sharp } = await load(transformerRequire, 'sharp');
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#123456' } }).png().toBuffer();
  const image = await transformer.RawImage.fromBlob(new Blob([png], { type: 'image/png' }));
  assert.deepEqual(image.size, [1, 1]);
}
console.log(`Packed consumer smoke passed: ${target}${transformer ? ' with native AI and image decoding' : ''}`);
