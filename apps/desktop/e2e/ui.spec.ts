// Management UI end-to-end with a mock provider (no network, no cost).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ROUTES_FOR_TEST } from './routes';
import {
  clearKeyring,
  createTestData,
  freePort,
  installFakeCli,
  integrationSandbox,
  launchApp,
  seedReady,
  type LaunchedApp,
  type TestData,
} from './fixtures';
import { BAD_KEY, GOOD_KEY, startMockOpenAI, type MockProvider } from './mock-provider';

let data: TestData;
let mock: MockProvider;
let h: LaunchedApp | null = null;

test.beforeEach(async () => {
  mock = await startMockOpenAI();
});
test.afterEach(async () => {
  await h?.quit();
  h = null;
  await mock.close();
  await clearKeyring(data).catch(() => undefined);
  await data.cleanup();
});

const env = () => ({ MODELBRIDGE_TEST_OPENAI_BASE_URL: mock.baseUrl });

async function waitRunning(page: Page) {
  await expect(page.getByTestId('server-state').first()).toHaveText(/Running/, { timeout: 40_000 });
}

async function mcpCall(endpoint: string, token: string, prompt: string) {
  const client = new Client({ name: 'e2e', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const r = await client.callTool({ name: 'generate_text', arguments: { prompt } });
  await client.close();
  return r;
}

test('the whole sidebar and the key form work with Tab/Enter only', async () => {
  data = await createTestData();
  h = await launchApp(data, env());
  const { page } = h;
  await page.locator('[data-route="overview"]').focus();
  for (const [i, route] of ROUTES_FOR_TEST.entries()) {
    if (i > 0) await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAttribute('data-route', route);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`page-${route}`)).toBeVisible();
    await page.locator(`[data-route="${route}"]`).focus();
  }
  // Providers: open "Advanced (optional)" with the keyboard, Tab to the OpenAI key field, type, Enter submits.
  await page.locator('[data-route="providers"]').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('advanced-api-keys').locator('summary').focus();
  await page.keyboard.press('Enter');
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    if ((await page.locator(':focus').getAttribute('data-testid')) === 'key-input-openai') break;
  }
  await expect(page.locator(':focus')).toHaveAttribute('data-testid', 'key-input-openai');
  await page.keyboard.type(GOOD_KEY);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('test-ok-openai')).toBeVisible();
  // The renderer only ever sees the masked key.
  const providers = await page.evaluate(() => window.modelbridge.invoke('providers:list'));
  expect(JSON.stringify(providers)).not.toContain(GOOD_KEY.slice(8, -4));
});

test('first-run wizard (API key, advanced): key → test → default model → folder → server → Claude Code, then running with a default model', async () => {
  data = await createTestData({ prefs: { wizardCompleted: false } });
  const cli = await installFakeCli(data, ['claude']);
  h = await launchApp(data, { ...env(), MODELBRIDGE_E2E_INTEGRATION_ENV: integrationSandbox(data, cli) });
  const { page } = h;
  await expect(page.getByTestId('wizard')).toBeVisible();
  // Accounts are the default; the API key path is the secondary choice.
  await expect(page.getByTestId('wizard-method-accounts')).toBeChecked();
  await page.getByTestId('wizard-method-keys').check();
  await expect(page.getByTestId('billing-notice')).toBeVisible();

  await page.getByTestId('key-input-openai').fill(GOOD_KEY);
  await page.getByTestId('key-save-openai').click();
  await expect(page.getByTestId('test-ok-openai')).toBeVisible();
  await page.getByTestId('wizard-next').click();

  await expect(page.getByTestId('test-ok-openai')).toBeVisible();
  await page.getByTestId('wizard-next').click();

  await page.getByTestId('wizard-default-text').selectOption('openai/gpt-mock-text');
  await expect(page.getByTestId('wizard-default-text')).toHaveValue('openai/gpt-mock-text');
  // Going back and forth keeps progress.
  await page.getByTestId('wizard-back').click();
  await expect(page.getByTestId('wizard-step-test')).toBeVisible();
  await page.getByTestId('wizard-next').click();
  await expect(page.getByTestId('wizard-default-text')).toHaveValue('openai/gpt-mock-text');
  await page.getByTestId('wizard-next').click();

  await expect(page.getByTestId('wizard-step-output')).toBeVisible();
  await page.getByTestId('wizard-next').click();

  await page.getByTestId('wizard-start-server').click();
  await waitRunning(page);
  await page.getByTestId('wizard-next').click();

  await page.getByTestId('connect-claude-code').click();
  await page.getByTestId('connect-preview').click();
  await expect(page.getByTestId('preview-entry')).toHaveValue(/Bearer mb_…/);
  await page.getByTestId('connect-confirm').click();
  await expect(page.getByTestId('connect-done')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('integration-state-claude-code')).toHaveAttribute('data-state', 'configured');
  const calls = readFileSync(cli.log, 'utf8');
  expect(calls).toContain('"--header","Authorization: Bearer mb_');

  await page.getByTestId('wizard-finish').click();
  await expect(page.getByTestId('page-overview')).toBeVisible();
  const status = await page.evaluate(() => window.modelbridge.invoke('server:status'));
  expect(status).toMatchObject({ ok: true, data: { state: 'running' } });
  const models = await page.evaluate(() => window.modelbridge.invoke('models:list'));
  expect(models).toMatchObject({
    ok: true,
    data: { defaults: [{ capability: 'text', providerId: 'openai', modelId: 'gpt-mock-text' }] },
  });
});

