import { defineConfig } from 'astro/config';
import svelte from '@astrojs/svelte';
import wyreupPwa from './scripts/pwa.mjs';
import onnxAssets from './scripts/onnx-assets.mjs';

export default defineConfig({
  site: 'https://wyreup.com',
  output: 'static',
  integrations: [
    svelte(),
    wyreupPwa({
      manifest: {
        // Stable identity that survives reinstalls and start_url changes.
        // The PWA spec recommends an `id` so the browser can recognize
        // the same app across upgrades; without it, changing start_url
        // creates a "different" PWA in the install database.
        id: '/',
        name: 'Wyreup',
        short_name: 'Wyreup',
        description: 'Privacy-first file tools. Everything runs in your browser.',
        lang: 'en',
        dir: 'ltr',
        categories: ['productivity', 'utilities'],
        theme_color: '#FAF7F0',
        background_color: '#FAF7F0',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/pwa-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            // Monochrome silhouette tinted by the OS — used by Android 13+
            // themed icons, GNOME Shell badges, and notification badges.
            src: '/pwa-monochrome-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'monochrome',
          },
        ],
        share_target: {
          action: '/share',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: {
            title: 'title',
            text: 'text',
            url: 'url',
            files: [
              {
                name: 'files',
                accept: ['image/*', 'application/pdf', 'text/*', 'audio/*'],
              },
            ],
          },
        },
        shortcuts: [
          {
            name: 'Browse tools',
            short_name: 'Tools',
            description: 'See all Wyreup tools',
            url: '/tools',
            icons: [{ src: '/pwa-192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: 'Compress image',
            short_name: 'Compress',
            description: 'Drop and compress an image',
            url: '/tools/compress',
            icons: [{ src: '/pwa-192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: 'Merge PDFs',
            short_name: 'Merge PDF',
            description: 'Combine PDFs into one',
            url: '/tools/merge-pdf',
            icons: [{ src: '/pwa-192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: 'Blur faces',
            short_name: 'Face blur',
            description: 'Blur faces in a photo',
            url: '/tools/face-blur',
            icons: [{ src: '/pwa-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
        // file_handlers lets the OS offer Wyreup as "open with..." for supported file types.
        // Chromium-only as of April 2026 — Safari and Firefox ignore this field gracefully.
        file_handlers: [
          {
            action: '/share-receive',
            accept: {
              'image/jpeg': ['.jpg', '.jpeg'],
              'image/png': ['.png'],
              'image/webp': ['.webp'],
              'image/heic': ['.heic'],
              'application/pdf': ['.pdf'],
              'audio/wav': ['.wav'],
              'audio/mpeg': ['.mp3'],
            },
          },
        ],
      },
      injectManifest: {
        // Precache core app shell only; large ML WASM/ONNX assets are fetched on demand.
        globPatterns: [
          '**/*.{html,css,js,woff2,svg,png,ico,webmanifest}',
          '**/squoosh_png_bg*.wasm',
        ],
        globIgnores: ['**/*.onnx'],
        // Raise the limit above the 25 MB ort-wasm file so the build doesn't error
        maximumFileSizeToCacheInBytes: 30 * 1024 * 1024,
      },
    }),
  ],
  build: {
    inlineStylesheets: 'auto',
  },
  vite: {
    plugins: [onnxAssets()],
    worker: {
      format: 'es',
      rolldownOptions: {
        external: [
          '@resvg/resvg-js',
          '@napi-rs/canvas',
          'tesseract.js',
          '@mediapipe/tasks-vision',
          'canvas',
          'sharp',
          /^node:/,
          /node_modules\/.*\.node$/,
        ],
      },
    },
    environments: {
      prerender: {
        resolve: {
          // Astro 7 builds static pages in its separate prerender environment.
          external: ['@wyreup/exceljs', '@wyreup/mammoth'],
        },
      },
    },
    ssr: {
      // Keep Node-only native and file/stream libraries outside the SSG bundle.
      // Browser builds select the scoped libraries' rebuilt browser exports.
      external: [
        '@wyreup/exceljs',
        '@wyreup/mammoth',
        '@resvg/resvg-js',
        '@napi-rs/canvas',
        'tesseract.js',
        '@mediapipe/tasks-vision',
        'canvas',
        'sharp',
      ],
      // Prevent Vite from following the noExternal default which would re-include them
      noExternal: [],
    },
    build: {
      rollupOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'pdf-lib', test: /\/node_modules\/pdf-lib\// },
              { name: 'pdf-lib-extended', test: /\/node_modules\/@cantoo\/pdf-lib\// },
            ],
          },
        },
        // Native packages are dynamic-imported inside tool run() functions.
        // They must not be bundled into the client chunk — mark as external.
        external: [
          '@resvg/resvg-js',
          '@napi-rs/canvas',
          'tesseract.js',
          '@mediapipe/tasks-vision',
          'canvas',
          'sharp',
          /node_modules\/.*\.node$/,
        ],
      },
    },
    optimizeDeps: {
      include: ['@wyreup/core > papaparse', '@wyreup/core > ag-psd'],
      exclude: [
        '@jsquash/png',
        '@resvg/resvg-js',
        '@napi-rs/canvas',
        'tesseract.js',
        '@mediapipe/tasks-vision',
        'canvas',
        'sharp',
      ],
    },
  },
});
