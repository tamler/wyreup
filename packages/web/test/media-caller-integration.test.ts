import { afterAll, beforeAll, expect, it } from 'vitest';
import { openMediaCallerHarness } from './mediaCallerHarness';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let harness: Awaited<ReturnType<typeof openMediaCallerHarness>>;
beforeAll(async () => {
  harness = await openMediaCallerHarness();
}, 30000);
afterAll(async () => {
  await harness?.close();
});

it('two actual mounted callers refuse concurrent unsettled native work and retain the second original', async () => {
  const page = await harness.browser.newPage();
  try {
    await page.goto(harness.url);
    await page
      .getByRole('region', { name: 'First caller' })
      .getByRole('button', { name: 'Run convert-video', exact: true })
      .click();
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 1,
    );
    await page
      .getByRole('region', { name: 'Second caller' })
      .getByRole('button', { name: 'Run compress-video', exact: true })
      .click();
    await page
      .getByRole('region', { name: 'Second caller' })
      .getByRole('alert')
      .waitFor({ timeout: 2000 });
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual(['convert-video']);
    expect(await page.getByRole('region', { name: 'Second caller' }).textContent()).toContain(
      'original.mp4',
    );
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
  } finally {
    await page.close();
  }
}, 20000);

it('unmount does not release an unsettled caller lease', async () => {
  const page = await harness.browser.newPage();
  try {
    await page.goto(harness.url);
    await page
      .getByRole('region', { name: 'First caller' })
      .getByRole('button', { name: 'Run convert-video', exact: true })
      .click();
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 1,
    );
    await page.getByRole('button', { name: 'Unmount first caller' }).click();
    await page
      .getByRole('region', { name: 'Second caller' })
      .getByRole('button', { name: 'Run compress-video', exact: true })
      .click();
    await page.getByRole('alert').waitFor({ timeout: 2000 });
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual(['convert-video']);
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
  } finally {
    await page.close();
  }
}, 20000);

it('stored chain original with auto URL is not consumed or paid-run without separate manual Use and Run', async () => {
  const page = await harness.browser.newPage();
  try {
    await page.goto(harness.url + '?scenario=chain&steps=bg-remove-pro&auto=1');
    await page.getByText('original.mp4', { exact: false }).first().waitFor();
    await page.waitForTimeout(100);
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual([]);
    const state = await page.evaluate(async () => {
      const value = await (
        window as unknown as { peekMediaFile(): Promise<{ file?: File } | null> }
      ).peekMediaFile();
      return value?.file?.name ?? null;
    });
    expect(state).toBe('original.mp4');
    expect(
      await page.getByRole('button', { name: 'Use this file for this chain', exact: true }).count(),
    ).toBe(1);
  } finally {
    await page.close();
  }
}, 20000);

it('unknown paid price disables the actual trigger Run before any paid execution', async () => {
  const page = await harness.browser.newPage();
  try {
    await page.goto(harness.url + '?scenario=price&price=unknown');
    await page.getByRole('dialog').waitFor();
    expect(await page.getByRole('button', { name: /^Run/ }).isDisabled()).toBe(true);
    expect(await page.getByRole('dialog').textContent()).toMatch(
      /price.*unavailable|unknown.*price/i,
    );
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual([]);
  } finally {
    await page.close();
  }
}, 20000);

it('walkthrough exposes a valid importer beyond its historical first six', async () => {
  const page = await harness.browser.newPage();
  try {
    await page.goto(harness.url + '?scenario=handover');
    await page.getByRole('listbox', { name: 'Compatible tools' }).waitFor();
    expect(
      await page.getByRole('option', { name: 'camera-shutter-count-checker', exact: true }).count(),
    ).toBe(1);
  } finally {
    await page.close();
  }
}, 20000);

it('failed walkthrough stash stays on page and offers the exact original download', async () => {
  const page = await harness.browser.newPage();
  try {
    await page.goto(harness.url + '?scenario=handover');
    await page.getByRole('option', { name: 'convert-video', exact: true }).click();
    await page.getByRole('button', { name: 'Run convert-video →', exact: true }).click();
    await page.waitForTimeout(100);
    expect(new URL(page.url()).searchParams.get('scenario')).toBe('handover');
    expect(await page.getByRole('alert').textContent()).toMatch(/retained|could not/i);
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download original', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('original.mp4');
    const path = await download.path();
    if (!path) throw new Error('Original download unavailable.');
    const { readFile } = await import('node:fs/promises');
    expect(await readFile(path, 'utf8')).toBe('independent original bytes');
  } finally {
    await page.close();
  }
}, 20000);

