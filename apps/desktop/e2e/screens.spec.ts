// Renders every screen with sample data and saves screenshots (visual check,
// and the source of the README images): MB_SCREENS_DIR=… npx playwright test screens
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { test } from '@playwright/test';
import { ClientService } from '@modelbridge/core';
import { ulidIds } from '@modelbridge/local-server';
import { createDesktopRepos, createRepos, openDatabase } from '@modelbridge/storage-local';
import { APP_DIR, clearKeyring, createTestData, launchApp, seedReady, type TestData } from './fixtures';
import { GOOD_KEY } from './mock-provider';

const OUT = process.env.MB_SCREENS_DIR ?? path.join(APP_DIR, 'test-results', 'screens');
let data: TestData;

function seedUsage(dir: string) {
  const db = openDatabase(path.join(dir, 'modelbridge.db'));
  const repos = createRepos(db);
  const clients = new ClientService(repos.clients, ulidIds, { now: () => new Date() });
  const cc = repos.clients.getByName('e2e-client')!;
  repos.clients.update(cc.id, { name: 'claude-code' });
  const codex = clients.create('codex', ['list_available_models']).client;
  const day = (n: number) => {
    const d = new Date(Date.now() - n * 86_400_000);
    return {
      iso: d.toISOString(),
      day: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    };
  };
  let i = 0;
  for (let n = 6; n >= 0; n--) {
    for (const [client, model, provider, inTok, outTok] of [
      [cc.id, 'gpt-mock-text', 'openai', 1200 + n * 300, 400 + n * 90],
      [codex.id, 'claude-mock', 'anthropic', 2500 - n * 200, 900 - n * 60],
    ] as const) {
      const { iso, day: d } = day(n);
      const id = `req_seed${i++}`;
      repos.requests.insert({
        id,
        clientId: client,
        tool: 'generate_text',
        providerId: provider,
        modelId: model,
        state: 'running',
        startedAt: iso,
        finishedAt: null,
        durationMs: null,
        usage: null,
        errorCode: null,
        content: null,
      });
      repos.requests.finish(id, {
        state: 'completed',
        finishedAt: iso,
        durationMs: 1800,
        usage: {
          inputTokens: inTok,
          outputTokens: outTok,
          cachedInputTokens: 0,
          imageCount: null,
          source: 'provider',
        },
        errorCode: null,
        providerId: provider,
        modelId: model,
        content: null,
        usageDay: d,
      });
    }
  }
  const { iso, day: d } = day(1);
  repos.requests.insert({
    id: 'req_img',
    clientId: cc.id,
    tool: 'generate_image',
    providerId: 'openai',
    modelId: 'gpt-image-mock',
    state: 'running',
    startedAt: iso,
    finishedAt: null,
    durationMs: null,
    usage: null,
    errorCode: null,
    content: null,
  });
  repos.requests.finish('req_img', {
    state: 'completed',
    finishedAt: iso,
    durationMs: 21000,
    usage: {
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      imageCount: 1,
      source: 'unknown',
    },
    errorCode: null,
    providerId: 'openai',
    modelId: 'gpt-image-mock',
    content: null,
    usageDay: d,
  });
  repos.requests.insert({
    id: 'req_err',
    clientId: codex.id,
    tool: 'review_code',
    providerId: 'anthropic',
    modelId: 'claude-mock',
    state: 'running',
    startedAt: iso,
    finishedAt: null,
    durationMs: null,
    usage: null,
    errorCode: null,
    content: null,
  });
  repos.requests.finish('req_err', {
    state: 'failed',
    finishedAt: iso,
    durationMs: 400,
    usage: null,
    errorCode: 'RATE_LIMITED',
    providerId: 'anthropic',
    modelId: 'claude-mock',
    content: null,
    usageDay: d,
  });
  createDesktopRepos(db).prices.upsert({
    providerId: 'anthropic',
    modelId: 'claude-mock',
    inputPerMtokMicros: 3_000_000,
    outputPerMtokMicros: 15_000_000,
    cachedInputPerMtokMicros: null,
    perImageMicros: null,
    currency: 'USD',
    updatedAt: new Date().toISOString(),
  });
  db.close();
}

test('screenshots of every screen', async () => {
  test.setTimeout(180_000);
  mkdirSync(OUT, { recursive: true });
  data = await createTestData({
    prefs: { autoStartServer: true, language: process.env.MB_SCREENS_LANG ?? 'vi' },
  });
  await seedReady(data, GOOD_KEY);
  seedUsage(data.dir);
  const h = await launchApp(data);
  try {
    await h.page.setViewportSize({ width: 1280, height: 820 });
    await h.page
      .getByTestId('server-state')
      .filter({ hasText: /Đang chạy|Running/ })
      .first()
      .waitFor({ timeout: 30_000 });
    for (const theme of ['light', 'dark'] as const) {
      await h.page.evaluate((t) => window.modelbridge.invoke('prefs:set', { theme: t }), theme);
      await h.page.reload();
      for (const route of [
        'overview',
        'connections',
        'providers',
        'models',
        'workspaces',
        'clients',
        'tools',
        'usage',
        'artifacts',
        'history',
        'settings',
      ]) {
        await h.page.locator(`[data-route="${route}"]`).click();
        await h.page.getByTestId(`page-${route}`).waitFor();
        await h.page.waitForTimeout(route === 'usage' ? 1200 : 500);
        await h.page.screenshot({ path: path.join(OUT, `${theme}-${route}.png`), fullPage: true });
      }
    }
    await h.page.evaluate(() =>
      window.modelbridge.invoke('prefs:set', { theme: 'light', wizardCompleted: false }),
    );
    await h.page.reload();
    await h.page.getByTestId('wizard').waitFor();
    await h.page.screenshot({ path: path.join(OUT, 'light-wizard.png') });
  } finally {
    await h.quit();
    await clearKeyring(data);
    data.cleanup();
  }
});