test('wizard blocks step 3 when the key fails the test', async () => {
  data = await createTestData({ prefs: { wizardCompleted: false } });
  h = await launchApp(data, env());
  const { page } = h;
  await page.getByTestId('wizard-method-keys').check();
  await page.getByTestId('key-input-openai').fill(BAD_KEY);
  await page.getByTestId('key-save-openai').click();
  await expect(page.getByTestId('test-fail-openai')).toBeVisible();
  await page.getByTestId('wizard-next').click();
  await expect(page.getByTestId('test-fail-openai')).toContainText('API key is invalid');
  await expect(
    page.getByTestId('test-fail-openai').getByRole('button', { name: /API keys page/ }),
  ).toBeVisible();
  await expect(page.getByTestId('wizard-next')).toBeDisabled();
});

test('usage totals update live after a request, and the CSV export matches the UI without secrets', async () => {
  data = await createTestData({ prefs: { autoStartServer: true } });
  const { token } = await seedReady(data, GOOD_KEY);
  const csv = path.join(data.dir, 'export.csv');
  h = await launchApp(data, { ...env(), MODELBRIDGE_E2E_SAVE_PATH: csv });
  const { page } = h;
  await waitRunning(page);
  const endpoint = (await page.getByTestId('endpoint').textContent())!.trim();
  await page.locator('[data-route="usage"]').click();
  await expect(page.getByTestId('total-requests')).toHaveText('0');

  const r = await mcpCall(endpoint, token, 'SECRET-PROMPT-TEXT');
  expect(r.isError).toBeFalsy();
  // No reload: the 3 s live refresh picks it up.
  await expect(page.getByTestId('total-requests')).toHaveText('1', { timeout: 10_000 });
  await expect(page.getByTestId('total-input')).toHaveText('11');

  await page.getByRole('button', { name: 'Export CSV' }).click();
  await expect(page.getByText('Exported 1 rows.')).toBeVisible();
  const text = readFileSync(csv, 'utf8');
  expect(text.charCodeAt(0)).toBe(0xfeff);
  const [header, ...rows] = text.slice(1).trim().split('\r\n');
  expect(header).toBe(
    'day,provider,model,client,requests,input_tokens,output_tokens,cached_input_tokens,images,requests_without_usage',
  );
  const sum = (col: number) => rows.reduce((a, l) => a + Number(l.split(',')[col]), 0);
  expect(sum(4)).toBe(1);
  expect(sum(5)).toBe(11);
  expect(sum(6)).toBe(7);
  expect(text).not.toContain('SECRET-PROMPT');
  expect(text).not.toMatch(/mb_[A-Za-z0-9_-]{20}|sk-proj/);
});

