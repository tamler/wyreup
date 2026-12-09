import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';

async function waitForRegistration(page, expected) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const matched = await page.evaluate(async (state) => {
      const registration = await navigator.serviceWorker.getRegistration();
      return state === 'waiting'
        ? registration?.waiting?.state === 'installed'
        : registration?.active?.state === 'activated' && registration.waiting === null;
    }, expected);
    if (matched) return;
    await delay(50);
  }
  throw new Error(`Service worker did not reach ${expected} state`);
}

const directory = fileURLToPath(new URL('../dist/', import.meta.url));
const originalWorker = await readFile(path.join(directory, 'sw.js'), 'utf8');
let serveUpdate = false;
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const server = createServer((request, response) => {
  void (async () => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    let filename = path.resolve(directory, `.${pathname}`);
    if (
      !filename.startsWith(`${path.resolve(directory)}${path.sep}`) &&
      filename !== path.resolve(directory)
    ) {
      response.writeHead(403).end();
      return;
    }
    const info = await stat(filename).catch(() => null);
    if (info?.isDirectory()) filename = path.join(filename, 'index.html');
    else if (!info) filename += '.html';
    if (!(await stat(filename).catch(() => null))?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader('Content-Type', types[path.extname(filename)] ?? 'application/octet-stream');
    if (pathname === '/sw.js') {
      response.setHeader('Cache-Control', 'no-store');
      response.end(originalWorker + (serveUpdate ? '\n// PWA acceptance update\n' : ''));
    } else
      createReadStream(filename)
        .on('error', () => response.destroy())
        .pipe(response);
  })().catch(() => response.writeHead(500).end());
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
let browser;
try {
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL });
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  context.on('console', (message) => {
    if (message.type() === 'error') console.error('Browser:', message.text());
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(origin);
  await waitForRegistration(page, 'active');
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  assert.equal(
    await page.locator('link[rel="manifest"]').getAttribute('href'),
    '/manifest.webmanifest',
  );
  await context.setOffline(true);
  await page.goto(`${origin}/pwa-acceptance-uncached-route`);
  assert.match(await page.locator('h1').innerText(), /offline/i);
  await page.goto(`${origin}/tools/compress`);
  assert.match(await page.locator('h1').innerText(), /compress/i);
  await page.goto(`${origin}/tools/compress/`);
  assert.match(await page.locator('h1').innerText(), /compress/i);
  await context.setOffline(false);
  serveUpdate = true;
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration()).update();
  });
  await waitForRegistration(page, 'waiting');
  assert.equal(
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return (
        registration.active.state === 'activated' && registration.waiting.state === 'installed'
      );
    }),
    true,
  );
  await page.close();
  const nextPage = await context.newPage();
  await nextPage.goto(origin);
  await waitForRegistration(nextPage, 'active');
  console.log(
    JSON.stringify({
      registration: 'passed',
      offlineUncachedNavigation: 'passed',
      offlineCachedTool: 'passed',
      offlineCachedToolTrailingSlash: 'passed',
      updateWaitsForActiveClient: 'passed',
      updateActivatesAfterClientCloses: 'passed',
    }),
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
