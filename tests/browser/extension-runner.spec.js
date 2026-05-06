import { test, expect, chromium } from '@playwright/test';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('extension export harness passes', async () => {
  const extensionPath = resolve('extension');
  const userDataDir = join(tmpdir(), `page-capture-${Date.now()}`);
  mkdirSync(userDataDir, { recursive: true });

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: process.env.EXTENSION_HEADLESS === '1',
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  });

  try {
    const [existingWorker] = context.serviceWorkers();
    const worker = existingWorker || await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;
    const page = await context.newPage();

    await page.goto(`chrome-extension://${extensionId}/tests/runner.html`);
    const results = await page.evaluate(() => window.runTests());
    const failures = results.filter((result) => !result.ok);

    expect(failures, JSON.stringify(failures, null, 2)).toEqual([]);
  } finally {
    await context.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});
