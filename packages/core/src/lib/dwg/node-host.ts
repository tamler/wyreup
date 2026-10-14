import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import {
  copyDwgInput,
  encodeBridgeOptions,
  validateStageAResult,
  DWG_DEADLINE_MS,
  type BridgeOptions,
  type DwgStageAResult,
} from './protocol.js';
export { inspectDwgWasm } from './protocol.js';

export interface DwgNodeOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
}

export function runDwgStageA(
  input: Uint8Array,
  bridge: BridgeOptions,
  options: DwgNodeOptions = {},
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
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    let worker: Worker | undefined;
    let settled = false;
    const finish = async (error?: Error, value?: DwgStageAResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancelled);
      const owned = worker;
      worker = undefined;
      if (owned) {
        owned.removeAllListeners();
        try {
          await owned.terminate();
        } catch {
          error = new Error('DWG worker termination failed.');
        }
      }
      if (error) reject(error);
      else if (value) resolve(value);
      else reject(new Error('DWG worker returned no result.'));
    };
    const cancelled = () => {
      void finish(new Error('DWG operation cancelled.'));
    };
    const timer = setTimeout(() => {
      void finish(new Error('DWG operation exceeded 30-second budget.'));
    }, deadline);
    options.signal?.addEventListener('abort', cancelled, { once: true });
    if (options.signal?.aborted) {
      cancelled();
      return;
    }
    try {
      worker = new Worker(new URL('./node-worker.js', import.meta.url), {
        resourceLimits: {
          maxOldGenerationSizeMb: 128,
          maxYoungGenerationSizeMb: 16,
          stackSizeMb: 4,
        },
      });
      worker.on('message', (message: unknown) => {
        if (settled || !message || typeof message !== 'object' || Array.isArray(message)) return;
        const reply = message as Record<string, unknown>;
        if (reply.id !== id) return;
        if (reply.schema !== 1) {
          void finish(new Error('Invalid DWG worker response.'));
          return;
        }
        try {
          if (reply.ok === true && Object.keys(reply).sort().join(',') === 'id,ok,schema,value')
            void finish(undefined, validateStageAResult(reply.value));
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
            void finish(new Error(reply.error));
          else void finish(new Error('Invalid DWG worker response.'));
        } catch {
          void finish(new Error('Invalid DWG worker response.'));
        }
      });
      worker.on('error', () => {
        void finish(new Error('DWG worker runtime failed.'));
      });
      worker.on('exit', () => {
        if (!settled) void finish(new Error('DWG worker exited before its result.'));
      });
      worker.postMessage({ schema: 1, id, input: bytes, options: encoded });
    } catch {
      void finish(new Error('DWG worker could not start.'));
    }
  });
}
