// Window, tray and the server inside the app.
import { expect, test } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  clearKeyring,
  cli,
  createTestData,
  launchApp,
  processesMatching,
  seedReady,
  type LaunchedApp,
  type ServerStatus,
  type TestData,
} from './fixtures';
import { GOOD_KEY, startMockOpenAI } from './mock-provider';

let data: TestData;
test.afterEach(async () => {
  await clearKeyring(data).catch(() => undefined);
  try {
    cli(data, ['stop']); // never leave a server behind
  } catch {
    /* not running */
  }
  await data.cleanup();
});

async function running(h: LaunchedApp): Promise<ServerStatus> {
  await expect.poll(async () => (await h.ask<ServerStatus>('status')).state, { timeout: 20_000 }).toBe('running');
  return h.ask('status');
}
const healthy = (port: number | null) => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('closing the window removes the web view, keeps the server, tells the user once, and it opens again', async () => {
  data = await createTestData({ prefs: { autoStartServer: true, firstCloseNoticeShown: false } });
  const h = await launchApp(data);
  const st = await running(h);
  expect(st).toMatchObject({ owner: 'app', pid: h.pid });
  expect(await h.ask('tooltip')).toBe('ModelBridge — Running');

  await h.page.getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => h.ask('open')).toBe(false);
  expect(await h.ask('notices')).toEqual(['ModelBridge is still running']);
  expect(await healthy(st.port)).toBe(true);
  // Only the app itself is left: every WebView2 process is gone.
  await expect.poll(() => processesMatching(data.dir), { timeout: 15_000 }).toEqual([]);

  await h.ask('show');
  const page = await h.reopened();
  await expect(page.getByTestId('server-state').first()).toHaveText(/Running/);
  await h.ask('close');
  await expect.poll(() => h.ask('open')).toBe(false);
  expect(await h.ask('notices')).toHaveLength(1);
  await h.quit();
  expect(await healthy(st.port)).toBe(false);
});

test('without background mode, closing the window quits the app and its server', async () => {
  data = await createTestData({ prefs: { autoStartServer: true, backgroundMode: false } });
  const h = await launchApp(data);
  const st = await running(h);
  await h.ask('close').catch(() => undefined);
  await expect.poll(() => alive(h.pid), { timeout: 20_000 }).toBe(false);
  expect(await healthy(st.port)).toBe(false);
});

test('`modelbridge stop` and `start` in a terminal show up in the app', async () => {
  data = await createTestData({ prefs: { autoStartServer: true } });
  const h = await launchApp(data);
  await running(h);
  expect(cli(data, ['stop'])).toContain('ModelBridge stopped');
  await expect(h.page.getByTestId('server-state').first()).toHaveText(/Stopped/);
  expect(alive(h.pid)).toBe(true);
  expect(cli(data, ['start'])).toContain('started in the background');
  await expect(h.page.getByTestId('server-state').first()).toHaveText(/Running · from terminal/, { timeout: 15_000 });
  await h.quit('stop');
});

for (const choice of ['keep', 'stop'] as const) {
  test(`Quit with a terminal-started server: "${choice}"`, async () => {
    data = await createTestData({ prefs: { autoStartServer: true } });
    cli(data, ['start']);
    const h = await launchApp(data);
    const st = await running(h);
    expect(st.owner).toBe('external');
    await h.quit(choice);
    expect(await healthy(st.port)).toBe(choice === 'keep');
  });
}

test('reloading the renderer does not interrupt a running tool call', async () => {
  const mock = await startMockOpenAI();
  try {
    data = await createTestData({ prefs: { autoStartServer: true } });
    const { token } = await seedReady(data, GOOD_KEY);
    const h = await launchApp(data, { MODELBRIDGE_TEST_OPENAI_BASE_URL: mock.baseUrl });
    const st = await running(h);
    mock.delayMs = 3000;
    const client = new Client({ name: 'e2e', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${st.port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    const call = client.callTool({ name: 'generate_text', arguments: { prompt: 'hello during reload' } });
    await new Promise((r) => setTimeout(r, 500));
    await h.page.reload();
    await h.page.waitForLoadState('domcontentloaded');
    const result = await call;
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain('mock reply to: hello during reload');
    expect((await h.ask<ServerStatus>('status')).pid).toBe(st.pid);
    await client.close();
    await h.quit();
  } finally {
    await mock.close();
  }
});

test('Dynamic Island: opens with the server controls, closes on Escape and on a click outside', async () => {
  data = await createTestData();
  const h = await launchApp(data);
  const { page } = h;
  try {
    const island = page.getByTestId('island');
    const details = page.getByTestId('island-details');
    await expect(island).toHaveAttribute('aria-expanded', 'false');
    await island.focus();
    await page.keyboard.press('Enter');
    await expect(details.getByRole('button').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    await island.click();
    await expect(details).toBeVisible();
    await page.getByTestId('page-overview').click({ position: { x: 5, y: 300 } });
    await expect(details).toHaveCount(0);
  } finally {
    await h.quit();
  }
});
