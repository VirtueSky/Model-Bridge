// Types of every request and answer between the page and the Rust side
// (crates/modelbridge/src/desktop/ipc.rs), which does the actual checking.
import { z } from 'zod';
import { CAPABILITIES, CLI_PROVIDER_IDS, PROVIDER_IDS, TOOL_NAMES } from './domain.js';
import type { InvokeChannel } from './channels.js';

const providerId = z.enum(PROVIDER_IDS);
const cliProviderId = z.enum(CLI_PROVIDER_IDS);
const capability = z.enum(CAPABILITIES);
const toolName = z.enum(TOOL_NAMES);
const isoOrNull = z.string().nullable();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const empty = z.undefined().or(z.object({}).strict());
const ok = z.object({ ok: z.literal(true) });
const modelId = z.string().trim().min(1).max(200);

export const INTEGRATION_IDS = ['claude-code', 'codex', 'claude-desktop'] as const;
export const integrationId = z.enum(INTEGRATION_IDS);
export type IntegrationId = z.infer<typeof integrationId>;

// ---------- shared views ----------

export const serverState = z.enum(['stopped', 'starting', 'running', 'stopping', 'error']);
export const serverStatusView = z.object({
  state: serverState,
  owner: z.enum(['app', 'external']).nullable(),
  port: z.number().int().nullable(),
  endpoint: z.string().nullable(),
  pid: z.number().int().nullable(),
  startedAt: isoOrNull,
  version: z.string().nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  logPath: z.string(),
  restarts: z.number().int(),
});
export type ServerStatusView = z.infer<typeof serverStatusView>;

export const prefsView = z.object({
  theme: z.enum(['system', 'light', 'dark']),
  language: z.enum(['vi', 'en']),
  launchAtLogin: z.boolean(),
  backgroundMode: z.boolean(),
  autoStartServer: z.boolean(),
  wizardCompleted: z.boolean(),
  firstCloseNoticeShown: z.boolean(),
  autoCheckUpdates: z.boolean(),
  skippedUpdateVersion: z.string().max(100).nullable(),
});
export type Prefs = z.infer<typeof prefsView>;

export const updateStateView = z.object({
  current: z.string(),
  /** Packaged build: automatic checks and installing are available. */
  supported: z.boolean(),
  status: z.enum(['idle', 'checking', 'upToDate', 'available', 'downloading', 'installed', 'error']),
  latest: z.string().nullable(),
  name: z.string().nullable(),
  notes: z.string(),
  publishedAt: isoOrNull,
  pageUrl: z.string(),
  /** bundle = the app replaces itself; page = opens the release page. */
  installKind: z.enum(['bundle', 'page']).nullable(),
  size: z.number().int().nullable(),
  /** The user chose "skip this version" for `latest` (automatic checks only). */
  skipped: z.boolean(),
  progress: z.object({ received: z.number(), total: z.number() }).nullable(),
  error: z.string().nullable(),
  /** Stable code for `error` (NO_RELEASE, RATE_LIMITED, HTTP, INVALID, DOWNLOAD, CHECKSUM, UNKNOWN). */
  errorCode: z.string().nullable(),
  checkedAt: isoOrNull,
});
export type UpdateStateView = z.infer<typeof updateStateView>;

/** One saved login of a provider; exactly one is used at a time. */
export const accountView = z.object({
  id: z.string(),
  /** Empty when the user did not name it. */
  label: z.string(),
  isDefault: z.boolean(),
  active: z.boolean(),
  maskedKey: z.string().nullable(),
  /** Server of an API key; null = the provider's own API. */
  baseUrl: z.string().nullable(),
  authStatus: z.enum(['logged_in', 'logged_out', 'unknown']),
  identity: z.string().nullable(),
  lastTestAt: isoOrNull,
  lastTestResult: z.string().nullable(),
});
export type AccountView = z.infer<typeof accountView>;
const accountId = z.string().regex(/^(default-[a-z-]{1,40}|acc_[0-9A-Z]{26})$/);
const accountLabel = z.string().trim().min(1).max(60);
const apiKey = z.string().trim().min(4).max(500).regex(/^\S+$/, 'API key must not contain spaces');
/** Cleaned up by the Rust side; null = the provider's own API. */
const baseUrl = z.string().trim().max(500).nullable();

export const providerView = z.object({
  id: providerId,
  enabled: z.boolean(),
  hasKey: z.boolean(),
  maskedKey: z.string().nullable(),
  lastTestAt: isoOrNull,
  lastTestResult: z.string().nullable(),
  accounts: z.array(accountView),
  keysUrl: z.string(),
  billingUrl: z.string(),
});
export type ProviderView = z.infer<typeof providerView>;

