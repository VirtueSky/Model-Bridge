// CLI account providers, account-first wizard, workspaces and subscription usage
// (add-cli-account-providers 8.2–8.5) with fake Claude Code / Codex CLIs.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createRepos, openDatabase } from '@modelbridge/storage-local';
import {
  clearKeyring,
  cliProviderEnv,
  createTestData,
  installFakeCli,
  integrationSandbox,
  launchApp,
  type LaunchedApp,
  type TestData,
} from './fixtures';

let data: TestData;
let h: LaunchedApp | null = null;

test.afterEach(async () => {
  await h?.quit();
  h = null;
  await clearKeyring(data).catch(() => undefined);
  data.cleanup();
});

const state = (page: Page, id: string) => page.getByTestId(`account-state-${id}`);

test('Providers: account cards first; not installed, logged out → log in from the app → check again → logged in', async () => {
  data = await createTestData();
  const cli = await installFakeCli(data, ['claude']); // Codex is not installed
  const { authFile, ...cliEnv } = cliProviderEnv(data, cli, 'logged_out');
  h = await launchApp(data, cliEnv);
  const { page, app } = h;
  await page.locator('[data-route="providers"]').click();

  // Cards are checked automatically on first open (never calls a model).
  await expect(state(page, 'claude-cli')).toHaveAttribute('data-state', 'logged_out');
  await expect(state(page, 'codex-cli')).toHaveAttribute('data-state', 'not_installed');
  await expect(page.getByTestId('account-codex-cli')).toContainText('Installation guide');
  await expect(page.getByTestId('account-path-codex-cli')).toBeVisible();
  await expect(page.getByTestId('subscription-notice')).toBeVisible();
  // API keys live under "Advanced (optional)", collapsed.
  await expect(page.getByTestId('key-input-openai')).toBeHidden();

  await page.getByTestId('account-login-claude-cli').click();
  await expect(page.getByTestId('account-login-opened-claude-cli')).toBeVisible();
  const terminals = await app.evaluate(() => (globalThis as { __mbTest?: { terminals: unknown[] } }).__mbTest!.terminals);
  expect(terminals).toHaveLength(1);
  expect(JSON.stringify(terminals[0])).toContain('auth login');

  writeFileSync(authFile, 'logged_in'); // the user logged in in the terminal
  await page.getByTestId('account-check-claude-cli').click();
  await expect(state(page, 'claude-cli')).toHaveAttribute('data-state', 'logged_in');
  expect(readFileSync(cli.log, 'utf8')).not.toContain('"run":true'); // checks never run a model
});

test('Providers: add a second Claude account, log in to it and switch back and forth without logging out', async () => {
  data = await createTestData();
  const cli = await installFakeCli(data, ['claude']);
  const { authFile: _a, ...cliEnv } = cliProviderEnv(data, cli, 'logged_in');
  h = await launchApp(data, cliEnv);
  const { page } = h;
  await page.locator('[data-route="providers"]').click();
  await page.getByTestId('account-add-claude-cli').click();
  await page.getByTestId('account-add-label-claude-cli').fill('Work');
  await page.getByTestId('account-add-save-claude-cli').click();
  const work = page.locator('[data-testid^="account-row-acc_"]');
  await expect(work).toContainText('Work');
  await expect(work).toHaveAttribute('data-active', 'false');
  const id = ((await work.getAttribute('data-testid')) ?? '').replace('account-row-', '');
  const home = path.join(data.dir, 'cli-accounts', 'claude-cli', id);
  await expect.poll(() => existsSync(home)).toBe(true); // created when the login terminal opens
  writeFileSync(path.join(home, 'fake-login'), 'work@example.com');
  await page.getByTestId('account-check-claude-cli').click();
  await expect(work).toContainText('work@example.com');

  await page.getByTestId(`account-use-${id}`).click();
  await expect(work).toHaveAttribute('data-active', 'true');
  await expect(state(page, 'claude-cli')).toHaveAttribute('data-state', 'logged_in');
  await page.getByTestId('account-use-default-claude-cli').click();
  await expect(work).toHaveAttribute('data-active', 'false');
  await expect(state(page, 'claude-cli')).toHaveAttribute('data-state', 'logged_in');
});

