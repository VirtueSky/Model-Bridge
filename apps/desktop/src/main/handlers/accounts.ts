// IPC handlers for provider accounts, CLI account providers (claude-cli, codex-cli) and workspaces
// (change add-cli-account-providers, task 8.1). Same repositories and adapters
// as the CLI admin commands.
import path from 'node:path';
import { CLI_NOT_INSTALLED, CLI_PROVIDER_IDS, type CliProviderId, type WorkspaceRecord } from '@modelbridge/core';
import { isExecutableFile } from '@modelbridge/proc';
import { inVerifiedRange } from '@modelbridge/providers';
import { PROVIDER_LINKS } from '../../shared/domain.js';
import type { CliProviderView, WorkspaceView } from '../../shared/ipc.js';
import { UserFacingError, type Handlers } from '../ipc/router.js';
import type { Services } from '../services.js';
import { loginTerminalCommand } from '../terminal.js';
import { accountView } from './data.js';

const RECENT_DAYS = 30;

export function createAccountHandlers(s: Services): Handlers {
  const { ctx } = s;

  const adapterOf = (id: CliProviderId) => {
    const a = ctx.cli[id];
    if (!a) throw new UserFacingError('MODEL_UNAVAILABLE', `${id} is not available in this build.`);
    return a;
  };

  const cliView = (id: CliProviderId): CliProviderView => {
    const accounts = ctx.accounts.list(id).map(accountView);
    const p = ctx.repos.providers.get(id);
    const adapter = adapterOf(id);
    const installed = Boolean(p.authCheckedAt) && p.lastTestResult !== CLI_NOT_INSTALLED;
    const version = p.cliVersion ?? null;
    return {
      id,
      enabled: p.enabled,
      installed,
      configuredPath: p.executablePath ?? null,
      resolvedPath: installed ? adapter.resolveExecutable() : null,
      version,
      versionSupported: version ? inVerifiedRange(version, adapter.profile.versionRange) : null,
      verifiedRange: [...adapter.profile.versionRange],
      authStatus: installed ? (p.authStatus ?? 'unknown') : 'unknown',
      checkedAt: p.authCheckedAt ?? null,
      accounts,
      installUrl: adapter.profile.installUrl,
      usageUrl: PROVIDER_LINKS[id].billingUrl,
      loginCommand: adapter.profile.login.display,
    };
  };

  const available = () => CLI_PROVIDER_IDS.filter((id) => ctx.cli[id]);

  const workspaceView = (w: WorkspaceRecord): WorkspaceView => {
    const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString();
    let read = 0;
    let write = 0;
    for (const r of ctx.repos.requests.list({ limit: 2000 })) {
      if (r.tool !== 'delegate_task' || r.workspaceId !== w.id || r.startedAt < since) continue;
      if (r.agentMode === 'delegate-write') write++;
      else read++;
    }
    return {
      id: w.id,
      name: w.name,
      rootPath: w.rootPath,
      allowWrite: w.allowWrite,
      exists: ctx.repos.workspaces.rootExists(w.id),
      createdAt: w.createdAt,
      recent: { read, write },
    };
  };

  const getWorkspace = (id: string) => {
    const w = ctx.repos.workspaces.get(id);
    if (!w) throw new UserFacingError('NOT_FOUND', `Workspace ${id} was not found.`);
    return w;
  };

  return {
    'cli:list': () => available().map(cliView),
    'cli:check': async (req) => {
      const ids = req?.providerId ? [req.providerId] : available();
      for (const id of ids) {
        adapterOf(id);
        await ctx.refreshCliStatus(id);
      }
      return ids.map(cliView);
    },
    'cli:setPath': async ({ providerId, path: file }) => {
      adapterOf(providerId);
      if (file !== null) {
        if (!path.isAbsolute(file))
          throw new UserFacingError('INVALID_INPUT', 'The path must be absolute.', { path: 'Use a full path.' });
        if (!isExecutableFile(file))
          throw new UserFacingError('INVALID_INPUT', 'That file is not an executable.', { path: 'Not an executable file.' });
      }
      ctx.repos.providers.update(providerId, { executablePath: file });
      await ctx.refreshCliStatus(providerId);
      return cliView(providerId);
    },
    'cli:openLogin': async ({ providerId, accountId }) => {
      const adapter = adapterOf(providerId);
      const exe = adapter.resolveExecutable();
      if (!exe) throw new UserFacingError('MODEL_UNAVAILABLE', 'The CLI was not found. Install it or set its path first.');
      // Fixed argv from the profile; nothing from the renderer reaches the command line.
      const { configDir } = ctx.accounts.cliSession(providerId, accountId);
      await s.shell.launchDetached(
        loginTerminalCommand(
          process.platform,
          exe,
          adapter.profile.login.args,
          configDir ? { [adapter.profile.configDirEnv]: configDir } : {},
        ),
      );
      return { ok: true as const };
    },

    'accounts:add': async ({ providerId, label, key }) => accountView(await ctx.accounts.add(providerId, { label, key })),
    'accounts:activate': ({ providerId, accountId }) => {
      ctx.accounts.activate(providerId, accountId);
      return { ok: true as const };
    },
    'accounts:rename': ({ providerId, accountId, label }) => {
      ctx.accounts.rename(providerId, accountId, label);
      return { ok: true as const };
    },
    'accounts:remove': async ({ providerId, accountId }) => {
      await ctx.accounts.remove(providerId, accountId);
      return { ok: true as const };
    },

    'workspaces:list': () => ctx.repos.workspaces.list().map(workspaceView),
    'workspaces:add': ({ rootPath, name }) =>
      workspaceView(ctx.repos.workspaces.add({ rootPath, name: name ?? path.basename(rootPath) })),
    'workspaces:rename': ({ id, name }) => {
      getWorkspace(id);
      return workspaceView(ctx.repos.workspaces.rename(id, name));
    },
    'workspaces:remove': ({ id }) => {
      getWorkspace(id);
      ctx.repos.workspaces.remove(id);
      return { ok: true as const };
    },
    'workspaces:setAllowWrite': ({ id, allowWrite, confirm }) => {
      getWorkspace(id);
      if (allowWrite && !confirm)
        throw new UserFacingError('CONFIRMATION_REQUIRED', 'Allowing writes needs explicit confirmation.');
      return workspaceView(ctx.repos.workspaces.setAllowWrite(id, allowWrite));
    },
  };
}
