import type { FFmpeg } from '@ffmpeg/ffmpeg';
import type { ToolRunContext } from '../types.js';

let ffmpegLoad: Promise<FFmpeg> | undefined;

const FFMPEG_BASE_URL = 'https://models.wyreup.com/@ffmpeg/core-mt@0.12.6/dist/esm';

async function loadFFmpeg(): Promise<FFmpeg> {
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  const instance = new FFmpeg();
  const urls: string[] = [];
  async function fetchAsset(name: string, type: string): Promise<string> {
    const response = await fetch(`${FFMPEG_BASE_URL}/${name}`);
    if (!response.ok) throw new Error(`${name} returned HTTP ${response.status}`);
    const url = URL.createObjectURL(new Blob([await response.arrayBuffer()], { type }));
    urls.push(url);
    return url;
  }

  try {
    await instance.load({
      coreURL: await fetchAsset('ffmpeg-core.js', 'text/javascript'),
      // FFmpeg fetches the binary from the worker. Keep that fetch on an origin allowed by connect-src.
      wasmURL: `${FFMPEG_BASE_URL}/ffmpeg-core.wasm`,
      workerURL: await fetchAsset('ffmpeg-core.worker.js', 'text/javascript'),
    });
    return instance;
  } catch (error) {
    instance.terminate();
    for (const url of urls) URL.revokeObjectURL(url);
    throw error;
  }
}

/**
 * Probe an already-written MEMFS file for its duration in seconds.
 * Returns NaN if ffprobe fails or the output can't be parsed.
 * The caller is responsible for writing the file to MEMFS first.
 */
export async function probeDuration(ff: FFmpeg, inputName: string): Promise<number> {
  const probeOut = `${inputName}.probe.txt`;
  try {
    await ff.ffprobe([
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      inputName,
      '-o',
      probeOut,
    ]);
    const raw = await ff.readFile(probeOut);
    await ff.deleteFile(probeOut);
    const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
    return parseFloat(text.trim());
  } catch {
    // If probe fails (e.g. unknown format), return NaN — callers treat NaN
    // as "unknown" and skip the budget check rather than blocking the user.
    return NaN;
  }
}

export async function getFFmpeg(ctx: ToolRunContext): Promise<FFmpeg> {
  const cached = ctx.cache.get('ffmpeg:instance') as FFmpeg | undefined;
  if (cached) return cached;
  ffmpegLoad ??= loadFFmpeg().catch((cause: unknown) => {
    ffmpegLoad = undefined;
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`The FFmpeg engine failed to load: ${reason}`, { cause });
  });
  const instance = await ffmpegLoad;
  ctx.cache.set('ffmpeg:instance', instance);
  return instance;
}

export async function runFFmpeg(
  ff: FFmpeg,
  inputName: string,
  inputBytes: Uint8Array,
  outputName: string,
  args: string[],
): Promise<Uint8Array> {
  await ff.writeFile(inputName, inputBytes);
  await ff.exec(args);
  const output = await ff.readFile(outputName);
  await ff.deleteFile(inputName);
  await ff.deleteFile(outputName);
  return typeof output === 'string' ? new TextEncoder().encode(output) : output;
}
