/**
 * Exact Hugging Face files loaded by the browser tools.
 *
 * Keep these lists in sync with the pipeline task and dtype passed by each
 * tool. Restricting the manifest to files the product actually requests
 * keeps the R2 write surface finite and makes a missing file fail closed.
 */
export const HF_MODEL_SOURCES: ReadonlyArray<{
  model: string;
  files: readonly string[];
}> = [
  { model: 'YatharthS/FlashSR', files: ['onnx/model.onnx'] },
  {
    model: 'Xenova/distilbart-cnn-6-6',
    files: [
      'config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx',
      'generation_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
    ],
  },
  {
    model: 'Xenova/distilbert-base-uncased-finetuned-sst-2-english',
    files: ['config.json', 'onnx/model_quantized.onnx', 'tokenizer.json', 'tokenizer_config.json'],
  },
  {
    model: 'Xenova/bert-base-NER',
    files: ['config.json', 'onnx/model_quantized.onnx', 'tokenizer.json', 'tokenizer_config.json'],
  },
  {
    model: 'Xenova/m2m100_418M',
    files: [
      'config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx',
      'generation_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
    ],
  },
  {
    model: 'Xenova/all-MiniLM-L6-v2',
    files: ['config.json', 'onnx/model_quantized.onnx', 'tokenizer.json', 'tokenizer_config.json'],
  },
  {
    model: 'Xenova/vit-gpt2-image-captioning',
    files: [
      'config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx',
      'generation_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'preprocessor_config.json',
    ],
  },
  {
    model: 'Xenova/clip-vit-base-patch16',
    files: [
      'config.json',
      'onnx/model_quantized.onnx',
      'onnx/vision_model_quantized.onnx',
      'preprocessor_config.json',
    ],
  },
  {
    model: 'Xenova/trocr-small-handwritten',
    files: [
      'config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx',
      'generation_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'preprocessor_config.json',
    ],
  },
  {
    model: 'Xenova/swin2SR-classical-sr-x2-64',
    files: ['config.json', 'onnx/model_q4.onnx', 'preprocessor_config.json'],
  },
  ...(['tiny', 'base', 'small'] as const).map((size) => ({
    model: `Xenova/whisper-${size}`,
    files: [
      'config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged.onnx',
      'generation_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'preprocessor_config.json',
    ],
  })),
  {
    model: 'onnx-community/BiRefNet_lite-ONNX',
    files: ['config.json', 'onnx/model_fp16.onnx', 'preprocessor_config.json'],
  },
];

/** Exact non-Hugging-Face assets used by browser tools. */
export const PINNED_ASSETS = [
  ...[
    'vision_wasm_internal.js',
    'vision_wasm_internal.wasm',
    'vision_wasm_module_internal.js',
    'vision_wasm_module_internal.wasm',
    'vision_wasm_nosimd_internal.js',
    'vision_wasm_nosimd_internal.wasm',
  ].map((file) => ({
    key: `@mediapipe/tasks-vision@0.10.34/wasm/${file}`,
    upstreamUrl: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.34/wasm/${file}`,
  })),
  {
    key: 'mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
    upstreamUrl:
      'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
  },
  ...[
    'gdal3.dev.js',
    'gdal3.js',
    'gdal3.node.js',
    'gdal3WebAssembly.data',
    'gdal3WebAssembly.wasm',
  ].map((file) => ({
    key: `gdal3.js@2.8.1/dist/package/${file}`,
    upstreamUrl: `https://cdn.jsdelivr.net/npm/gdal3.js@2.8.1/dist/package/${file}`,
  })),
] as const;

export const MAX_OBJECT_SIZE = 1.5 * 1024 * 1024 * 1024;
