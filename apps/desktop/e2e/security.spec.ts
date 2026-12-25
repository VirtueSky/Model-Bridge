import { expect, test } from '@playwright/test';
import { createTestData, launchApp, type LaunchedApp, type TestData } from './fixtures';

let data: TestData;
let h: LaunchedApp;

test.beforeAll(async () => {
  data = await createTestData();
  h = await launchApp(data);
});
test.afterAll(async () => {
  await h?.quit();
  await data?.cleanup();
});

test('IPC works from the page and rejects unknown channels', async () => {
  const r = await h.page.evaluate(async () => ({
    ok: await window.modelbridge.invoke('app:info'),
    unknown: await (window.modelbridge.invoke as (c: string) => Promise<unknown>)('fs:readFile'),
  }));
  expect(r.ok).toMatchObject({ ok: true });
  expect(r.unknown).toMatchObject({ ok: false, error: { code: 'UNKNOWN_CHANNEL' } });
});

test('the page has no other commands: files, shell, windows and plugins are closed', async () => {
  const errors = await h.page.evaluate(async () => {
    const { invoke } = (window as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a?: object): Promise<unknown> } })
      .__TAURI_INTERNALS__;
    const tries: [string, object][] = [
      ['plugin:opener|open_path', { path: 'C:/Windows/win.ini' }],
      ['plugin:dialog|open', { options: {} }],
      ['plugin:notification|notify', { options: { title: 'x' } }],
      ['plugin:autostart|enable', {}],
      ['plugin:webview|create_webview_window', { options: { label: 'x', url: 'https://example.com' } }],
      ['plugin:event|emit', { event: 'server:status', payload: {} }],
      ['nope', {}],
    ];
    return Promise.all(tries.map(([c, a]) => invoke(c, a).then(() => `${c} worked`, () => null)));
  });
  expect(errors.filter(Boolean)).toEqual([]);
});

test('navigation away and new windows are blocked', async () => {
  const before = h.page.url();
  await h.page.evaluate(() => {
    window.location.href = 'https://example.com/';
  });
  await h.page.waitForTimeout(1200);
  expect(h.page.url()).toBe(before);
  await h.page.evaluate(() => void window.open('https://example.com/'));
  await h.page.waitForTimeout(500);
  expect(h.page.context().pages()).toHaveLength(1);
});

test('CSP blocks inline scripts and foreign requests', async () => {
  const r = await h.page.evaluate(async () => {
    const script = document.createElement('script');
    script.textContent = 'window.__inlineRan = true';
    document.head.appendChild(script);
    return {
      inline: (window as { __inlineRan?: boolean }).__inlineRan ?? false,
      fetched: await fetch('https://example.com/').then(() => true, () => false),
    };
  });
  expect(r).toEqual({ inline: false, fetched: false });
});
