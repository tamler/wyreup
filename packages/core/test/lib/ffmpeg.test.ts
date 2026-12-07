import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolRunContext } from '../../src/types.js';

const { load, exec, terminate, createInstance } = vi.hoisted(() => {
  const load = vi.fn();
  const exec = vi.fn();
  const terminate = vi.fn();
  return { load, exec, terminate, createInstance: vi.fn(() => ({ load, exec, terminate })) };
});

vi.mock('@ffmpeg/ffmpeg', () => ({
  FFmpeg: class {
    constructor() {
      return createInstance();
    }
  },
}));

const fetchAsset = vi.fn();
const revokeAssetURL = vi.fn();

function context(): ToolRunContext {
  return {
    cache: new Map(),
    executionId: 'ffmpeg-test',
    onProgress: vi.fn(),
    signal: new AbortController().signal,
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  load.mockReset().mockResolvedValue(true);
  fetchAsset.mockReset().mockImplementation(() => Promise.resolve(new Response('asset')));
  vi.stubGlobal('fetch', fetchAsset);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:engine');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeAssetURL);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('loads first-party assets and caches the ready instance', async () => {
  const { getFFmpeg } = await import('../../src/lib/ffmpeg.js');
  const ctx = context();
  const instance = await getFFmpeg(ctx);
  const base = 'https://models.wyreup.com/@ffmpeg/core-mt@0.12.6/dist/esm';
  expect(fetchAsset.mock.calls).toEqual([
    [`${base}/ffmpeg-core.js`],
    [`${base}/ffmpeg-core.worker.js`],
  ]);
  expect(load).toHaveBeenCalledWith({
    coreURL: 'blob:engine',
    wasmURL: `${base}/ffmpeg-core.wasm`,
    workerURL: 'blob:engine',
  });
  expect(ctx.cache.get('ffmpeg:instance')).toBe(instance);
  expect(await getFFmpeg(ctx)).toBe(instance);
  expect(await getFFmpeg(context())).toBe(instance);
  expect(load).toHaveBeenCalledTimes(1);
});

it('shares a pending load and keeps both callers from executing until it finishes', async () => {
  const { getFFmpeg } = await import('../../src/lib/ffmpeg.js');
  const first = context();
  const second = context();
  let signalLoading!: () => void;
  const loading = new Promise<void>((resolve) => {
    signalLoading = resolve;
  });
  let finishLoading!: (value: boolean) => void;
  const loaded = new Promise<boolean>((resolve) => {
    finishLoading = resolve;
  });
  load.mockImplementation(() => {
    signalLoading();
    return loaded;
  });
  const firstCall = getFFmpeg(first).then((instance) => instance.exec(['first']));
  await loading;
  const secondCall = getFFmpeg(second).then((instance) => instance.exec(['second']));
  try {
    await Promise.resolve();
    expect(exec).not.toHaveBeenCalled();
    expect(first.cache.size).toBe(0);
    expect(second.cache.size).toBe(0);
  } finally {
    finishLoading(true);
    await Promise.all([firstCall, secondCall]);
  }
  expect(load).toHaveBeenCalledTimes(1);
  expect(exec).toHaveBeenCalledTimes(2);
  expect(first.cache.get('ffmpeg:instance')).toBe(second.cache.get('ffmpeg:instance'));
});

it('reports the load failure and retries with a fresh instance', async () => {
  const { getFFmpeg } = await import('../../src/lib/ffmpeg.js');
  const ctx = context();
  const failure = new Error('Worker initialization failed');
  load.mockRejectedValueOnce(failure);
  await expect(getFFmpeg(ctx)).rejects.toMatchObject({
    message: 'The FFmpeg engine failed to load: Worker initialization failed',
    cause: failure,
  });
  expect(ctx.cache.size).toBe(0);
  expect(terminate).toHaveBeenCalledOnce();
  expect(revokeAssetURL).toHaveBeenCalledTimes(2);
  const instance = await getFFmpeg(ctx);
  expect(createInstance).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledTimes(2);
  expect(instance).toBe(createInstance.mock.results[1]?.value);
});

it('reports an HTTP error before starting the worker', async () => {
  const { getFFmpeg } = await import('../../src/lib/ffmpeg.js');
  fetchAsset.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(getFFmpeg(context())).rejects.toThrow(
    'The FFmpeg engine failed to load: ffmpeg-core.js returned HTTP 403',
  );
  expect(load).not.toHaveBeenCalled();
});
