// Desktop shell + server supervision end-to-end (tasks 4.1, 4.4).
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  APP_DIR,
  clearKeyring,
  createTestData,
  launchApp,
  processesMatching,
  seedReady,
  type TestData,
} from './fixtures';
import { GOOD_KEY, startMockOpenAI } from './mock-provider';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const ELECTRON = require('electron') as unknown as string;
const LOCAL_SERVER_BIN = path.resolve(APP_DIR, '../local-server/dist/bin.js');

interface Status {
  state: string;
  owner: string | null;
  pid: number | null;
  port: number | null;
}
interface Hooks {
  quit(choice?: string): Promise<void>;
  notices: string[];
  trayTooltip(): string;
  windowVisible(): boolean;
  closeWindow(): void;
  serverStatus(): Status;
}
type G = { __mbTest: Hooks };

const status = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as G).__mbTest.serverStatus());
const notices = (app: ElectronApplication) =>
  app.evaluate(() => [...(globalThis as unknown as G).__mbTest.notices]);
const visible = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as G).__mbTest.windowVisible());
const closeWindow = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as G).__mbTest.closeWindow());
const tooltip = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as G).__mbTest.trayTooltip());

async function waitForState(app: ElectronApplication, state: string): Promise<Status> {
  let last: Status | null = null;
  await expect
    .poll(
      async () => {
        last = await status(app);
        return last.state;
      },
      { timeout: 40_000 },
    )
    .toBe(state);
  return last!;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

let data: TestData;
test.afterEach(async () => {
  await clearKeyring(data).catch(() => undefined);
  // Best effort: never leave a server behind if a test failed midway.
  await run(process.execPath, [LOCAL_SERVER_BIN, '--data-dir', data.dir, 'stop'], {
    env: { ...process.env, MODELBRIDGE_HOME: data.dir },
  }).catch(() => undefined);
  data.cleanup();
});

test('closing the window hides to tray, keeps the server serving and shows the first-close notice once', async () => {
  data = await createTestData({ prefs: { autoStartServer: true, firstCloseNoticeShown: false } });
  const h = await launchApp(data);
  const st = await waitForState(h.app, 'running');
  expect(await tooltip(h.app)).toMatch(/Running/);

  await closeWindow(h.app);
  await expect.poll(() => visible(h.app)).toBe(false);
  expect(await notices(h.app)).toEqual(['ModelBridge is still running']);
  const health = await fetch(`http://127.0.0.1:${st.port}/health`);
  expect(health.ok).toBe(true);
  expect((await status(h.app)).state).toBe('running');

  // Second close: no repeated notice.
  await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show());
  await closeWindow(h.app);
  await expect.poll(() => visible(h.app)).toBe(false);
  expect(await notices(h.app)).toHaveLength(1);
  await h.quit();
});

test('opening the app a second time focuses the existing window instead of starting another instance', async () => {
  data = await createTestData();
  const h = await launchApp(data);
  await closeWindow(h.app);
  await expect.poll(() => visible(h.app)).toBe(false);

  const second = spawn(ELECTRON, [APP_DIR], {
    env: {
      ...process.env,
      MODELBRIDGE_HOME: data.dir,
      MODELBRIDGE_KEYRING_SERVICE: data.keyringService,
      MODELBRIDGE_E2E: '1',
    },
  });
  const code = await new Promise<number | null>((r) => second.once('exit', r));
  expect(code).toBe(0);
  await expect.poll(() => visible(h.app)).toBe(true);
  expect(h.app.windows()).toHaveLength(1);
  await h.quit();
});

test('Quit stops the app-owned server gracefully and leaves no ModelBridge process', async () => {
  data = await createTestData({ prefs: { autoStartServer: true } });
  const h = await launchApp(data);
  const st = await waitForState(h.app, 'running');
  expect(st.owner).toBe('app');
  expect(await processesMatching(data.dir)).toContain(st.pid);

  await h.quit();
  await expect.poll(() => alive(st.pid!), { timeout: 20_000 }).toBe(false);
  await expect.poll(() => processesMatching(data.dir), { timeout: 20_000 }).toEqual([]);
});

for (const choice of ['keep', 'stop'] as const) {
  test(`Quit with a terminal-started server: "${choice}"`, async () => {
    data = await createTestData({ prefs: { autoStartServer: true } });
    const started = await run(process.execPath, [LOCAL_SERVER_BIN, '--data-dir', data.dir, 'start'], {
      env: { ...process.env, MODELBRIDGE_HOME: data.dir },
    });
    expect(started.stdout).toContain('started in the background');
    const h = await launchApp(data);
    const st = await waitForState(h.app, 'running');
    expect(st.owner).toBe('external');
    await h.quit(choice);
    if (choice === 'keep') {
      expect(alive(st.pid!)).toBe(true);
      const res = await fetch(`http://127.0.0.1:${st.port}/health`);
      expect(res.ok).toBe(true);
    } else {
      await expect.poll(() => alive(st.pid!), { timeout: 20_000 }).toBe(false);
    }
  });
}

test('reloading the renderer does not interrupt a running tool call', async () => {
  const mock = await startMockOpenAI();
  try {
    data = await createTestData({ prefs: { autoStartServer: true } });
    const { token } = await seedReady(data, GOOD_KEY);
    const h = await launchApp(data, { MODELBRIDGE_TEST_OPENAI_BASE_URL: mock.baseUrl });
    const st = await waitForState(h.app, 'running');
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
    expect((await status(h.app)).pid).toBe(st.pid);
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
