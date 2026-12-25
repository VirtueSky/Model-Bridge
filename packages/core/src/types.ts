export const CAPABILITIES = ['text', 'image-generation', 'vision', 'code-review'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const PROVIDER_IDS = ['openai', 'anthropic', 'claude-cli', 'codex-cli'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** How a provider authenticates (design D1): an API key, or the logged-in session of an official CLI. */
export type ProviderKind = 'api-key' | 'cli-session';
export const PROVIDER_KIND: Record<ProviderId, ProviderKind> = {
  openai: 'api-key',
  anthropic: 'api-key',
  'claude-cli': 'cli-session',
  'codex-cli': 'cli-session',
};
export const CLI_PROVIDER_IDS = PROVIDER_IDS.filter((p) => PROVIDER_KIND[p] === 'cli-session') as readonly CliProviderId[];
export type CliProviderId = 'claude-cli' | 'codex-cli';
export const isCliProvider = (id: ProviderId): id is CliProviderId => PROVIDER_KIND[id] === 'cli-session';

/** Usage source shown on the dashboard: subscription (CLI session) or API billing. */
export type UsageSource = 'subscription' | 'api';
export const usageSourceOf = (id: string): UsageSource =>
  (PROVIDER_KIND as Record<string, ProviderKind | undefined>)[id] === 'cli-session' ? 'subscription' : 'api';

export const TOOL_NAMES = [
  'list_available_models',
  'get_model_capabilities',
  'generate_text',
  'generate_image',
  'review_code',
  'get_artifact',
  'ask_claude',
  'ask_codex',
  'list_workspaces',
  'delegate_task',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** Tools that never call a paid provider API; granted to new clients by default. */
export const FREE_TOOLS: readonly ToolName[] = [
  'list_available_models',
  'get_model_capabilities',
  'get_artifact',
  'list_workspaces',
];
/** Tools that spend API credit or subscription quota. */
export const PAID_TOOLS: readonly ToolName[] = [
  'generate_text',
  'generate_image',
  'review_code',
  'ask_claude',
  'ask_codex',
  'delegate_task',
];

/** Capabilities each provider adapter can serve in this release. */
export const PROVIDER_SUPPORTED_CAPABILITIES: Record<ProviderId, readonly Capability[]> = {
  openai: ['text', 'image-generation', 'code-review'],
  anthropic: ['text', 'code-review'],
  'claude-cli': ['text', 'code-review'],
  'codex-cli': ['text', 'code-review'],
};

export interface ImageConstraints {
  /** `null` means unknown/unverified: not validated strictly. */
  sizes: string[] | null;
  qualities: string[] | null;
  outputFormats: string[] | null;
}

export interface ModelConstraints {
  image?: ImageConstraints;
}

export type ModelSource = 'discovered' | 'user';
export type ModelValidation = 'unknown' | 'valid' | 'invalid';

export interface ModelRecord {
  providerId: ProviderId;
  modelId: string;
  displayName: string | null;
  capabilities: Capability[];
  enabled: boolean;
  constraints: ModelConstraints | null;
  source: ModelSource;
  validation: ModelValidation;
  /** ISO timestamp of the last discovery/validation check. */
  checkedAt: string | null;
}

/** `scope` is a provider id, or `*` for the global default of a capability. */
export interface ModelDefault {
  capability: Capability;
  scope: ProviderId | '*';
  providerId: ProviderId;
  modelId: string;
}

export interface ProviderRecord {
  id: ProviderId;
  enabled: boolean;
  /** Reference into the OS credential store; never the key itself. */
  credentialRef: string | null;
  maskedKey: string | null;
  lastTestAt: string | null;
  lastTestResult: string | null;
  discoveredAt: string | null;
  /** CLI providers only: user-chosen executable path (overrides PATH lookup). */
  executablePath?: string | null;
  /** CLI providers only: version reported by the last check. */
  cliVersion?: string | null;
  /** CLI providers only: login state from the last check (design D5). */
  authStatus?: CliAuthStatus;
  authCheckedAt?: string | null;
}

/**
 * One saved login of a provider: an API key, or a separate CLI login session.
 * A provider uses exactly one (the active one); its state is mirrored into
 * `ProviderRecord`, so routing never needs to know about accounts.
 */
export interface ProviderAccountRecord {
  id: string;
  providerId: ProviderId;
  /** Chosen by the user; empty for accounts created without a name. */
  label: string;
  /** Uses the provider's original key slot, or the CLI's own default login. */
  isDefault: boolean;
  active: boolean;
  maskedKey: string | null;
  authStatus: CliAuthStatus;
  /** CLI accounts: who is logged in, when the CLI reports it. */
  identity: string | null;
  lastTestAt: string | null;
  lastTestResult: string | null;
  createdAt: string;
}

export type CliAuthStatus = 'logged_in' | 'logged_out' | 'unknown';

/** Access mode of a delegated agent run. */
export type AgentMode = 'ask' | 'delegate-read' | 'delegate-write';

export interface WorkspaceRecord {
  id: string;
  name: string;
  /** Absolute, real path of the workspace root. Never exposed over MCP. */
  rootPath: string;
  allowWrite: boolean;
  createdAt: string;
  updatedAt: string | null;
}

export interface ClientRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  /** SHA-256 hex digest of the token. */
  tokenVerifier: string;
  permissions: ToolName[];
  createdAt: string;
  lastSeenAt: string | null;
  tokenRotatedAt: string | null;
  revokedAt: string | null;
}

export type RequestState =
  | 'pending'
  | 'validating'
  | 'authorized'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

export const TERMINAL_STATES: readonly RequestState[] = ['completed', 'failed', 'cancelled', 'timed_out'];

export interface NormalizedUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  imageCount: number | null;
  source: 'provider' | 'unknown';
}

export const UNKNOWN_USAGE: NormalizedUsage = Object.freeze({
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  imageCount: null,
  source: 'unknown',
});

export interface RequestRecord {
  id: string;
  clientId: string;
  tool: ToolName;
  providerId: ProviderId | null;
  modelId: string | null;
  state: RequestState;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  usage: NormalizedUsage | null;
  errorCode: string | null;
  /** Only populated when content logging is opted in; always redacted. */
  content: { input: string; output: string | null } | null;
  /** delegate_task only: registered workspace id and agent mode (metadata, not content). */
  workspaceId?: string | null;
  agentMode?: AgentMode | null;
}

export interface ArtifactRecord {
  id: string;
  requestId: string;
  ownerClientId: string;
  /** Path relative to the configured output directory, using `/` separators. */
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface UsageDailyRow {
  day: string;
  providerId: string;
  modelId: string;
  clientId: string;
  requestCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  imageCount: number;
  unknownUsageCount: number;
}

export interface Settings {
  host: string;
  port: number;
  outputDir: string | null;
  maxConcurrency: number;
  perProviderConcurrency: number;
  /** Max concurrent processes per CLI provider (spec: CLI concurrency limit). */
  cliConcurrency: number;
  queueSize: number;
  timeoutsMs: { text: number; image: number; review: number; ask: number; delegate: number };
  rateLimitPerMinute: number;
  maxBodyBytes: number;
  inlineImageMaxBytes: number;
  maxImageBytes: number;
  maxPromptChars: number;
  maxCodeChars: number;
  historyRetentionDays: number;
  storeContent: boolean;
  disabledTools: ToolName[];
  discoveryTtlMs: number;
  shutdownDrainMs: number;
}

export const DEFAULT_SETTINGS: Settings = Object.freeze({
  host: '127.0.0.1',
  port: 17890,
  outputDir: null,
  maxConcurrency: 2,
  perProviderConcurrency: 2,
  cliConcurrency: 2,
  queueSize: 8,
  timeoutsMs: { text: 120_000, image: 300_000, review: 180_000, ask: 300_000, delegate: 900_000 },
  rateLimitPerMinute: 30,
  maxBodyBytes: 2 * 1024 * 1024,
  inlineImageMaxBytes: 4 * 1024 * 1024,
  maxImageBytes: 25 * 1024 * 1024,
  maxPromptChars: 100_000,
  maxCodeChars: 200_000,
  historyRetentionDays: 30,
  storeContent: false,
  disabledTools: [],
  discoveryTtlMs: 24 * 60 * 60 * 1000,
  shutdownDrainMs: 10_000,
}) as Settings;
