import {
  copyDwgInput,
  encodeBridgeOptions,
  validateStageAResult,
  DWG_DEADLINE_MS,
  type BridgeOptions,
  type DwgStageAResult,
} from './protocol.js';

export interface DwgBrowserOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
}

export function runDwgStageA(
  input: Uint8Array,
  bridge: BridgeOptions,
  options: DwgBrowserOptions = {},
): Promise<DwgStageAResult> {
  if (options.signal?.aborted) return Promise.reject(new Error('DWG operation cancelled.'));
  const deadline = options.deadlineMs ?? DWG_DEADLINE_MS;
  if (!Number.isInteger(deadline) || deadline < 1 || deadline > DWG_DEADLINE_MS)
    return Promise.reject(new Error('Invalid DWG deadline.'));
  let bytes: Uint8Array, encoded: Uint8Array;
  try {
    bytes = copyDwgInput(input);
    encoded = encodeBridgeOptions(bridge);
  } catch {
    return Promise.reject(new Error('Invalid DWG input or options.'));
  }
  const url = new URL('./browser-worker.js', import.meta.url);
  if (url.origin !== location.origin)
    return Promise.reject(new Error('DWG worker must be same-origin.'));
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    let worker: Worker | undefined;
    let settled = false;
    const finish = (error?: Error, value?: DwgStageAResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancelled);
      if (worker) {
        worker.removeEventListener('message', received);
        worker.removeEventListener('error', failed);
        worker.removeEventListener('messageerror', failed);
        worker.terminate();
        worker = undefined;
      }
      if (error) reject(error);
      else if (value) resolve(value);
      else reject(new Error('DWG worker returned no result.'));
    };
    const cancelled = () => finish(new Error('DWG operation cancelled.'));
    const failed = () => finish(new Error('DWG worker runtime failed.'));
    const received = (event: MessageEvent<unknown>) => {
      const message = event.data;
      if (settled || !message || typeof message !== 'object' || Array.isArray(message)) return;
      const reply = message as Record<string, unknown>;
      if (reply.id !== id) return;
      if (reply.schema !== 1) {
        finish(new Error('Invalid DWG worker response.'));
        return;
      }
      try {
        if (reply.ok === true && Object.keys(reply).sort().join(',') === 'id,ok,schema,value')
          finish(undefined, validateStageAResult(reply.value));
        else if (
          reply.ok === false &&
          Object.keys(reply).sort().join(',') === 'error,id,ok,schema' &&
          typeof reply.error === 'string' &&
          [
            'Invalid DWG options.',
            'Invalid DWG signature.',
            'DWG runtime or asset validation failed.',
          ].includes(reply.error)
        )
          finish(new Error(reply.error));
        else finish(new Error('Invalid DWG worker response.'));
      } catch {
        finish(new Error('Invalid DWG worker response.'));
      }
    };
    const timer = setTimeout(
      () => finish(new Error('DWG operation exceeded 30-second budget.')),
      deadline,
    );
    options.signal?.addEventListener('abort', cancelled, { once: true });
    if (options.signal?.aborted) {
      cancelled();
      return;
    }
    try {
      worker = new Worker(url, { type: 'module', credentials: 'omit' });
      worker.addEventListener('message', received);
      worker.addEventListener('error', failed);
      worker.addEventListener('messageerror', failed);
      worker.postMessage({ schema: 1, id, input: bytes, options: encoded });
    } catch {
      finish(new Error('DWG worker could not start.'));
    }
  });
}
