// IPC handlers for management screens. They call the same core services and
// repositories as the CLI, so behaviour and validation are shared.
import path from 'node:path';
import { z } from 'zod';
import {
  ModelBridgeError,
  PAID_TOOLS,
  PROVIDER_IDS,
  TOOL_DEFINITIONS,
  TOOL_NAMES,
  type ClientRecord,
  type ModelRecord,
  type ProviderAccountRecord,
  type ProviderId,
  type ProviderRecord,
  type RequestRecord,
  type Settings,
  type ToolName,
} from '@modelbridge/core';
import { SETTINGS, SettingError, connectionGuide } from '@modelbridge/local-server';
import { PROVIDER_LINKS, isCliProvider } from '../../shared/domain.js';
import type { AccountView, ClientView, EditableSettings, ModelView, ProviderView, RequestView } from '../../shared/ipc.js';
import { UserFacingError, type Handlers } from '../ipc/router.js';
import type { Services } from '../services.js';
import { localDay, summarize } from '../usage/aggregate.js';

export const ARTIFACT_SCHEME = 'mb-artifact';
export const artifactUrl = (id: string) => `${ARTIFACT_SCHEME}://artifact/${encodeURIComponent(id)}`;

export const accountView = (a: ProviderAccountRecord): AccountView => ({
  id: a.id,
  label: a.label,
  isDefault: a.isDefault,
  active: a.active,
  maskedKey: a.maskedKey,
  authStatus: a.authStatus,
  identity: a.identity,
});

export function providerView(p: ProviderRecord, accounts: ProviderAccountRecord[]): ProviderView {
  return {
    id: p.id,
    enabled: p.enabled,
    hasKey: Boolean(p.credentialRef && p.maskedKey),
    maskedKey: p.maskedKey,
    lastTestAt: p.lastTestAt,
    lastTestResult: p.lastTestResult,
    accounts: accounts.map(accountView),
    ...PROVIDER_LINKS[p.id],
  };
}

export const modelView = (m: ModelRecord): ModelView => ({
  providerId: m.providerId,
  modelId: m.modelId,
  displayName: m.displayName,
  capabilities: m.capabilities,
  enabled: m.enabled,
  source: m.source,
  validation: m.validation,
  checkedAt: m.checkedAt,
  needsConfig: m.capabilities.length === 0,
});

export function clientView(s: Services, c: ClientRecord): ClientView {
  const integration = s.desktop.integrations.forClient(c.id);
  return {
    id: c.id,
    name: c.name,
    tokenPrefix: c.tokenPrefix,
    permissions: c.permissions,
    createdAt: c.createdAt,
    lastSeenAt: c.lastSeenAt,
    tokenRotatedAt: c.tokenRotatedAt,
    revokedAt: c.revokedAt,
    integration: integration?.integration ?? null,
    integrationAppliedAt: integration?.appliedAt ?? null,
    status: c.revokedAt ? 'revoked' : c.lastSeenAt ? 'connected' : 'configured',
  };
}

function requestView(r: RequestRecord, names: Map<string, string>, showContent: boolean): RequestView {
  const u = r.usage;
  return {
    id: r.id,
    clientId: r.clientId,
    clientName: names.get(r.clientId) ?? null,
    tool: r.tool,
    providerId: r.providerId,
    modelId: r.modelId,
    state: r.state,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    durationMs: r.durationMs,
    inputTokens: u?.inputTokens ?? null,
    outputTokens: u?.outputTokens ?? null,
    cachedInputTokens: u?.cachedInputTokens ?? null,
    imageCount: u?.imageCount ?? null,
    errorCode: r.errorCode,
    content: showContent ? r.content : null,
  };
}

export function editableSettings(s: Settings): EditableSettings {
  return {
    port: s.port,
    outputDir: s.outputDir,
    timeoutsMs: s.timeoutsMs,
    maxConcurrency: s.maxConcurrency,
    perProviderConcurrency: s.perProviderConcurrency,
    queueSize: s.queueSize,
    rateLimitPerMinute: s.rateLimitPerMinute,
    historyRetentionDays: s.historyRetentionDays,
    storeContent: s.storeContent,
    disabledTools: s.disabledTools,
  };
}

/** Throws unless every newly granted paid tool was confirmed by the user. */
export function requirePaidConfirmation(
  tools: readonly ToolName[],
  previously: readonly ToolName[],
  confirmed: boolean,
): void {
  const added = tools.filter((t) => PAID_TOOLS.includes(t) && !previously.includes(t));
  if (added.length && !confirmed) {
    throw new UserFacingError(
      'PAID_CONFIRMATION_REQUIRED',
      `Granting ${added.join(', ')} lets this client spend your provider API credit. Confirm to continue.`,
    );
  }
}

