import type {
  AgentMode,
  ArtifactRecord,
  Capability,
  ClientRecord,
  ModelDefault,
  ModelRecord,
  NormalizedUsage,
  ProviderAccountRecord,
  ProviderId,
  ProviderRecord,
  RequestRecord,
  RequestState,
  Settings,
  UsageDailyRow,
  WorkspaceRecord,
} from './types.js';

// ---------- Storage ports (implemented by @modelbridge/storage-local) ----------

export interface SettingsRepo {
  get(): Settings;
  update(patch: Partial<Settings>): Settings;
}

export interface ProviderRepo {
  get(id: ProviderId): ProviderRecord;
  list(): ProviderRecord[];
  update(id: ProviderId, patch: Partial<Omit<ProviderRecord, 'id'>>): ProviderRecord;
}

export interface ProviderAccountRepo {
  list(providerId: ProviderId): ProviderAccountRecord[];
  get(id: string): ProviderAccountRecord | null;
  active(providerId: ProviderId): ProviderAccountRecord | null;
  insert(input: { id: string; providerId: ProviderId; label: string; isDefault: boolean; maskedKey: string | null }): ProviderAccountRecord;
  /** Updates the account and, when it is the active one, the provider row. No-op if it was removed. */
  update(
    id: string,
    patch: Partial<Pick<ProviderAccountRecord, 'label' | 'maskedKey' | 'authStatus' | 'identity' | 'lastTestAt' | 'lastTestResult'>>,
  ): void;
  activate(id: string): void;
  /** Removing the active account leaves the provider without one; never picks another. */
  remove(id: string): void;
}

export interface ModelRepo {
  list(): ModelRecord[];
  get(providerId: ProviderId, modelId: string): ModelRecord | null;
  upsert(model: ModelRecord): void;
  remove(providerId: ProviderId, modelId: string): void;
  listDefaults(): ModelDefault[];
  setDefault(def: ModelDefault): void;
  clearDefault(capability: Capability, scope: ProviderId | '*'): void;
}

export interface ClientRepo {
  insert(client: ClientRecord): void;
  get(id: string): ClientRecord | null;
  getByName(name: string): ClientRecord | null;
  findByVerifier(verifier: string): ClientRecord | null;
  list(): ClientRecord[];
  update(id: string, patch: Partial<Omit<ClientRecord, 'id'>>): ClientRecord;
  remove(id: string): void;
}

export interface RequestFinish {
  state: RequestState;
  finishedAt: string;
  durationMs: number;
  usage: NormalizedUsage | null;
  errorCode: string | null;
  providerId: ProviderId | null;
  modelId: string | null;
  content: RequestRecord['content'];
  /** Local calendar day (YYYY-MM-DD) the usage is attributed to. */
  usageDay: string;
  workspaceId?: string | null;
  agentMode?: AgentMode | null;
}

export interface RequestQuery {
  limit?: number;
  clientId?: string;
  state?: RequestState;
}

export interface RequestRepo {
  insert(record: RequestRecord): void;
  updateState(id: string, state: RequestState): void;
  /** Writes the terminal state and upserts `usage_daily` in one transaction. */
  finish(id: string, finish: RequestFinish): void;
  get(id: string): RequestRecord | null;
  list(query?: RequestQuery): RequestRecord[];
  /** Deletes request rows older than `before` (ISO); never touches usage aggregates. */
  pruneOlderThan(before: string): number;
  usageDaily(fromDay: string, toDay: string): UsageDailyRow[];
}

export interface ArtifactRepo {
  insert(record: ArtifactRecord): void;
  get(id: string): ArtifactRecord | null;
  list(limit?: number): ArtifactRecord[];
  remove(id: string): void;
}

/**
 * Registered workspaces for delegate_task. Implementations validate the root
 * path (exists, realpath, not a drive root, home or the ModelBridge data dir).
 * Never writable over MCP.
 */
