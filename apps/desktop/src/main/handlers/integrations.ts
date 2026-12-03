// One-click MCP connection for Claude Code, Codex and Claude Desktop (spec
// client-integrations, design D7). Plans create (or rotate) the ModelBridge
// client up front so the preview and manual guide are exact; cancelling a
// plan rolls that back.
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { FREE_TOOLS, type ClientRecord, type ToolName } from '@modelbridge/core';
import {
  BackupStore,
  IntegrationError,
  createAdapters,
  runCommand,
  type ClientAdapter,
  type ConnectOptions,
  type Env,
  type IntegrationId,
  type Runner,
} from '@modelbridge/client-integrations';
import type { IntegrationView } from '../../shared/ipc.js';
import { UserFacingError, type Handlers } from '../ipc/router.js';
import type { Services } from '../services.js';
import { requirePaidConfirmation } from './data.js';

const PLAN_TTL_MS = 15 * 60 * 1000;

interface Plan {
  id: string;
  integration: IntegrationId;
  clientId: string;
  token: string;
  opts: ConnectOptions;
  /** Set when the plan created the client (cancel removes it). */
  created: boolean;
  /** Previous credentials/permissions when the plan rotated an existing client. */
  rollback: Pick<
    ClientRecord,
    'tokenPrefix' | 'tokenVerifier' | 'tokenRotatedAt' | 'revokedAt' | 'permissions'
  > | null;
  expires: number;
}

export interface IntegrationEnvironment {
  env: Env;
  run: Runner;
  arch: string;
  /** argv that runs the stdio bridge. */
  bridgeCommand: string[];
}

/** Real environment, or a sandboxed one for unpackaged e2e runs (MODELBRIDGE_E2E_INTEGRATION_ENV). */
export function integrationEnvironment(
  bridgeCommand: string[],
  allowTestOverride: boolean,
): IntegrationEnvironment {
  const override = allowTestOverride ? process.env.MODELBRIDGE_E2E_INTEGRATION_ENV : undefined;
  if (override) {
    const o = JSON.parse(override) as {
      home: string;
      env: Record<string, string>;
      runEnv?: Record<string, string>;
    };
    return {
      env: { platform: process.platform, home: o.home, env: o.env },
      run: (exe, args, opts) =>
        runCommand(exe, args, { ...opts, env: { ...process.env, ...o.env, ...o.runEnv } }),
      arch: process.arch,
      bridgeCommand,
    };
  }
  return {
    env: { platform: process.platform, home: homedir(), env: process.env },
    run: runCommand,
    arch: process.arch,
    bridgeCommand,
  };
}

