// The whole self-update, against a local stand-in for GitHub: check, download,
// swap the running executable, restart.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { APP_EXE, createTestData, freePort, launchApp, type TestData } from './fixtures';

let data: TestData;
let server: Server;
let digest: string;
let update: Buffer;

test.beforeEach(async () => {
  data = await createTestData({ prefs: { autoStartServer: true, autoCheckUpdates: false } });
  // The "new version" is the same program with a few bytes appended, so the two can be told apart.
  update = Buffer.concat([readFileSync(APP_EXE), Buffer.from('new version')]);
  digest = createHash('sha256').update(update).digest('hex');
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  server = createServer((req, res) => {
    if (req.url === '/download/app.exe') return void res.end(update);
    const asset = { name: 'ModelBridge_9.9.9_x64.exe', size: update.length, digest: `sha256:${digest}` };
    const release = { tag_name: 'v9.9.9', body: 'Faster.', assets: [{ ...asset, browser_download_url: `${url}/download/app.exe` }] };
    res.setHeader('content-type', 'application/json').end(JSON.stringify(release));
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
});
test.afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await data.cleanup();
});

async function start() {
  const dir = path.join(data.dir, 'installed app');
  mkdirSync(dir);
  const exe = path.join(dir, 'ModelBridge.exe');
  copyFileSync(APP_EXE, exe);
  const { port } = server.address() as { port: number };
  const cdp = String(await freePort());
  const h = await launchApp(data, { MODELBRIDGE_E2E_UPDATE_URL: `http://127.0.0.1:${port}`, MODELBRIDGE_E2E_CDP: cdp }, exe);
  await h.page.locator('[data-route="settings"]').click();
  await h.page.getByTestId('update-check').click();
  await expect(h.page.getByTestId('update-notice')).toContainText('9.9.9');
  return { h, dir, exe };
}

test('replaces the running app and restarts into the new version', async () => {
  const { h, dir, exe } = await start();
  await h.page.getByRole('button', { name: 'Update now' }).click();
  await expect(h.page.getByText('The new version is installed.')).toBeVisible({ timeout: 30_000 });
  expect(readFileSync(exe).equals(update)).toBe(true);
  expect(readdirSync(dir).filter((f) => f.endsWith('.replaced'))).toHaveLength(1);

  await h.page.getByRole('button', { name: 'Restart' }).last().click();
  await expect.poll(() => alive(h.pid), { timeout: 20_000 }).toBe(false);
  const page = await h.reopened();
  await expect(page.getByTestId('server-state').first()).toHaveText(/Running/, { timeout: 20_000 });
  expect(readdirSync(dir)).toEqual(['ModelBridge.exe']); // the old copy is gone
  const status = (await page.evaluate(() => window.modelbridge.invoke('server:status'))) as { data: { pid: number } };
  expect(status.data.pid).not.toBe(h.pid);
  process.kill(status.data.pid);
  await expect.poll(() => alive(status.data.pid)).toBe(false);
  await h.quit();
});

test('refuses a file that does not match its checksum and keeps the current version', async () => {
  digest = '0'.repeat(64);
  const { h, dir, exe } = await start();
  await h.page.getByRole('button', { name: 'Update now' }).click();
  await expect(h.page.getByText('SHA-256', { exact: false }).last()).toBeVisible();
  await expect(h.page.getByRole('button', { name: 'Update now' })).toBeVisible();
  expect(readFileSync(exe).equals(readFileSync(APP_EXE))).toBe(true);
  // A virus scanner may hold the discarded download for a moment.
  await expect.poll(() => readdirSync(dir)).toEqual(['ModelBridge.exe']);
  await h.quit();
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