export interface WorkspaceRepo {
  list(): WorkspaceRecord[];
  get(id: string): WorkspaceRecord | null;
  add(input: { name: string; rootPath: string }): WorkspaceRecord;
  rename(id: string, name: string): WorkspaceRecord;
  setAllowWrite(id: string, allowWrite: boolean): WorkspaceRecord;
  remove(id: string): void;
  /** True when the root folder still exists and is a directory. */
  rootExists(id: string): boolean;
}

export interface CredentialStore {
  /** Without `accountId`: the provider's original (default) key slot. */
  get(providerId: ProviderId, accountId?: string): Promise<string | null>;
  /** Throws if the OS secure store is unavailable; never falls back to disk. */
  set(providerId: ProviderId, secret: string, accountId?: string): Promise<void>;
  delete(providerId: ProviderId, accountId?: string): Promise<void>;
}

export interface StoredArtifactFile {
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
}

export interface ArtifactFileStore {
  /** Throws ARTIFACT_IO_ERROR unless `outputDir` exists, is a directory and is writable. */
  checkWritable(outputDir: string): Promise<void>;
  write(
    outputDir: string,
    input: { id: string; data: Uint8Array; mimeType: string; maxBytes: number },
  ): Promise<StoredArtifactFile>;
  read(outputDir: string, relativePath: string): Promise<Uint8Array>;
  absolutePath(outputDir: string, relativePath: string): string;
  remove(outputDir: string, relativePath: string): Promise<void>;
}

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  requestId(): string;
  artifactId(): string;
  clientId(): string;
}

// ---------- Provider ports (implemented by @modelbridge/providers) ----------

export interface ConnectionResult {
  ok: boolean;
  /** Normalized error code when not ok. */
  errorCode: string | null;
  message: string;
}

export interface DiscoveredModel {
  modelId: string;
  displayName: string | null;
  /** Only capabilities the provider itself verifies; empty when unknown. */
  capabilities: Capability[];
}

export interface TextRequest {
  model: string;
  prompt: string;
  system?: string;
  maxOutputTokens?: number;
  temperature?: number;
}

export interface TextResult {
  text: string;
  finishReason: string | null;
  usage: NormalizedUsage;
}

export interface ImageRequest {
  model: string;
  prompt: string;
  size?: string;
  quality?: string;
  outputFormat?: 'png' | 'jpeg' | 'webp';
}

export interface GeneratedImage {
  data: Uint8Array;
  mimeType: string;
}

export interface ImageResult {
  images: GeneratedImage[];
  usage: NormalizedUsage;
}

export interface TextGenerator {
  generateText(req: TextRequest, signal: AbortSignal): Promise<TextResult>;
}

export interface AgentTaskRequest {
  mode: Exclude<AgentMode, 'ask'>;
  /** Absolute workspace root resolved by ToolService; never supplied by the client. */
  cwd: string;
  task: string;
  model: string;
}

export interface AgentTaskResult {
  summary: string;
  usage: NormalizedUsage;
  /** Workspace-relative paths changed in write mode; null when unknown. */
  changedFiles: string[] | null;
}

/** Runs an agent with file access inside a workspace (CLI providers only, design D7). */
export interface AgentRunner {
  runTask(req: AgentTaskRequest, signal: AbortSignal): Promise<AgentTaskResult>;
}

export interface ImageGenerator {
  generateImage(req: ImageRequest, signal: AbortSignal): Promise<ImageResult>;
}

/**
 * Provider adapter. Capability-specific generators are optional so a provider
 * is never forced to implement a capability it does not support.
 */
export interface ProviderAdapter {
  readonly id: ProviderId;
  testConnection(signal: AbortSignal): Promise<ConnectionResult>;
  listModels(signal: AbortSignal): Promise<DiscoveredModel[]>;
  /** Returns true if the provider knows the model id, false if not. */
  validateModel(modelId: string, signal: AbortSignal): Promise<boolean>;
  readonly text?: TextGenerator;
  readonly image?: ImageGenerator;
  readonly agent?: AgentRunner;
}

export type ProviderAdapterRegistry = Partial<Record<ProviderId, ProviderAdapter>>;
