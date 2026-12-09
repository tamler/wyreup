import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { selectEntries, warmEntry } from '../mirror-to-r2.mjs';

const payload = Buffer.from('verified model');
const entry = { bytes: payload.length, sha256: createHash('sha256').update(payload).digest('hex') };
const key = 'Xenova/clip-vit-base-patch16/resolve/main/onnx/vision_model_quantized.onnx';

describe('manifest-driven model warmer', () => {
  it('selects only manifest entries and preserves direct FlashSR classification', () => {
    const manifest = {
      [key]: entry,
      'gdal3.js@1/file': entry,
      'YatharthS/FlashSR/resolve/main/onnx/model.onnx': entry,
    };
    expect(selectEntries(manifest, 'transformers').map(([path]) => path)).toEqual([key]);
    expect(selectEntries(manifest, 'direct')).toHaveLength(2);
    expect(selectEntries(manifest, 'all')).toHaveLength(3);
    expect(() => selectEntries(manifest, 'unknown')).toThrow('Usage');
  });

  it('uses the deployed worker and verifies the exact streamed artifact', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(payload));
    await warmEntry(key, entry, fetcher);
    expect(fetcher).toHaveBeenCalledWith(`https://models.wyreup.com/${key}`, {
      redirect: 'error',
      signal: expect.any(AbortSignal),
    });
  });

  it.each(['wrong digest', 'truncated', 'oversized', 'worker rejected'])(
    'rejects %s',
    async (failure) => {
      const response =
        failure === 'worker rejected'
          ? new Response(null, { status: 403 })
          : new Response(
              failure === 'wrong digest'
                ? Buffer.alloc(payload.length)
                : failure === 'truncated'
                  ? payload.subarray(1)
                  : Buffer.concat([payload, payload]),
            );
      await expect(warmEntry(key, entry, vi.fn().mockResolvedValue(response))).rejects.toThrow();
    },
  );
});
