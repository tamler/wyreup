import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { openBrowserHarness } from './browserHarness';

describe('mounted live timer controls and real exports', () => {
  let harness: Awaited<ReturnType<typeof openBrowserHarness>>;
  beforeAll(async () => { harness = await openBrowserHarness('./test/fixtures/PlanningHarness.svelte'); }, 30000);
  afterAll(async () => { await harness?.close(); });
  it.each(['frame', 'visibility'] as const)('shows a %s clock failure once and freezes without resampling or throwing', async (trigger) => {
    const page = await harness.browser.newPage();
    const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.clock.install(); await page.goto(`${harness.url}?id=stopwatch`);
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await page.clock.fastForward(100);
      const before = await page.getByLabel('Elapsed time').textContent();
      await page.evaluate(() => {
        Object.assign(window, { failedTimerReads: 0 });
        Object.defineProperty(performance, 'now', { configurable: true, value: () => {
          const probe = window as unknown as { failedTimerReads: number };
          probe.failedTimerReads++; return NaN;
        } });
      });
      if (trigger === 'visibility') await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      else await page.clock.fastForward(20);
      expect(await page.getByRole('alert').count()).toBe(1);
      expect(await page.getByRole('alert').textContent()).toContain('finite monotonic clock');
      expect(await page.getByText('State: paused', { exact: true }).count()).toBe(1);
      expect(await page.getByLabel('Elapsed time').textContent()).toBe(before);
      const reads = await page.evaluate(() => (window as unknown as { failedTimerReads: number }).failedTimerReads);
      expect(reads).toBe(1); await page.clock.fastForward(100);
      expect(await page.evaluate(() => (window as unknown as { failedTimerReads: number }).failedTimerReads)).toBe(reads);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30000);
  it('starts only on gesture, records laps, pauses and exports a restorable running session', async () => {
    const page = await harness.browser.newPage();
    try {
      await page.clock.install(); await page.goto(`${harness.url}?id=stopwatch`); expect(await page.getByText('State: paused', { exact: true }).count()).toBe(1);
      await page.getByRole('button', { name: 'Start', exact: true }).click(); await page.clock.fastForward(1200); await page.getByRole('button', { name: 'Lap', exact: true }).click(); await page.clock.fastForward(500);
      const downloadEvent = page.waitForEvent('download'); await page.getByRole('button', { name: 'Save session JSON' }).click(); const download = await downloadEvent; const path = await download.path(); if (!path) throw new Error('No download file.'); const raw = await readFile(path, 'utf8'); const snapshot = JSON.parse(raw) as { state: string; elapsedMs: number; laps: unknown[] }; expect(snapshot.state).toBe('running'); expect(snapshot.elapsedMs).toBeGreaterThanOrEqual(1700); expect(snapshot.laps).toHaveLength(1);
      await page.getByRole('button', { name: 'Pause', exact: true }).click(); await page.getByLabel('Restore session JSON').setInputFiles({ name: 'session.json', mimeType: 'application/json', buffer: Buffer.from(raw) }); await page.getByText('State: paused', { exact: true }).waitFor();
      const csvEvent = page.waitForEvent('download'); await page.getByRole('button', { name: 'Export laps CSV' }).click(); const csvPath = await (await csvEvent).path(); if (!csvPath) throw new Error('No CSV.'); expect(await readFile(csvPath, 'utf8')).toContain('"summary"');
      await page.getByRole('button', { name: 'Unmount runner' }).click(); await page.clock.fastForward(5000); expect(await page.getByLabel('Elapsed time').count()).toBe(0);
    } finally { await page.close(); }
  }, 30000);
  it('completes countdown once and restores done state without replay', async () => {
    const page = await harness.browser.newPage();
    try {
      await page.clock.install(); await page.goto(`${harness.url}?id=countdown-timer`); await page.getByLabel('Duration (seconds)').fill('1'); await page.getByRole('button', { name: 'Replace duration and reset' }).click(); await page.getByRole('button', { name: 'Start', exact: true }).click(); await page.clock.fastForward(1500); await page.getByText('Countdown complete.', { exact: true }).waitFor(); expect(await page.getByText('State: done', { exact: true }).count()).toBe(1);
      const event = page.waitForEvent('download'); await page.getByRole('button', { name: 'Save session JSON' }).click(); const path = await (await event).path(); if (!path) throw new Error('No JSON.'); const raw = await readFile(path, 'utf8'); expect(JSON.parse(raw)).toEqual({ version: 1, kind: 'countdown', state: 'done', durationMs: 1000, elapsedMs: 1000 });
      await page.getByRole('button', { name: 'Reset', exact: true }).click(); await page.getByLabel('Restore session JSON').setInputFiles({ name: 'done.json', mimeType: 'application/json', buffer: Buffer.from(raw) }); await page.getByText('State: done', { exact: true }).waitFor(); expect(await page.getByText('Countdown complete.', { exact: true }).count()).toBe(0);
    } finally { await page.close(); }
  }, 30000);
  it('cancels owned frames/listeners/audio and invalidates a pending audio start on reset', async () => {
    const page = await harness.browser.newPage();
    try {
      await page.clock.install();
      await page.addInitScript(() => {
        const probe = { frames: new Set<number>(), frameCalls: 0, visibilityAdds: 0, visibilityRemoves: 0, closes: 0, resolveResume: () => {} };
        Object.assign(window, { timerProbe: probe });
        const request = window.requestAnimationFrame.bind(window); const cancel = window.cancelAnimationFrame.bind(window);
        window.requestAnimationFrame = callback => { let id = 0; id = request(timestamp => { probe.frames.delete(id); callback(timestamp); }); probe.frames.add(id); probe.frameCalls++; return id; };
        window.cancelAnimationFrame = id => { probe.frames.delete(id); cancel(id); };
        const add = document.addEventListener.bind(document); const remove = document.removeEventListener.bind(document);
        document.addEventListener = (...args: Parameters<typeof document.addEventListener>) => { if (args[0] === 'visibilitychange') probe.visibilityAdds++; add(...args); };
        document.removeEventListener = (...args: Parameters<typeof document.removeEventListener>) => { if (args[0] === 'visibilitychange') probe.visibilityRemoves++; remove(...args); };
        Object.assign(window, { AudioContext: class { resume() { return new Promise<void>(resolve => { probe.resolveResume = resolve; }); } close() { probe.closes++; return Promise.resolve(); } } });
      });
      await page.goto(`${harness.url}?id=countdown-timer`); await page.getByLabel('Enable completion sound').check(); await page.getByRole('button', { name: 'Start', exact: true }).click();
      await page.getByRole('button', { name: 'Reset', exact: true }).click();
      await page.evaluate(() => { (window as unknown as { timerProbe: { resolveResume(): void } }).timerProbe.resolveResume(); });
      await page.clock.fastForward(1000); expect(await page.getByText('State: paused', { exact: true }).count()).toBe(1);
      await page.getByRole('button', { name: 'Unmount runner' }).click();
      const before = await page.evaluate(() => { const p = (window as unknown as { timerProbe: { frames: Set<number>; frameCalls: number; visibilityAdds: number; visibilityRemoves: number; closes: number } }).timerProbe; return { frames: p.frames.size, frameCalls: p.frameCalls, adds: p.visibilityAdds, removes: p.visibilityRemoves, closes: p.closes }; });
      expect(before).toMatchObject({ frames: 0, adds: 1, removes: 1, closes: 1 }); await page.clock.fastForward(5000);
      expect(await page.evaluate(() => (window as unknown as { timerProbe: { frameCalls: number } }).timerProbe.frameCalls)).toBe(before.frameCalls);
    } finally { await page.close(); }
  }, 30000);
});
