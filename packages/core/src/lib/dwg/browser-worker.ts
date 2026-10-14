import { inspectDwgWasm, invokeDwgAbi, validateRequest } from './protocol.js';

declare const WYREUP_DWG_WASM_SHA256: string;
declare const WYREUP_DWG_WASM_BYTES: number;

async function localAsset(): Promise<Uint8Array<ArrayBuffer>> {
  const url = new URL('./decoder.wasm', import.meta.url);
  if (url.origin !== globalThis.location.origin) throw new Error('Invalid DWG asset origin.');
  const response = await fetch(url, { credentials: 'omit', redirect: 'error' });
  if (!response.ok || response.url !== url.href || !response.body)
    throw new Error('Invalid DWG asset response.');
  const declared = response.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 8 * 1024 * 1024))
    throw new Error('Invalid DWG asset size.');
  const bytes = new Uint8Array(WYREUP_DWG_WASM_BYTES);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value.length > bytes.length - offset)
        throw new Error('DWG asset exceeds its pinned length.');
      bytes.set(chunk.value, offset);
      offset += chunk.value.length;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (
    offset !== bytes.length ||
    Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('') !==
      WYREUP_DWG_WASM_SHA256
  )
    throw new Error('Invalid DWG asset integrity.');
  return bytes;
}

globalThis.addEventListener(
  'message',
  (event: MessageEvent<unknown>) => {
    void (async () => {
      let id = '';
      try {
        const request = validateRequest(event.data);
        id = request.id;
        const bytes = await localAsset();
        const { module } = inspectDwgWasm(bytes);
        const value = invokeDwgAbi(module, request.input, request.options);
        globalThis.postMessage({ schema: 1, id, ok: true, value });
      } catch (cause) {
        const known =
          cause instanceof Error &&
          ['Invalid DWG options.', 'Invalid DWG signature.'].includes(cause.message);
        globalThis.postMessage({
          schema: 1,
          id,
          ok: false,
          error: known ? cause.message : 'DWG runtime or asset validation failed.',
        });
      }
    })();
  },
  { once: true },
);
