// Renders every screen with sample data and saves screenshots (visual check,
// and the source of the README images): MB_SCREENS_DIR=… npx playwright test screens
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { test } from '@playwright/test';
import { APP_DIR, clearKeyring, cli, createTestData, launchApp, openDb, seedReady, type TestData } from './fixtures';
import { GOOD_KEY } from './mock-provider';

const OUT = process.env.MB_SCREENS_DIR ?? path.join(APP_DIR, 'test-results', 'screens');
let data: TestData;

function seedUsage() {
  cli(data, ['client', 'add', 'codex']);
  const db = openDb(data);
  db.exec("UPDATE clients SET name = 'claude-code' WHERE name = 'e2e-client'");
  const id = (name: string) => (db.prepare('SELECT id FROM clients WHERE name = ?').get(name) as { id: string }).id;
  const [claude, codex] = [id('claude-code'), id('codex')];
  const request = db.prepare(
    `INSERT INTO requests (id, client_id, tool, provider_id, model_id, state, started_at, finished_at, duration_ms,
       input_tokens, output_tokens, usage_source, error_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'provider', ?)`,
  );
  const usage = db.prepare(
    `INSERT INTO usage_daily (day, provider_id, model_id, client_id, request_count, input_tokens, output_tokens, image_count,
       unknown_usage_count) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  );
  const at = (n: number) => {
    const d = new Date(Date.now() - n * 86_400_000);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { iso: d.toISOString(), day };
  };
  let i = 0;
  for (let n = 6; n >= 0; n--) {
    const { iso, day } = at(n);
    for (const [client, provider, model, input, output] of [
      [claude, 'openai', 'gpt-mock-text', 1200 + n * 300, 400 + n * 90],
      [codex, 'anthropic', 'claude-mock', 2500 - n * 200, 900 - n * 60],
    ] as const) {
      request.run(`req_seed${i++}`, client, 'generate_text', provider, model, 'completed', iso, iso, 1800, input, output, null);
      usage.run(day, provider, model, client, input, output, 0, 0);
    }
  }
  const { iso, day } = at(1);
  usage.run(day, 'openai', 'gpt-image-mock', claude, 0, 0, 1, 1);
  request.run('req_err', codex, 'review_code', 'anthropic', 'claude-mock', 'failed', iso, iso, 400, null, null, 'RATE_LIMITED');
  db.exec(`INSERT INTO model_prices (provider_id, model_id, input_per_mtok, output_per_mtok, updated_at)
           VALUES ('anthropic', 'claude-mock', 3000000, 15000000, '${iso}')`);
  db.close();
}

test('screenshots of every screen', async () => {
  test.setTimeout(180_000);
  mkdirSync(OUT, { recursive: true });
  data = await createTestData({
    prefs: { autoStartServer: true, language: process.env.MB_SCREENS_LANG ?? 'vi' },
  });
  await seedReady(data, GOOD_KEY);
  seedUsage();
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
        await h.page.screenshot({ path: path.join(OUT, `${theme}-${route}.png`) });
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
    await data.cleanup();
  }
});
