export const CAPABILITIES = ['text', 'image-generation', 'vision', 'code-review'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const PROVIDER_IDS = ['openai', 'anthropic'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const TOOL_NAMES = [
  'list_available_models',
  'get_model_capabilities',
  'generate_text',
  'generate_image',
  'review_code',
  'get_artifact',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** Tools that never call a paid provider API; granted to new clients by default. */
export const FREE_TOOLS: readonly ToolName[] = ['list_available_models', 'get_model_capabilities', 'get_artifact'];
export const PAID_TOOLS: readonly ToolName[] = ['generate_text', 'generate_image', 'review_code'];

/** Capabilities each provider adapter can serve in this release. */
export const PROVIDER_SUPPORTED_CAPABILITIES: Record<ProviderId, readonly Capability[]> = {
  openai: ['text', 'image-generation', 'code-review'],
  anthropic: ['text', 'code-review'],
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
  queueSize: number;
  timeoutsMs: { text: number; image: number; review: number };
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
  queueSize: 8,
  timeoutsMs: { text: 120_000, image: 300_000, review: 180_000 },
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