test('wizard with logged-in accounts only: no API key, defaults for claude-cli and codex-cli, server running, Claude Code connected', async () => {
  data = await createTestData({ prefs: { wizardCompleted: false } });
  const cli = await installFakeCli(data, ['claude', 'codex']);
  const { authFile: _a, ...cliEnv } = cliProviderEnv(data, cli, 'logged_in');
  h = await launchApp(data, { ...cliEnv, MODELBRIDGE_E2E_INTEGRATION_ENV: integrationSandbox(data, cli) });
  const { page } = h;
  await expect(page.getByTestId('wizard-method-accounts')).toBeChecked();
  await expect(page.getByTestId('subscription-notice')).toBeVisible();
  await expect(page.getByTestId('key-input-openai')).toHaveCount(0);
  await page.getByTestId('wizard-next').click();

  await expect(state(page, 'claude-cli')).toHaveAttribute('data-state', 'logged_in');
  await expect(state(page, 'codex-cli')).toHaveAttribute('data-state', 'logged_in');
  await page.getByTestId('wizard-next').click();

  await page.getByTestId('wizard-default-text').selectOption('claude-cli/default');
  await expect(page.getByTestId('wizard-default-text')).toHaveValue('claude-cli/default');
  await page.getByTestId('wizard-next').click();
  await expect(page.getByTestId('wizard-step-output')).toBeVisible();
  await page.getByTestId('wizard-next').click();
  await page.getByTestId('wizard-start-server').click();
  await expect(page.getByTestId('server-state').first()).toHaveText(/Running/, { timeout: 40_000 });
  await page.getByTestId('wizard-next').click();
  await page.getByTestId('connect-claude-code').click();
  await page.getByTestId('connect-preview').click();
  await page.getByTestId('connect-confirm').click();
  await expect(page.getByTestId('connect-done')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('integration-state-claude-code')).toHaveAttribute('data-state', 'configured');
  await page.getByTestId('wizard-finish').click();
  await expect(page.getByTestId('page-overview')).toBeVisible();

  const models = (await page.evaluate(() => window.modelbridge.invoke('models:list'))) as {
    data: { defaults: { capability: string; scope: string; providerId: string; modelId: string }[] };
  };
  expect(models.data.defaults).toEqual(
    expect.arrayContaining([
      { capability: 'text', scope: '*', providerId: 'claude-cli', modelId: 'default' },
      { capability: 'text', scope: 'claude-cli', providerId: 'claude-cli', modelId: 'default' },
      { capability: 'text', scope: 'codex-cli', providerId: 'codex-cli', modelId: 'default' },
    ]),
  );
  const providers = (await page.evaluate(() => window.modelbridge.invoke('providers:list'))) as {
    data: { hasKey: boolean }[];
  };
  expect(providers.data.every((p) => !p.hasKey)).toBe(true);
});

test('wizard: a logged-out Codex offers login and check again, and cannot be used for step 3', async () => {
  data = await createTestData({ prefs: { wizardCompleted: false } });
  const cli = await installFakeCli(data, ['codex']);
  const { authFile, ...cliEnv } = cliProviderEnv(data, cli, 'logged_out');
  h = await launchApp(data, cliEnv);
  const { page } = h;
  await page.getByTestId('wizard-next').click();
  await expect(state(page, 'codex-cli')).toHaveAttribute('data-state', 'logged_out');
  await expect(page.getByTestId('account-login-codex-cli')).toBeVisible();
  await expect(page.getByTestId('wizard-next')).toBeDisabled();
  writeFileSync(authFile, 'logged_in');
  await page.getByTestId('account-check-codex-cli').click();
  await expect(state(page, 'codex-cli')).toHaveAttribute('data-state', 'logged_in');
  await expect(page.getByTestId('wizard-next')).toBeEnabled();
});

