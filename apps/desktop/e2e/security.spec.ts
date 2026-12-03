import { expect, test } from '@playwright/test';
import { createTestData, launchApp, type LaunchedApp, type TestData } from './fixtures';

let data: TestData;
let handle: LaunchedApp;

test.beforeAll(async () => {
  data = await createTestData();
  handle = await launchApp(data);
});

test.afterAll(async () => {
  await handle?.quit();
  data?.cleanup();
});

test('renderer is loaded from the packaged app:// origin', async () => {
  expect(handle.page.url()).toMatch(/^app:\/\/bundle\//);
});

test('window uses sandbox, contextIsolation and no nodeIntegration', async () => {
  const prefs = await handle.app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0]!.webContents as unknown as {
      getLastWebPreferences(): Record<string, unknown> | null;
    };
    const wp = wc.getLastWebPreferences();
    return {
      sandbox: wp?.sandbox,
      contextIsolation: wp?.contextIsolation,
      nodeIntegration: wp?.nodeIntegration,
      webviewTag: wp?.webviewTag,
    };
  });
  expect(prefs).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false });
  const globals = await handle.page.evaluate(() => ({
    require: typeof (globalThis as { require?: unknown }).require,
    process: typeof (globalThis as { process?: unknown }).process,
    bridge: typeof window.modelbridge?.invoke,
  }));
  expect(globals).toEqual({ require: 'undefined', process: 'undefined', bridge: 'function' });
});

test('IPC works from the app window and rejects unknown channels', async () => {
  const r = await handle.page.evaluate(async () => ({
    ok: await window.modelbridge.invoke('app:info'),
    unknown: await (window.modelbridge.invoke as (c: string) => Promise<unknown>)('fs:readFile'),
  }));
  expect(r.ok).toMatchObject({ ok: true });
  expect(r.unknown).toMatchObject({ ok: false, error: { code: 'UNKNOWN_CHANNEL' } });
});

test('navigation to an external URL is blocked', async () => {
  const before = handle.page.url();
  await handle.page.evaluate(() => {
    window.location.href = 'https://example.com/';
  });
  await handle.page.waitForTimeout(1500);
  expect(handle.page.url()).toBe(before);
  expect(handle.app.windows()).toHaveLength(1);
});

test('window.open is denied (no new window)', async () => {
  const opened = await handle.page.evaluate(() => window.open('file:///C:/Windows/win.ini') === null);
  expect(opened).toBe(true);
  await handle.page.waitForTimeout(500);
  expect(handle.app.windows()).toHaveLength(1);
});

test('CSP header is served and blocks inline script', async () => {
  const result = await handle.page.evaluate(async () => {
    const res = await fetch('app://bundle/index.html');
    const script = document.createElement('script');
    script.textContent = 'window.__inlineRan = true';
    document.head.appendChild(script);
    return {
      csp: res.headers.get('content-security-policy'),
      inlineRan: (window as { __inlineRan?: boolean }).__inlineRan ?? false,
    };
  });
  expect(result.csp).toContain("script-src 'self'");
  expect(result.csp).toContain("default-src 'none'");
  expect(result.inlineRan).toBe(false);
});

test('app:// refuses path traversal', async () => {
  const status = await handle.page.evaluate(
    async () => (await fetch('app://bundle/..%2F..%2Fpackage.json')).status,
  );
  expect([403, 404]).toContain(status);
});