const SETTING_KEYS = new Set(Object.keys(SETTINGS));

/** Applies CLI-style settings (`port`, `timeout-text`, …) with the CLI's validators; all-or-nothing. */
export function applySettingsPatch(
  s: Services,
  patch: Record<string, unknown>,
): { settings: EditableSettings; restartRequired: boolean } {
  const fieldErrors: Record<string, string> = {};
  const before = s.ctx.repos.settings.get();
  let merged: Partial<Settings> = {};
  const keys: string[] = [];
  for (const [key, raw] of Object.entries(patch)) {
    if (key === 'disabled-tools') {
      const list = z.array(z.enum(TOOL_NAMES)).safeParse(raw);
      if (!list.success) fieldErrors[key] = 'Unknown tool.';
      else merged = { ...merged, disabledTools: [...new Set(list.data)] };
      continue;
    }
    const spec = SETTING_KEYS.has(key) ? SETTINGS[key] : undefined;
    if (!spec) {
      fieldErrors[key] = 'Unknown setting.';
      continue;
    }
    try {
      // Some CLI parsers return a function of the current settings that validates lazily: evaluate it here.
      const parsed = spec.parse(typeof raw === 'string' ? raw.trim() : String(raw));
      const value = typeof parsed === 'function' ? parsed({ ...before, ...merged } as Settings) : parsed;
      merged = { ...merged, ...value };
      keys.push(key);
    } catch (err) {
      fieldErrors[key] = err instanceof SettingError ? err.message : 'Invalid value.';
    }
  }
  if (Object.keys(fieldErrors).length)
    throw new UserFacingError('VALIDATION', 'Some settings are invalid; nothing was saved.', fieldErrors);
  const after = s.ctx.repos.settings.update(merged);
  const restartRequired = keys.some((k) => SETTINGS[k]?.restart) && after.port !== before.port;
  return { settings: editableSettings(after), restartRequired };
}

