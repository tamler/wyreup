import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { serveBuiltCatalog } from './productionBrowserHarness';

function generatedWav(): Buffer {
  const sampleRate = 44_100;
  const samples = sampleRate / 4;
  const pcmBytes = samples * 2;
  const wav = Buffer.alloc(44 + pcmBytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcmBytes, 40);
  for (let index = 0; index < samples; index++) {
    wav.writeInt16LE(
      Math.round(8_000 * Math.sin((2 * Math.PI * 440 * index) / sampleRate)),
      44 + 2 * index,
    );
  }
  return wav;
}

// Opt in after building core and web. This downloads the real 30 MB runtime.
it.runIf(process.env.WYREUP_FFMPEG_BROWSER_TEST === '1')(
  'retries an FFmpeg asset failure and converts a generated WAV to MP3 under the production CSP',
  async () => {
    const server = await serveBuiltCatalog({
      distDir: fileURLToPath(new URL('../dist/', import.meta.url)),
      headersFile: fileURLToPath(new URL('../dist/_headers', import.meta.url)),
    });
    try {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ serviceWorkers: 'block' });
        page.setDefaultTimeout(45_000);
        const browserErrors: string[] = [];
        page.on('pageerror', (error) => browserErrors.push(error.message));
        page.on('console', (message) => {
          if (message.type() === 'error') browserErrors.push(message.text());
        });
        const assets = new Map([
          ['ffmpeg-core.js', 'text/javascript'],
          ['ffmpeg-core.wasm', 'application/wasm'],
          ['ffmpeg-core.worker.js', 'text/javascript'],
        ]);
        const base = 'https://models.wyreup.com/@ffmpeg/core-mt@0.12.6/dist/esm/';
        const requests: string[] = [];
        // Emulate the pending Worker rollout at the network boundary using the
        // same upstream bytes. The page still enforces its production CSP.
        await page.context().route(`${base}*`, async (route) => {
          const asset = route.request().url().slice(base.length);
          const contentType = assets.get(asset);
          if (!contentType) return route.abort();
          requests.push(asset);
          const headers = {
            'access-control-allow-origin': '*',
            'content-type': contentType,
          };
          if (requests.length === 1) return route.fulfill({ status: 403, headers });
          const upstream = await route.fetch({
            url: `https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@0.12.6/dist/esm/${asset}`,
          });
          return route.fulfill({ status: upstream.status(), headers, body: await upstream.body() });
        });

        const response = await page.goto(`${server.url}/tools/convert-audio/`);
        expect(response?.status()).toBe(200);
        expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser'),
          page.getByRole('button', { name: 'Drop file or click to browse' }).click(),
        ]);
        await chooser.setFiles({
          name: 'tone.wav',
          mimeType: 'audio/wav',
          buffer: generatedWav(),
        });
        const run = page.getByRole('button', { name: 'Run Convert Audio', exact: true });
        await run.click();
        await page
          .getByText('The FFmpeg engine failed to load: ffmpeg-core.js returned HTTP 403')
          .waitFor();
        await run.click();
        const downloadButton = page.getByRole('button', { name: 'Download result', exact: true });
        try {
          await downloadButton.or(page.getByRole('alert')).first().waitFor();
          expect(await downloadButton.isVisible()).toBe(true);
        } catch (cause) {
          const runner = await page.locator('.runner').innerText();
          throw new Error(
            `Conversion did not finish after requesting ${requests.join(', ')}.\n${runner}\n${browserErrors.join('\n')}`,
            { cause },
          );
        }
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          downloadButton.click(),
        ]);
        const bytes = await readFile(await download.path());
        expect(bytes.subarray(0, 3).toString('ascii')).toBe('ID3');
        const duration = await page.evaluate(
          async (data) => {
            const decoder = new OfflineAudioContext(1, 1, 44_100);
            return (await decoder.decodeAudioData(Uint8Array.from(data).buffer)).duration;
          },
          [...bytes],
        );
        expect(duration).toBeCloseTo(0.25, 1);
        expect(requests).toEqual([
          'ffmpeg-core.js',
          'ffmpeg-core.js',
          'ffmpeg-core.worker.js',
          'ffmpeg-core.wasm',
        ]);
      } finally {
        await browser.close();
      }
    } finally {
      await server.close();
    }
  },
  120_000,
);
