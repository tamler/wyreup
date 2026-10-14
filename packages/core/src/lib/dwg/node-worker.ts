import { parentPort } from 'node:worker_threads';
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { inspectDwgWasm, invokeDwgAbi, validateRequest } from './protocol.js';

declare const WYREUP_DWG_WASM_SHA256: string;
declare const WYREUP_DWG_WASM_BYTES: number;

async function localAsset(): Promise<Uint8Array<ArrayBuffer>> {
  const file = await open(new URL('./decoder.wasm', import.meta.url), 'r');
  try {
    const shape = await file.stat();
    if (!shape.isFile() || shape.size !== WYREUP_DWG_WASM_BYTES || shape.size > 8 * 1024 * 1024)
      throw new Error('Invalid DWG asset.');
    const bytes = new Uint8Array(WYREUP_DWG_WASM_BYTES);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await file.read(bytes, offset, bytes.length - offset, offset);
      if (read.bytesRead === 0) throw new Error('Truncated DWG asset.');
      offset += read.bytesRead;
    }
    const tail = await file.read(new Uint8Array(1), 0, 1, offset);
    if (
      tail.bytesRead ||
      createHash('sha256').update(bytes).digest('hex') !== WYREUP_DWG_WASM_SHA256
    )
      throw new Error('Invalid DWG asset.');
    return bytes;
  } finally {
    await file.close();
  }
}

if (!parentPort) throw new Error('DWG worker requires an owned worker thread.');
const port = parentPort;
port.once('message', (message: unknown) => {
  void (async () => {
    let id = '';
    try {
      const request = validateRequest(message);
      id = request.id;
      const bytes = await localAsset();
      const { module } = inspectDwgWasm(bytes);
      const value = invokeDwgAbi(module, request.input, request.options);
      port.postMessage({ schema: 1, id, ok: true, value });
    } catch (cause) {
      const known =
        cause instanceof Error &&
        ['Invalid DWG options.', 'Invalid DWG signature.'].includes(cause.message);
      port.postMessage({
        schema: 1,
        id,
        ok: false,
        error: known ? cause.message : 'DWG runtime or asset validation failed.',
      });
    }
  })();
});