export function createDataHandlers(s: Services): Handlers {
  const { ctx } = s;
  const clientNames = () => new Map(ctx.clients.list().map((c) => [c.id, c.name]));

  const viewProvider = (id: ProviderId) => {
    const accounts = ctx.accounts.list(id);
    return providerView(ctx.repos.providers.get(id), accounts);
  };

  const listTools = () => {
    const disabled = new Set(ctx.repos.settings.get().disabledTools);
    return TOOL_NAMES.map((name) => ({
      name,
      enabled: !disabled.has(name),
      paid: PAID_TOOLS.includes(name),
      description: TOOL_DEFINITIONS[name].description,
      inputSchema: z.toJSONSchema(TOOL_DEFINITIONS[name].input, { io: 'input', unrepresentable: 'any' }),
    }));
  };

  const testProvider = async (id: ProviderId) => {
    const adapter = ctx.adapters[id];
    if (!adapter) throw new UserFacingError('MODEL_UNAVAILABLE', `Provider ${id} is not available.`);
    // The result belongs to the account tested, even if the user switches meanwhile.
    const account = ctx.repos.accounts.active(id);
    const result = await adapter.testConnection(AbortSignal.timeout(30_000));
    if (account)
      ctx.repos.accounts.update(account.id, {
        lastTestAt: new Date().toISOString(),
        lastTestResult: result.ok ? 'ok' : (result.errorCode ?? 'failed'),
      });
    return result;
  };

  return {
    // CLI account providers have their own cards (cli:* channels); this list is the API-key section.
    'providers:list': () => ctx.repos.providers.list().filter((p) => !isCliProvider(p.id)).map((p) => viewProvider(p.id)),
    'providers:setKey': async ({ providerId, key }) => {
      if (isCliProvider(providerId)) throw new ModelBridgeError('INVALID_INPUT', `${providerId} uses a CLI login and has no API key.`);
      await ctx.accounts.setKey(providerId, key);
      return viewProvider(providerId);
    },
    'providers:removeKey': async ({ providerId }) => {
      if (isCliProvider(providerId)) throw new ModelBridgeError('INVALID_INPUT', `${providerId} uses a CLI login and has no API key.`);
      await ctx.accounts.removeActiveKey(providerId);
      return viewProvider(providerId);
    },
    'providers:test': ({ providerId }) => testProvider(providerId),
    'providers:setEnabled': ({ providerId, enabled }) => {
      ctx.repos.providers.update(providerId, { enabled });
      return viewProvider(providerId);
    },

    'models:list': () => ({
      models: ctx.registry.list().map(modelView),
      defaults: ctx.registry.listDefaults(),
    }),
    'models:refresh': async ({ providerId }) => {
      const r = await ctx.registry.refresh(providerId, AbortSignal.timeout(30_000));
      return { added: r.added.length, total: r.total };
    },
    'models:add': async ({ providerId, modelId, capabilities }) => {
      const hasKey = Boolean(ctx.repos.providers.get(providerId).maskedKey);
      return modelView(
        await ctx.registry.addCustom({
          providerId,
          modelId,
          capabilities,
          enable: true,
          validate: hasKey,
          signal: AbortSignal.timeout(30_000),
        }),
      );
    },
    'models:setEnabled': ({ providerId, modelId, enabled }) =>
      modelView(ctx.registry.setEnabled(providerId, modelId, enabled)),
    'models:setCapabilities': ({ providerId, modelId, capabilities }) =>
      modelView(ctx.registry.setCapabilities(providerId, modelId, capabilities)),
    'models:setDefault': ({ capability, scope, providerId, modelId }) => {
      ctx.registry.setDefault(capability, providerId, modelId, scope);
      return { ok: true as const };
    },
    'models:clearDefault': ({ capability, scope }) => {
      ctx.registry.clearDefault(capability, scope);
      return { ok: true as const };
    },

    'clients:list': () => ctx.clients.list().map((c) => clientView(s, c)),
    'clients:createManual': ({ name, tools, confirmPaid }) => {
      requirePaidConfirmation(tools, [], confirmPaid);
      if (ctx.repos.clients.getByName(name))
        throw new UserFacingError('CLIENT_EXISTS', `A client named "${name}" already exists.`, {
          name: 'Name already in use.',
        });
      const issued = ctx.clients.create(name, tools);
      const port = s.supervisor.status.port ?? ctx.repos.settings.get().port;
      return {
        client: clientView(s, issued.client),
        token: issued.token,
        guide: connectionGuide(issued.token, `http://127.0.0.1:${port}/mcp`),
      };
    },
    'clients:setPermissions': ({ id, tools, confirmPaid }) => {
      const current = ctx.clients.require(id);
      requirePaidConfirmation(tools, current.permissions, confirmPaid);
      return clientView(s, ctx.clients.setPermissions(id, tools));
    },
    'clients:rotate': ({ id }) => {
      const issued = ctx.clients.rotate(id);
      // Integration clients get their token re-applied from the Connections screen instead.
      const managed = s.desktop.integrations.forClient(issued.client.id) !== null;
      return { client: clientView(s, issued.client), token: managed ? null : issued.token };
    },
    'clients:revoke': ({ id }) => clientView(s, ctx.clients.revoke(id)),
    'clients:remove': ({ id }) => {
      ctx.clients.remove(id);
      return { ok: true as const };
    },

    'tools:list': () => listTools(),
    'tools:setEnabled': ({ name, enabled }) => {
      const disabled = new Set(ctx.repos.settings.get().disabledTools);
      if (enabled) disabled.delete(name);
      else disabled.add(name);
      ctx.repos.settings.update({ disabledTools: TOOL_NAMES.filter((t) => disabled.has(t)) });
      return listTools();
    },

    'artifacts:list': (req) => {
      const names = clientNames();
      return ctx.repos.artifacts.list(req?.limit ?? 200).map((a) => ({
        id: a.id,
        requestId: a.requestId,
        ownerClientId: a.ownerClientId,
        ownerName: names.get(a.ownerClientId) ?? null,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        createdAt: a.createdAt,
        fileName: path.posix.basename(a.relativePath),
        previewUrl: artifactUrl(a.id),
      }));
    },
    'artifacts:delete': async ({ id }) => {
      const a = ctx.repos.artifacts.get(id);
      if (!a) throw new UserFacingError('NOT_FOUND', 'This artifact no longer exists.');
      const dir = ctx.repos.settings.get().outputDir;
      if (dir) await ctx.files.remove(dir, a.relativePath);
      ctx.repos.artifacts.remove(id);
      return { ok: true as const };
    },
    'artifacts:reveal': async ({ id }) => {
      const a = ctx.repos.artifacts.get(id);
      const dir = ctx.repos.settings.get().outputDir;
      if (!a || !dir) throw new UserFacingError('NOT_FOUND', 'This artifact no longer exists.');
      const real = await ctx.files.realPath(dir, a.relativePath).catch(() => null);
      if (!real)
        throw new UserFacingError('NOT_FOUND', 'The artifact file is missing or outside the output folder.');
      s.shell.showItemInFolder(real);
      return { ok: true as const };
    },

    'history:list': (req) => {
      const settings = ctx.repos.settings.get();
      const rows = s.desktop.requests.list({
        ...(req?.state ? { states: [req.state] } : {}),
        ...(req?.clientId ? { clientId: req.clientId } : {}),
        ...(req?.providerId ? { providerId: req.providerId } : {}),
        ...(req?.from ? { from: req.from } : {}),
        ...(req?.to ? { to: req.to } : {}),
        limit: req?.limit ?? 200,
      });
      const names = clientNames();
      return {
        requests: rows.map((r) => requestView(r, names, settings.storeContent)),
        contentStored: settings.storeContent,
      };
    },

    'settings:get': () => editableSettings(ctx.repos.settings.get()),
    'settings:update': ({ patch }) => applySettingsPatch(s, patch),

    'overview:get': () => {
      const today = localDay();
      const totals = summarize(
        s.desktop.usage.rows({ fromDay: today, toDay: today }),
        [],
        { from: today, to: today, groupBy: 'none' },
        { clientName: (id) => id },
      ).totals;
      const names = clientNames();
      const recentErrors = s.desktop.requests
        .list({ states: ['failed', 'timed_out'], limit: 5 })
        .map((r) => ({
          id: r.id,
          tool: r.tool,
          errorCode: r.errorCode ?? 'UNKNOWN',
          at: r.finishedAt ?? r.startedAt,
          clientName: names.get(r.clientId) ?? null,
        }));
      const recentClients = ctx.clients
        .list()
        .filter((c): c is ClientRecord & { lastSeenAt: string } => Boolean(c.lastSeenAt) && !c.revokedAt)
        .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
        .slice(0, 5)
        .map((c) => ({ id: c.id, name: c.name, lastSeenAt: c.lastSeenAt }));
      const { cost: _cost, ...todayTotals } = totals;
      return {
        today: todayTotals,
        recentErrors,
        recentClients,
        providersConfigured: ctx.repos.providers.list().filter((p) => p.maskedKey).length,
      };
    },

    'usage:summary': (q) => {
      const rows = s.desktop.usage.rows({
        fromDay: q.from,
        toDay: q.to,
        ...(q.providerId ? { providerId: q.providerId } : {}),
        ...(q.modelId ? { modelId: q.modelId } : {}),
        ...(q.clientId ? { clientId: q.clientId } : {}),
      });
      const names = clientNames();
      const summary = summarize(rows, s.desktop.prices.list(), q, {
        clientName: (id) => names.get(id) ?? id,
      });
      const all = s.desktop.usage.rows({ fromDay: '0000-01-01', toDay: '9999-12-31' });
      const models = [
        ...new Map(
          all.map((r) => [`${r.providerId}/${r.modelId}`, { providerId: r.providerId, modelId: r.modelId }]),
        ).values(),
      ];
      const clientIds = [...new Set(all.map((r) => r.clientId))];
      return {
        ...summary,
        options: {
          providers: PROVIDER_IDS.filter((p) => all.some((r) => r.providerId === p)),
          models,
          clients: clientIds.map((id) => ({ id, name: names.get(id) ?? id })),
        },
      };
    },
    'usage:prices:list': () =>
      s.desktop.prices
        .list()
        .filter((p): p is typeof p & { providerId: ProviderId } =>
          (PROVIDER_IDS as readonly string[]).includes(p.providerId),
        ),
    'usage:prices:set': (p) => {
      if (isCliProvider(p.providerId))
        throw new UserFacingError('INVALID_INPUT', 'Subscription usage (CLI accounts) has no price.');
      const toMicros = (usd: number) => Math.round(usd * 1_000_000);
      const record = {
        providerId: p.providerId,
        modelId: p.modelId,
        inputPerMtokMicros: toMicros(p.inputPerMtok),
        outputPerMtokMicros: toMicros(p.outputPerMtok),
        cachedInputPerMtokMicros: p.cachedInputPerMtok === null ? null : toMicros(p.cachedInputPerMtok),
        perImageMicros: p.perImage === null ? null : toMicros(p.perImage),
        currency: 'USD' as const,
        updatedAt: new Date().toISOString(),
      };
      s.desktop.prices.upsert(record);
      return record;
    },
    'usage:prices:remove': ({ providerId, modelId }) => {
      s.desktop.prices.remove(providerId, modelId);
      return { ok: true as const };
    },
  };
}