test('workspaces: add, cancel enabling writes keeps read-only, confirm allows, home folder is refused', async () => {
  data = await createTestData();
  // Outside the data folder (which can never be a workspace).
  const outside = mkdtempSync(path.join(tmpdir(), 'mb-e2e-ws-'));
  const project = path.join(outside, 'game');
  mkdirSync(project, { recursive: true });
  h = await launchApp(data, { MODELBRIDGE_E2E_PICK_DIR: project });
  const { page, app } = h;
  await page.locator('[data-route="workspaces"]').click();
  await page.getByTestId('workspace-add').click();
  const row = page.locator('[data-testid^="workspace-ws_"]').first();
  await expect(row).toContainText('game');
  const id = ((await row.getAttribute('data-testid')) ?? '').replace('workspace-', '');
  await expect(page.getByTestId(`workspace-mode-${id}`)).toHaveText('Read-only');

  await page.getByTestId(`workspace-write-${id}`).click();
  await expect(page.getByRole('dialog')).toContainText('EDIT', { ignoreCase: true });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId(`workspace-mode-${id}`)).toHaveText('Read-only');
  const list = (await page.evaluate(() => window.modelbridge.invoke('workspaces:list'))) as {
    data: { allowWrite: boolean }[];
  };
  expect(list.data[0]!.allowWrite).toBe(false);

  await page.getByTestId(`workspace-write-${id}`).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Allow writes' }).click();
  await expect(page.getByTestId(`workspace-mode-${id}`)).toHaveText('Writes allowed');

  await app.evaluate((_e, home) => {
    process.env.MODELBRIDGE_E2E_PICK_DIR = home;
  }, homedir());
  await page.getByTestId('workspace-add').click();
  await expect(page.getByTestId('workspace-error')).toBeVisible();
  await expect(page.locator('[data-testid^="workspace-ws_"]')).toHaveCount(1);
  rmSync(outside, { recursive: true, force: true });
});

test('usage: subscription requests show tokens under "Subscription" with no price input and no money', async () => {
  data = await createTestData();
  const db = openDatabase(path.join(data.dir, 'modelbridge.db'));
  const repos = createRepos(db);
  const { ClientService } = await import('@modelbridge/core');
  const { ulidIds } = await import('@modelbridge/local-server');
  const client = new ClientService(repos.clients, ulidIds, { now: () => new Date() }).create('codex', []).client.id;
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  for (let i = 0; i < 50; i++) {
    const id = `req_sub${i}`;
    repos.requests.insert({
      id,
      clientId: client,
      tool: 'ask_codex',
      providerId: 'codex-cli',
      modelId: 'default',
      state: 'running',
      startedAt: now.toISOString(),
      finishedAt: null,
      durationMs: null,
      usage: null,
      errorCode: null,
      content: null,
    });
    repos.requests.finish(id, {
      state: 'completed',
      finishedAt: now.toISOString(),
      durationMs: 1000,
      usage: { inputTokens: 3000, outputTokens: 1000, cachedInputTokens: 0, imageCount: null, source: 'provider' },
      errorCode: null,
      providerId: 'codex-cli',
      modelId: 'default',
      content: null,
      usageDay: day,
      agentMode: 'ask',
    });
  }
  db.close();
  h = await launchApp(data);
  const { page } = h;
  await page.locator('[data-route="usage"]').click();
  await expect(page.getByTestId('source-subscription-requests')).toHaveText('50');
  await expect(page.getByTestId('source-subscription-tokens')).toHaveText('200,000');
  await expect(page.getByTestId('total-cost')).toHaveCount(0);
  const options = await page.locator('#price-model option').allTextContents();
  expect(options.some((o) => o.startsWith('codex-cli'))).toBe(false);
});
