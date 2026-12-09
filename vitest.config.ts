import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    // Runtime installer tests use node:test and run through their package scripts.
    exclude: [...configDefaults.exclude, 'packages/onnxruntime-node/test/**', 'packages/transformers/test/**', 'packages/exceljs/test/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: ['**/node_modules/**', '**/dist/**', '**/*.config.*', '**/test-fixtures/**'],
    },
  },
});