export const connectionResultView = z.object({
  ok: z.boolean(),
  errorCode: z.string().nullable(),
  message: z.string(),
});

export const modelView = z.object({
  providerId,
  modelId: z.string(),
  displayName: z.string().nullable(),
  capabilities: z.array(capability),
  enabled: z.boolean(),
  source: z.enum(['discovered', 'user']),
  validation: z.enum(['unknown', 'valid', 'invalid']),
  checkedAt: isoOrNull,
  needsConfig: z.boolean(),
});
export type ModelView = z.infer<typeof modelView>;
export const modelDefaultView = z.object({
  capability,
  scope: z.union([providerId, z.literal('*')]),
  providerId,
  modelId: z.string(),
});
export type ModelDefaultView = z.infer<typeof modelDefaultView>;

export const clientView = z.object({
  id: z.string(),
  name: z.string(),
  tokenPrefix: z.string(),
  permissions: z.array(toolName),
  createdAt: z.string(),
  lastSeenAt: isoOrNull,
  tokenRotatedAt: isoOrNull,
  revokedAt: isoOrNull,
  integration: integrationId.nullable(),
  integrationAppliedAt: isoOrNull,
  status: z.enum(['configured', 'connected', 'revoked']),
});
export type ClientView = z.infer<typeof clientView>;

export const toolView = z.object({
  name: toolName,
  enabled: z.boolean(),
  paid: z.boolean(),
  description: z.string(),
  inputSchema: z.unknown(),
});
export type ToolView = z.infer<typeof toolView>;