it('replacement original blocks stale result/admission without freeing unsettled work, then admits the current File only', async () => {
  const page = await harness.browser.newPage();
  try {
    await page.goto(harness.url);
    await page
      .getByRole('region', { name: 'First caller' })
      .getByRole('button', { name: 'Run convert-video', exact: true })
      .click();
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 1,
    );
    await page.getByRole('button', { name: 'Replace first original' }).click();
    await page
      .getByRole('region', { name: 'Second caller' })
      .getByRole('button', { name: 'Run compress-video', exact: true })
      .click();
    await page.getByRole('alert').waitFor();
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
    await page.waitForTimeout(50);
    expect(
      await page.evaluate(
        () => (window as unknown as { mediaAdmissions: unknown[] }).mediaAdmissions.length,
      ),
    ).toBe(0);
    expect(await page.getByRole('region', { name: 'First caller' }).textContent()).not.toContain(
      'Download result',
    );
    await page
      .getByRole('region', { name: 'First caller' })
      .getByRole('button', { name: 'Run convert-video', exact: true })
      .click();
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 2,
    );
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
    await page.waitForFunction(
      () => (window as unknown as { mediaAdmissions: unknown[] }).mediaAdmissions.length === 1,
    );
    expect(
      await page.evaluate(() => {
        const report = (
          window as unknown as { mediaAdmissions: Array<{ file: File; status: string }> }
        ).mediaAdmissions[0];
        return { name: report.file.name, status: report.status };
      }),
    ).toEqual({ name: 'replacement.mp4', status: 'admitted' });
  } finally {
    await page.close();
  }
}, 20000);

it('batch owns one lease across every file and complete real ZIP acquisition', async () => {
  const page = await harness.browser.newPage();
  const directory = await mkdtemp(join(tmpdir(), 'wyreup-owned-media-batch-'));
  await writeFile(join(directory, 'a.mp4'), 'batch original a');
  await writeFile(join(directory, 'b.mp4'), 'batch original b');
  try {
    await page.goto(harness.url + '?scenario=batch');
    await page.getByText('Or run on every file in a folder', { exact: true }).click();
    const choosing = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Pick folder…', exact: true }).click();
    await (await choosing).setFiles(directory);
    await page.getByRole('button', { name: 'Run on 2 files', exact: true }).click();
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 1,
    );
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 2,
    );
    await page
      .getByRole('region', { name: 'Other caller' })
      .getByRole('button', { name: 'Run convert-video', exact: true })
      .click();
    await page.getByRole('region', { name: 'Other caller' }).getByRole('alert').waitFor();
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual(['compress-video', 'compress-video']);
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
    await page.getByRole('button', { name: /Download ZIP/ }).waitFor();
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: /Download ZIP/ }).click();
    const path = await (await downloading).path();
    if (!path) throw new Error('Complete ZIP missing.');
    const { readFile } = await import('node:fs/promises');
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(await readFile(path));
    expect(await zip.file('Wyreup-output/a.mp4')!.async('string')).toBe(
      'actual controlled task result',
    );
    expect(await zip.file('Wyreup-output/b.mp4')!.async('string')).toBe(
      'actual controlled task result',
    );
  } finally {
    await page.close();
    await rm(directory, { recursive: true });
  }
}, 20000);

it('actual chain builder and a direct caller share the same unsettled lease', async () => {
  const page = await harness.browser.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(harness.url + '?scenario=builder&steps=convert-video');
    const choosing = page.waitForEvent('filechooser');
    await page
      .getByRole('region', { name: 'Builder caller' })
      .getByRole('button', { name: 'Drop input file or click to browse', exact: true })
      .click();
    await (
      await choosing
    ).setFiles({
      name: 'builder.mp4',
      mimeType: 'video/mp4',
      buffer: Buffer.from('builder original'),
    });
    await page
      .getByRole('region', { name: 'Builder caller' })
      .getByRole('button', { name: 'Run chain', exact: true })
      .click();
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 1,
    );
    await page
      .getByRole('region', { name: 'Other caller' })
      .getByRole('button', { name: 'Run compress-video', exact: true })
      .click();
    await page.getByRole('alert').waitFor();
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual(['convert-video']);
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
  } catch (error) {
    console.error('Controlled builder diagnostic', {
      errors,
      body: (await page.locator('body').textContent())?.slice(0, 4000),
    });
    throw error;
  } finally {
    await page.close();
  }
}, 20000);