export function createIntegrationHandlers(s: Services, ie?: IntegrationEnvironment): Handlers {
  const environment = ie ?? integrationEnvironment([], false);
  const backups = new BackupStore(path.join(s.dataDir, 'integration-backups'));
  const adapters: Record<IntegrationId, ClientAdapter> = createAdapters({
    env: environment.env,
    backups,
    run: environment.run,
    arch: environment.arch,
  });
  const plans = new Map<string, Plan>();
  const { ctx } = s;

  const currentPort = () => s.supervisor.status.port ?? ctx.repos.settings.get().port;
  const endpoint = () => `http://127.0.0.1:${currentPort()}/mcp`;
  const bridgeEnv = (): Record<string, string> =>
    process.env.MODELBRIDGE_HOME ? { MODELBRIDGE_HOME: s.dataDir } : {};

  const connectOptions = (token: string): ConnectOptions => ({
    url: endpoint(),
    token,
    bridgeCommand: environment.bridgeCommand,
    bridgeEnv: bridgeEnv(),
  });

  async function view(id: IntegrationId): Promise<IntegrationView> {
    const a = adapters[id];
    const base = {
      id,
      experimental: a.experimental,
      installUrl: a.installUrl,
      backups: a.backupCount(),
    };
    const d = await a.detect();
    const mapping = s.desktop.integrations.forIntegration(id);
    const client = mapping ? ctx.repos.clients.get(mapping.clientId) : null;
    const common = {
      ...base,
      installed: d.installed,
      automatic: d.automatic,
      version: d.version,
      clientId: client?.id ?? null,
      lastSeenAt: client?.lastSeenAt ?? null,
      appliedAt: mapping?.appliedAt ?? null,
      detail: d.detail,
    };
    if (!d.installed)
      return { ...common, state: 'not-installed', staleReason: null, configuredUrl: null, transport: null };
    let insp;
    try {
      insp = await a.inspect();
    } catch (err) {
      return {
        ...common,
        state: 'unknown',
        staleReason: null,
        configuredUrl: null,
        transport: null,
        detail: err instanceof IntegrationError ? err.message : 'Could not read the client configuration.',
      };
    }
    const result = { ...common, configuredUrl: insp.url, transport: insp.transport };
    if (!insp.configured) return { ...result, state: 'not-configured', staleReason: null };
    let staleReason: IntegrationView['staleReason'] = null;
    if (insp.transport === 'http' && insp.url && insp.url !== endpoint()) staleReason = 'port';
    else if (
      insp.transport === 'stdio' &&
      insp.command &&
      environment.bridgeCommand[0] &&
      path.resolve(insp.command) !== path.resolve(environment.bridgeCommand[0])
    )
      staleReason = 'command';
    else if (
      client &&
      (client.revokedAt ||
        (client.tokenRotatedAt && mapping?.appliedAt && client.tokenRotatedAt > mapping.appliedAt))
    )
      staleReason = 'token';
    if (staleReason) return { ...result, state: 'stale', staleReason };
    // "Connected" only after an authenticated request since the last apply — never just because we wrote the config.
    // `>=`: a request in the same millisecond as the apply (ISO timestamps, ms resolution) still counts.
    const connected = Boolean(
      client?.lastSeenAt && (!mapping?.appliedAt || client.lastSeenAt >= mapping.appliedAt),
    );
    return { ...result, state: connected ? 'connected' : 'configured', staleReason: null };
  }

  function takePlan(planId: string): Plan {
    const plan = plans.get(planId);
    if (!plan || plan.expires < Date.now()) {
      if (plan) void cancel(plan);
      throw new UserFacingError('PLAN_EXPIRED', 'This connection preview has expired. Start again.');
    }
    return plan;
  }

  async function cancel(plan: Plan): Promise<void> {
    plans.delete(plan.id);
    if (plan.created) {
      ctx.clients.remove(plan.clientId);
    } else if (plan.rollback) {
      ctx.repos.clients.update(plan.clientId, plan.rollback);
    }
  }

  const uniqueName = (base: string) => {
    let name = base;
    for (let i = 2; ctx.repos.clients.getByName(name); i++) name = `${base}-${i}`;
    return name;
  };

  const toUserError = (err: unknown): never => {
    if (err instanceof IntegrationError) throw new UserFacingError(err.code, err.message);
    throw err;
  };

  return {
    'integrations:list': async () => Promise.all((Object.keys(adapters) as IntegrationId[]).map(view)),

    'integrations:plan': async ({ id, tools, confirmPaid }) => {
      const adapter = adapters[id];
      const d = await adapter.detect();
      if (!d.installed) throw new UserFacingError('NOT_INSTALLED', 'This client is not installed.');
      const mapping = s.desktop.integrations.forIntegration(id);
      const existing = mapping ? ctx.repos.clients.get(mapping.clientId) : null;
      const granted: ToolName[] = tools.length ? tools : [...FREE_TOOLS];
      requirePaidConfirmation(
        granted,
        existing && !existing.revokedAt ? existing.permissions : [],
        confirmPaid,
      );
      let plan: Plan;
      if (existing) {
        const rollback = {
          tokenPrefix: existing.tokenPrefix,
          tokenVerifier: existing.tokenVerifier,
          tokenRotatedAt: existing.tokenRotatedAt,
          revokedAt: existing.revokedAt,
          permissions: existing.permissions,
        };
        const issued = ctx.clients.rotate(existing.id);
        ctx.clients.setPermissions(existing.id, granted);
        plan = {
          id: randomUUID(),
          integration: id,
          clientId: existing.id,
          token: issued.token,
          opts: connectOptions(issued.token),
          created: false,
          rollback,
          expires: Date.now() + PLAN_TTL_MS,
        };
      } else {
        const issued = ctx.clients.create(uniqueName(id), granted);
        plan = {
          id: randomUUID(),
          integration: id,
          clientId: issued.client.id,
          token: issued.token,
          opts: connectOptions(issued.token),
          created: true,
          rollback: null,
          expires: Date.now() + PLAN_TTL_MS,
        };
      }
      plans.set(plan.id, plan);
      try {
        const change = await adapter.plan(plan.opts);
        return {
          planId: plan.id,
          kind: change.kind,
          target: change.target,
          commands: change.commands,
          entry: change.entry,
          notes: change.notes,
        };
      } catch (err) {
        await cancel(plan);
        return toUserError(err);
      }
    },

    'integrations:apply': async ({ planId }) => {
      const plan = takePlan(planId);
      try {
        await adapters[plan.integration].apply(plan.opts);
      } catch (err) {
        // Keep the plan so the renderer can offer the manual guide with this token.
        s.logger.warn('integration apply failed', {
          integration: plan.integration,
          code: (err as IntegrationError).code,
        });
        return toUserError(err);
      }
      plans.delete(planId);
      s.desktop.integrations.assign(plan.clientId, plan.integration);
      s.desktop.integrations.markApplied(plan.clientId, new Date().toISOString());
      return view(plan.integration);
    },

    'integrations:cancel': async ({ planId }) => {
      const plan = plans.get(planId);
      if (plan) await cancel(plan);
      return { ok: true as const };
    },

    'integrations:manual': ({ planId, reveal }) => {
      const plan = takePlan(planId);
      const guide = adapters[plan.integration].manual(plan.opts, reveal);
      if (reveal) {
        // The user takes over: the client stays and is tagged so the card can track it.
        plans.delete(planId);
        s.desktop.integrations.assign(plan.clientId, plan.integration);
        s.desktop.integrations.markApplied(plan.clientId, new Date().toISOString());
      }
      return { ...guide, revealed: reveal };
    },

    'integrations:disconnect': async ({ id }) => {
      await adapters[id].remove().catch(toUserError);
      const mapping = s.desktop.integrations.forIntegration(id);
      if (mapping) {
        const client = ctx.repos.clients.get(mapping.clientId);
        if (client && !client.revokedAt) ctx.clients.revoke(client.id);
        s.desktop.integrations.markApplied(mapping.clientId, null);
      }
      return view(id);
    },

    'integrations:openConfig': async ({ id }) => {
      const d = await adapters[id].detect();
      if (!d.configPath) throw new UserFacingError('NOT_FOUND', 'This client has no configuration file.');
      s.shell.showItemInFolder(d.configPath);
      return { ok: true as const };
    },

    'integrations:restore': async ({ id }) => {
      const restored = await adapters[id].restoreBackup().catch(toUserError);
      if (!restored) throw new UserFacingError('NO_BACKUP', 'There is no backup to restore.');
      return view(id);
    },
  };
}