export const artifactView = z.object({
  id: z.string(),
  requestId: z.string(),
  ownerClientId: z.string(),
  ownerName: z.string().nullable(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  createdAt: z.string(),
  fileName: z.string(),
  previewUrl: z.string(),
});
export type ArtifactView = z.infer<typeof artifactView>;

export const requestStateEnum = z.enum([
  'pending',
  'validating',
  'authorized',
  'running',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
]);
export const requestView = z.object({
  id: z.string(),
  clientId: z.string(),
  clientName: z.string().nullable(),
  tool: toolName,
  providerId: providerId.nullable(),
  modelId: z.string().nullable(),
  state: requestStateEnum,
  startedAt: z.string(),
  finishedAt: isoOrNull,
  durationMs: z.number().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  cachedInputTokens: z.number().nullable(),
  imageCount: z.number().nullable(),
  errorCode: z.string().nullable(),
  content: z.object({ input: z.string(), output: z.string().nullable() }).nullable(),
});
export type RequestView = z.infer<typeof requestView>;

export const editableSettings = z.object({
  port: z.number(),
  outputDir: z.string().nullable(),
  timeoutsMs: z.object({ text: z.number(), image: z.number(), review: z.number() }),
  maxConcurrency: z.number(),
  perProviderConcurrency: z.number(),
  queueSize: z.number(),
  rateLimitPerMinute: z.number(),
  historyRetentionDays: z.number(),
  storeContent: z.boolean(),
  disabledTools: z.array(toolName),
});
export type EditableSettings = z.infer<typeof editableSettings>;

const usageTotals = z.object({
  requests: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedInputTokens: z.number(),
  images: z.number(),
  unknownUsage: z.number(),
});
export type UsageTotalsView = z.infer<typeof usageTotals>;
const costView = z
  .object({ micros: z.number(), excludedUnknown: z.number(), unpricedRequests: z.number() })
  .nullable();

export const usageQuery = z.object({
  from: day,
  to: day,
  groupBy: z.enum(['none', 'provider', 'model', 'client']),
  providerId: providerId.optional(),
  modelId: z.string().optional(),
  clientId: z.string().optional(),
});
export type UsageQuery = z.infer<typeof usageQuery>;

export const usageSummaryView = z.object({
  totals: usageTotals.extend({ cost: costView }),
  /** Subscription = CLI session providers (never priced); API = API-key providers. */
  bySource: z.object({ subscription: usageTotals, api: usageTotals }),
  daily: z.array(usageTotals.extend({ day })),
  groups: z.array(
    usageTotals.extend({
      key: z.string(),
      label: z.string(),
      source: z.enum(['subscription', 'api', 'mixed']),
      costMicros: z.number().nullable(),
    }),
  ),
  hasPrices: z.boolean(),
  options: z.object({
    providers: z.array(providerId),
    models: z.array(z.object({ providerId: z.string(), modelId: z.string() })),
    clients: z.array(z.object({ id: z.string(), name: z.string() })),
  }),
});
export type UsageSummaryView = z.infer<typeof usageSummaryView>;

/** Prices are entered in USD and stored as integer micro-USD. */
export const priceView = z.object({
  providerId,
  modelId: z.string(),
  inputPerMtokMicros: z.number().int().nonnegative(),
  outputPerMtokMicros: z.number().int().nonnegative(),
  cachedInputPerMtokMicros: z.number().int().nonnegative().nullable(),
  perImageMicros: z.number().int().nonnegative().nullable(),
  updatedAt: z.string(),
});
export type PriceView = z.infer<typeof priceView>;

export const integrationState = z.enum([
  'not-installed',
  'not-configured',
  'configured',
  'connected',
  'stale',
  'unknown',
]);
export const staleReason = z.enum(['port', 'command', 'token']);
export const integrationView = z.object({
  id: integrationId,
  experimental: z.boolean(),
  installed: z.boolean(),
  automatic: z.boolean(),
  version: z.string().nullable(),
  state: integrationState,
  staleReason: staleReason.nullable(),
  configuredUrl: z.string().nullable(),
  transport: z.enum(['http', 'stdio']).nullable(),
  clientId: z.string().nullable(),
  lastSeenAt: isoOrNull,
  appliedAt: isoOrNull,
  installUrl: z.string(),
  backups: z.number().int(),
  detail: z.string().nullable(),
});
export type IntegrationView = z.infer<typeof integrationView>;

export const integrationPreview = z.object({
  planId: z.string(),
  kind: z.enum(['command', 'file', 'manual']),
  target: z.string(),
  commands: z.array(z.string()),
  entry: z.string(),
  notes: z.array(z.string()),
});
export type IntegrationPreview = z.infer<typeof integrationPreview>;

export const manualGuideView = z.object({
  steps: z.array(z.string()),
  snippet: z.string(),
  revealed: z.boolean(),
});

/** CLI account provider (claude-cli, codex-cli): detection, version and login state. */
export const cliProviderView = z.object({
  id: cliProviderId,
  enabled: z.boolean(),
  installed: z.boolean(),
  /** Path chosen by the user (null = search PATH). */
  configuredPath: z.string().nullable(),
  /** Executable that would be used now. */
  resolvedPath: z.string().nullable(),
  version: z.string().nullable(),
  /** null when the version is unknown. */
  versionSupported: z.boolean().nullable(),
  verifiedRange: z.tuple([z.string(), z.string()]),
  authStatus: z.enum(['logged_in', 'logged_out', 'unknown']),
  checkedAt: isoOrNull,
  accounts: z.array(accountView),
  installUrl: z.string(),
  usageUrl: z.string(),
  loginCommand: z.string(),
});
export type CliProviderView = z.infer<typeof cliProviderView>;

export const workspaceView = z.object({
  id: z.string(),
  name: z.string(),
  rootPath: z.string(),
  allowWrite: z.boolean(),
  exists: z.boolean(),
  createdAt: z.string(),
  /** delegate_task runs in the last 30 days, by mode. */
  recent: z.object({ read: z.number().int(), write: z.number().int() }),
});
export type WorkspaceView = z.infer<typeof workspaceView>;

const workspaceId = z.string().regex(/^ws_[0-9A-Za-z]{10,40}$/);
const workspaceName = z.string().trim().min(1).max(100);

// ---------- contract ----------

export const ipcContract = {
  'app:info': {
    request: empty,
    response: z.object({
      version: z.string(),
      platform: z.string(),
      arch: z.string(),
      dataDir: z.string(),
      packaged: z.boolean(),
      cliPath: z.string().nullable(),
    }),
  },
  'app:openLogs': { request: empty, response: ok },
  'shell:openExternal': { request: z.object({ url: z.url({ protocol: /^https$/ }) }), response: ok },
  'dialog:pickDirectory': {
    request: z.object({ defaultPath: z.string().optional() }).optional(),
    response: z.object({ path: z.string().nullable() }),
  },
  'prefs:get': { request: empty, response: prefsView },
  'prefs:set': { request: prefsView.partial().strict(), response: prefsView },
  'server:status': { request: empty, response: serverStatusView },
  'server:start': { request: empty, response: serverStatusView },
  'server:stop': { request: empty, response: serverStatusView },
  'server:restart': { request: empty, response: serverStatusView },
  'update:get': { request: empty, response: updateStateView },
  'update:check': { request: empty, response: updateStateView },
  /** Downloads, checks and puts the new version in place; or opens the release page. */
  'update:install': { request: empty, response: z.object({ action: z.enum(['installed', 'page']) }) },
  /** Quits and starts the version just installed. */
  'update:restart': { request: empty, response: ok },
  'update:skip': { request: empty, response: updateStateView },
  'overview:get': {
    request: empty,
    response: z.object({
      today: usageTotals,
      recentErrors: z.array(
        z.object({
          id: z.string(),
          tool: z.string(),
          errorCode: z.string(),
          at: z.string(),
          clientName: z.string().nullable(),
        }),
      ),
      recentClients: z.array(z.object({ id: z.string(), name: z.string(), lastSeenAt: z.string() })),
      providersConfigured: z.number().int(),
    }),
  },
  'providers:list': { request: empty, response: z.array(providerView) },
  'providers:setKey': {
    request: z
      .object({
        providerId,
        key: apiKey,
        baseUrl: baseUrl.optional(),
      })
      .strict(),
    response: providerView,
  },
  'providers:removeKey': { request: z.object({ providerId }).strict(), response: providerView },
  'providers:test': {
    /** Without `accountId`: the account in use. */
    request: z.object({ providerId, accountId: accountId.optional() }).strict(),
    /** `missingDefaults`: default models that this key does not list. */
    response: connectionResultView.extend({ missingDefaults: z.array(z.string()) }),
  },
  'providers:setEnabled': {
    request: z.object({ providerId, enabled: z.boolean() }).strict(),
    response: providerView,
  },
  'models:list': {
    request: empty,
    response: z.object({ models: z.array(modelView), defaults: z.array(modelDefaultView) }),
  },
  'models:refresh': {
    request: z.object({ providerId }).strict(),
    response: z.object({ added: z.number().int(), total: z.number().int() }),
  },
  'models:add': {
    request: z.object({ providerId, modelId, capabilities: z.array(capability).min(1) }).strict(),
    response: modelView,
  },
  'models:setEnabled': {
    request: z.object({ providerId, modelId, enabled: z.boolean() }).strict(),
    response: modelView,
  },
  'models:setCapabilities': {
    request: z.object({ providerId, modelId, capabilities: z.array(capability) }).strict(),
    response: modelView,
  },
  'models:setDefault': {
    request: z
      .object({ capability, scope: z.union([providerId, z.literal('*')]), providerId, modelId })
      .strict(),
    response: ok,
  },
  'models:clearDefault': {
    request: z.object({ capability, scope: z.union([providerId, z.literal('*')]) }).strict(),
    response: ok,
  },
  'clients:list': { request: empty, response: z.array(clientView) },
  'clients:createManual': {
    request: z
      .object({
        // Same rule as core ClientService names.
        name: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'Use 1-64 letters, digits, dot, dash or underscore.'),
        tools: z.array(toolName),
        confirmPaid: z.boolean(),
      })
      .strict(),
    // The only response that carries a token (shown once).
    response: z.object({ client: clientView, token: z.string(), guide: z.array(z.string()) }),
  },
  'clients:setPermissions': {
    request: z.object({ id: z.string(), tools: z.array(toolName), confirmPaid: z.boolean() }).strict(),
    response: clientView,
  },
  'clients:rotate': {
    request: z.object({ id: z.string() }).strict(),
    // Manual clients get the new token once; integration clients are re-applied instead.
    response: z.object({ client: clientView, token: z.string().nullable() }),
  },
  'clients:revoke': { request: z.object({ id: z.string() }).strict(), response: clientView },
  'clients:remove': { request: z.object({ id: z.string() }).strict(), response: ok },
  'tools:list': { request: empty, response: z.array(toolView) },
  'tools:setEnabled': {
    request: z.object({ name: toolName, enabled: z.boolean() }).strict(),
    response: z.array(toolView),
  },
  'artifacts:list': {
    request: z.object({ limit: z.number().int().min(1).max(500).optional() }).optional(),
    response: z.array(artifactView),
  },
  'artifacts:delete': { request: z.object({ id: z.string() }).strict(), response: ok },
  'artifacts:reveal': { request: z.object({ id: z.string() }).strict(), response: ok },
  'history:list': {
    request: z
      .object({
        state: requestStateEnum.optional(),
        clientId: z.string().optional(),
        providerId: providerId.optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        limit: z.number().int().min(1).max(1000).optional(),
      })
      .strict()
      .optional(),
    response: z.object({ requests: z.array(requestView), contentStored: z.boolean() }),
  },
  'settings:get': { request: empty, response: editableSettings },
  'settings:update': {
    request: z.object({ patch: z.record(z.string(), z.unknown()) }).strict(),
    response: z.object({ settings: editableSettings, restartRequired: z.boolean() }),
  },
  'usage:summary': { request: usageQuery, response: usageSummaryView },
  'usage:prices:list': { request: empty, response: z.array(priceView) },
  'usage:prices:set': {
    request: z
      .object({
        providerId,
        modelId,
        inputPerMtok: z.number().nonnegative().max(10_000),
        outputPerMtok: z.number().nonnegative().max(10_000),
        cachedInputPerMtok: z.number().nonnegative().max(10_000).nullable(),
        perImage: z.number().nonnegative().max(1_000).nullable(),
      })
      .strict(),
    response: priceView,
  },
  'usage:prices:remove': { request: z.object({ providerId, modelId }).strict(), response: ok },
  'usage:exportCsv': {
    request: usageQuery,
    response: z.object({ saved: z.boolean(), rows: z.number().int() }),
  },
  'integrations:list': { request: empty, response: z.array(integrationView) },
  'integrations:plan': {
    request: z
      .object({
        id: integrationId,
        tools: z.array(toolName),
        confirmPaid: z.boolean(),
        update: z.boolean().optional(),
      })
      .strict(),
    response: integrationPreview,
  },
  'integrations:apply': { request: z.object({ planId: z.string() }).strict(), response: integrationView },
  'integrations:cancel': { request: z.object({ planId: z.string() }).strict(), response: ok },
  'integrations:manual': {
    request: z.object({ planId: z.string(), reveal: z.boolean() }).strict(),
    response: manualGuideView,
  },
  'integrations:disconnect': { request: z.object({ id: integrationId }).strict(), response: integrationView },
  'integrations:restore': { request: z.object({ id: integrationId }).strict(), response: integrationView },
  'integrations:openConfig': { request: z.object({ id: integrationId }).strict(), response: ok },
  'cli:list': { request: empty, response: z.array(cliProviderView) },
  /** Re-checks detection, version and login (never calls a model). */
  'cli:check': {
    request: z.object({ providerId: cliProviderId.optional() }).strict().optional(),
    response: z.array(cliProviderView),
  },
  'cli:setPath': {
    request: z.object({ providerId: cliProviderId, path: z.string().trim().min(1).max(1000).nullable() }).strict(),
    response: cliProviderView,
  },
  /** Opens an OS terminal running the profile's fixed login command (design D10). */
  'cli:openLogin': {
    request: z.object({ providerId: cliProviderId, accountId: accountId.optional() }).strict(),
    response: ok,
  },
  /** API-key providers need `key`; CLI accounts log in afterwards with cli:openLogin. */
  'accounts:add': {
    request: z
      .object({ providerId, label: accountLabel.or(z.literal('')), key: apiKey.optional(), baseUrl: baseUrl.optional() })
      .strict(),
    response: accountView,
  },
  /** API keys only. Without `key` the stored one stays, which is refused when the server changes. */
  'accounts:update': {
    request: z
      .object({ providerId, accountId, label: accountLabel.or(z.literal('')), key: apiKey.optional(), baseUrl })
      .strict(),
    response: accountView,
  },
  'accounts:activate': { request: z.object({ providerId, accountId }).strict(), response: ok },
  'accounts:rename': { request: z.object({ providerId, accountId, label: accountLabel }).strict(), response: ok },
  'accounts:remove': { request: z.object({ providerId, accountId }).strict(), response: ok },
  'workspaces:list': { request: empty, response: z.array(workspaceView) },
  'workspaces:add': {
    request: z.object({ rootPath: z.string().trim().min(1).max(1000), name: workspaceName.optional() }).strict(),
    response: workspaceView,
  },
  'workspaces:rename': { request: z.object({ id: workspaceId, name: workspaceName }).strict(), response: workspaceView },
  'workspaces:remove': { request: z.object({ id: workspaceId }).strict(), response: ok },
  'workspaces:setAllowWrite': {
    // Enabling writes needs explicit confirmation from the dialog (spec: Workspaces screen).
    request: z.object({ id: workspaceId, allowWrite: z.boolean(), confirm: z.boolean() }).strict(),
    response: workspaceView,
  },
} as const satisfies Record<InvokeChannel, { request: z.ZodType; response: z.ZodType }>;

export type IpcContract = typeof ipcContract;
export type IpcRequest<C extends InvokeChannel> = z.input<IpcContract[C]['request']>;
export type IpcResponse<C extends InvokeChannel> = z.output<IpcContract[C]['response']>;

/** Wire format of every invoke result. */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcErrorShape };
export interface IpcErrorShape {
  code: string;
  message: string;
  fieldErrors?: Record<string, string>;
}

export type EventPayloads = {
  'server:status': ServerStatusView;
  'nav:goto': { route: string };
  'update:state': UpdateStateView;
};