it('busy trigger preserves original and records no fire until explicit retry actually owns work', async () => {
  const page = await harness.browser.newPage();
  try {
    await page.goto(harness.url + '?scenario=trigger');
    await page
      .getByRole('region', { name: 'Other caller' })
      .getByRole('button', { name: 'Run convert-video', exact: true })
      .click();
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 1,
    );
    await page.getByRole('button', { name: 'Fire controlled trigger' }).click();
    await page.getByRole('dialog').waitFor();
    expect(
      await page.evaluate(() => (window as unknown as { mediaFires(): unknown[] }).mediaFires()),
    ).toEqual([]);
    expect(await page.getByRole('dialog').textContent()).toContain('original.mp4');
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual(['convert-video']);
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
    await page.getByRole('dialog').getByRole('button', { name: 'Run', exact: true }).click();
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 2,
    );
    expect(
      await page.evaluate(
        () => (window as unknown as { mediaFires(): unknown[] }).mediaFires().length,
      ),
    ).toBe(1);
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
  } finally {
    await page.close();
  }
}, 20000);

it('paid builder opens a captured disclosure without a lease and refuses busy Confirm before any paid step', async () => {
  const page = await harness.browser.newPage();
  try {
    await page.goto(harness.url + '?scenario=builder&steps=bg-remove-pro|convert-video');
    const choosing = page.waitForEvent('filechooser');
    await page
      .getByRole('region', { name: 'Builder caller' })
      .getByRole('button', { name: 'Drop input file or click to browse', exact: true })
      .click();
    await (
      await choosing
    ).setFiles({
      name: 'paid-original.mp4',
      mimeType: 'video/mp4',
      buffer: Buffer.from('paid original never uploaded'),
    });
    await page
      .getByRole('region', { name: 'Builder caller' })
      .getByRole('button', { name: 'Run chain', exact: true })
      .click();
    await page.getByRole('dialog', { name: 'Confirm paid chain' }).waitFor();
    expect(await page.getByRole('dialog').textContent()).toContain('Total: 3 credits');
    expect(await page.getByRole('dialog').textContent()).toContain('paid-original.mp4');
    expect(await page.getByRole('dialog').textContent()).toContain('controlled@example.invalid');
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual([]);
    await page
      .getByRole('region', { name: 'Other caller' })
      .getByRole('button', { name: 'Run compress-video', exact: true })
      .click();
    await page.waitForFunction(
      () => (window as unknown as { mediaCalls: string[] }).mediaCalls.length === 1,
    );
    await page.getByRole('button', { name: 'Confirm paid chain', exact: true }).click();
    await page.getByRole('region', { name: 'Builder caller' }).getByRole('alert').waitFor();
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual(['compress-video']);
    await page.evaluate(() => (window as unknown as { settleMedia(): void }).settleMedia());
  } finally {
    await page.close();
  }
}, 20000);

it('paid batch discloses two-file total, reads no task payload before Confirm, and cancellation retains originals', async () => {
  const page = await harness.browser.newPage();
  const directory = await mkdtemp(join(tmpdir(), 'wyreup-owned-paid-batch-'));
  await writeFile(join(directory, 'a.mp4'), 'paid original a');
  await writeFile(join(directory, 'b.mp4'), 'paid original b');
  try {
    await page.goto(harness.url + '?scenario=batch&paid=1');
    await page.getByText('Or run on every file in a folder', { exact: true }).click();
    const choosing = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Pick folder…', exact: true }).click();
    await (await choosing).setFiles(directory);
    await page.getByRole('button', { name: 'Run on 2 files', exact: true }).click();
    await page.getByRole('dialog', { name: 'Confirm paid batch' }).waitFor();
    expect(await page.getByRole('dialog').textContent()).toContain('2 matched files; 0 excluded');
    expect(await page.getByRole('dialog').textContent()).toContain('Total: 6 credits');
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual([]);
    await page.getByRole('button', { name: 'Cancel paid batch', exact: true }).click();
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Run on 2 files', exact: true }).count()).toBe(1);
    expect(
      await page.evaluate(() => (window as unknown as { mediaCalls: string[] }).mediaCalls),
    ).toEqual([]);
  } finally {
    await page.close();
    await rm(directory, { recursive: true });
  }
}, 20000);