test('settings: invalid values are not saved; a port change offers a restart and the new endpoint shows', async () => {
  data = await createTestData({ prefs: { autoStartServer: true } });
  h = await launchApp(data, env());
  const { page } = h;
  await waitRunning(page);
  await page.locator('[data-route="settings"]').click();
  const timeout = page.getByTestId('setting-timeout-text');
  const before = await timeout.inputValue();
  await timeout.fill('-5');
  await page.getByTestId('settings-save').click();
  await expect(page.getByText('timeout-text must be an integer between 5 and 3600.')).toBeVisible();
  await page.reload();
  await page.locator('[data-route="settings"]').click();
  await expect(page.getByTestId('setting-timeout-text')).toHaveValue(before);

  const port = await freePort();
  await page.getByTestId('setting-port').fill(String(port));
  await page.getByTestId('settings-save').click();
  await page.getByRole('button', { name: 'Restart' }).last().click();
  await page.locator('[data-route="overview"]').click();
  await expect(page.getByTestId('endpoint')).toHaveText(`http://127.0.0.1:${port}/mcp`, { timeout: 40_000 });
});

test('granting a paid tool asks for cost confirmation', async () => {
  data = await createTestData();
  await seedReady(data, GOOD_KEY, ['list_available_models']);
  h = await launchApp(data, env());
  const { page } = h;
  await page.locator('[data-route="clients"]').click();
  await page.getByTestId('client-e2e-client').getByRole('button', { name: 'Edit permissions' }).click();
  await page.getByTestId('tool-generate_image').check();
  await expect(page.getByTestId('cost-warning')).toBeVisible();
  await page.getByTestId('save-permissions').click();
  await expect(page.getByRole('heading', { name: 'Allow paid tools?' })).toBeVisible();
  await page.getByRole('button', { name: 'I understand, allow' }).click();
  await expect(page.getByTestId('client-e2e-client')).toContainText('generate_image');
});

test('one-click Codex connection: cancel removes the temp client; connect, verified connection, disconnect', async () => {
  data = await createTestData({ prefs: { autoStartServer: true } });
  await seedReady(data, GOOD_KEY);
  const codexHome = path.join(data.dir, 'client-home', '.codex');
  mkdirSync(codexHome, { recursive: true });
  h = await launchApp(data, env());
  const { page } = h;
  await waitRunning(page);
  const endpoint = (await page.getByTestId('endpoint').textContent())!.trim();
  await page.locator('[data-route="connections"]').click();
  await expect(page.getByTestId('integration-state-claude-code')).toHaveAttribute(
    'data-state',
    'not-installed',
  );
  await expect(page.getByTestId('connect-claude-code')).toBeDisabled();

  const clients = async () =>
    (
      (await page.evaluate(() => window.modelbridge.invoke('clients:list'))) as {
        data: Array<{ name: string }>;
      }
    ).data.map((c) => c.name);
  await page.getByTestId('connect-codex').click();
  await expect(page.getByTestId('tool-list_available_models')).toBeChecked();
  await expect(page.getByTestId('tool-generate_image')).not.toBeChecked();
  await page.getByTestId('connect-preview').click();
  await expect(page.getByTestId('preview-entry')).toHaveValue(/MODELBRIDGE_TOKEN = "mb_…/);
  expect(await clients()).toContain('codex');
  await page.getByTestId('connect-cancel').click();
  await expect.poll(clients).toEqual(['e2e-client']);
  expect(existsSync(path.join(codexHome, 'config.toml'))).toBe(false);

  await page.getByTestId('connect-codex').click();
  await page.getByTestId('connect-preview').click();
  await page.getByTestId('connect-confirm').click();
  await expect(page.getByTestId('connect-done')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('integration-state-codex')).toHaveAttribute('data-state', 'configured');

  // "Connected" only after a real authenticated request with the written token.
  const token = /MODELBRIDGE_TOKEN = "(mb_[^"]+)"/.exec(
    readFileSync(path.join(codexHome, 'config.toml'), 'utf8'),
  )![1]!;
  const client = new Client({ name: 'codex-sim', version: '1' }, { versionNegotiation: { mode: 'legacy' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  await client.listTools();
  await client.close();
  await expect(page.getByTestId('integration-state-codex')).toHaveAttribute('data-state', 'connected', {
    timeout: 15_000,
  });

  await page.getByTestId('disconnect-codex').click();
  await page.getByRole('button', { name: 'Disconnect' }).last().click();
  await expect(page.getByTestId('integration-state-codex')).toHaveAttribute('data-state', 'not-configured');
  expect(readFileSync(path.join(codexHome, 'config.toml'), 'utf8')).not.toContain('modelbridge');
});
