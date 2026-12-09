import { describe, expect, it, vi } from 'vitest';
import { imageSimilarity } from '../../core/src/tools/image-similarity/index.js';
import { getPipeline } from '../../core/src/lib/transformers.js';
import type { ToolRunContext } from '../../core/src/types.js';
import { HF_MODEL_SOURCES } from '../src/model-sources.js';
import { MANIFEST } from '../src/manifest.js';

vi.mock('../../core/src/lib/transformers.js', () => ({
  getPipeline: vi.fn().mockRejectedValue(new Error('pipeline contract captured')),
}));

describe('tool pipeline to model-file contract', () => {
  it('serves the CLIP vision q8 file requested by image-feature-extraction', async () => {
    await expect(
      imageSimilarity.run(
        [
          new File(['image'], 'a.png', { type: 'image/png' }),
          new File(['image'], 'b.png', { type: 'image/png' }),
        ],
        {},
        {
          signal: new AbortController().signal,
          onProgress: vi.fn(),
        } as unknown as ToolRunContext,
      ),
    ).rejects.toThrow('pipeline contract captured');
    expect(getPipeline).toHaveBeenCalledWith(
      expect.anything(),
      'image-feature-extraction',
      'Xenova/clip-vit-base-patch16',
      { dtype: 'q8' },
    );
    // CLIPVisionModelWithProjection uses vision_model; q8 adds _quantized.
    const filename = 'onnx/vision_model_quantized.onnx';
    expect(
      HF_MODEL_SOURCES.find((source) => source.model === 'Xenova/clip-vit-base-patch16')?.files,
    ).toContain(filename);
    const entry = MANIFEST[`Xenova/clip-vit-base-patch16/resolve/main/${filename}`];
    expect(entry?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(entry?.bytes).toBeGreaterThan(0);
  });
});
