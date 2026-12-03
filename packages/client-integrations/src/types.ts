export const INTEGRATION_IDS = ['claude-code', 'codex', 'claude-desktop'] as const;
export type IntegrationId = (typeof INTEGRATION_IDS)[number];

/** What the app wants a client to connect to. */
export interface ConnectOptions {
  /** Streamable HTTP endpoint, e.g. http://127.0.0.1:17890/mcp */
  url: string;
  /** Local access token of the ModelBridge client created for this integration. */
  token: string;
  /** argv that runs the stdio bridge, e.g. [ModelBridge.exe, '--cli', 'bridge']. */
  bridgeCommand: string[];
  /** Extra env for stdio entries (e.g. MODELBRIDGE_HOME for a non-default data dir). */
  bridgeEnv?: Record<string, string>;
}

export interface Detection {
  installed: boolean;
  /** True when the app can configure the client automatically (CLI with verified syntax, or a config file). */
  automatic: boolean;
  version: string | null;
  executable: string | null;
  configPath: string | null;
  /** Why automatic configuration is not possible, if it is not. */
  detail: string | null;
}

export interface Inspection {
  configured: boolean;
  transport: 'http' | 'stdio' | null;
  url: string | null;
  command: string | null;
  args: string[];
}

export interface PlannedChange {
  kind: 'command' | 'file' | 'manual';
  /** Config file path or executable that will be changed/run. */
  target: string;
  /** Commands that will run, token masked. */
  commands: string[];
  /** Entry that will be written, token masked. */
  entry: string;
  notes: string[];
}

export interface ManualGuide {
  steps: string[];
  /** Command or JSON/TOML snippet; contains the real token only when revealed. */
  snippet: string;
}

export interface ClientAdapter {
  readonly id: IntegrationId;
  readonly experimental: boolean;
  readonly installUrl: string;
  detect(): Promise<Detection>;
  inspect(): Promise<Inspection>;
  plan(opts: ConnectOptions): Promise<PlannedChange>;
  /** Applies exactly what `plan` described (backup first). */
  apply(opts: ConnectOptions): Promise<void>;
  /** Removes only the `modelbridge` entry. */
  remove(): Promise<void>;
  /** Restores the most recent backup made by the app; false when there is none. */
  restoreBackup(): Promise<boolean>;
  backupCount(): number;
  manual(opts: ConnectOptions, reveal: boolean): ManualGuide;
}

export type IntegrationErrorCode =
  'CORRUPT_CONFIG' | 'WRITE_FAILED' | 'COMMAND_FAILED' | 'NOT_INSTALLED' | 'UNSUPPORTED' | 'VERIFY_FAILED';

export class IntegrationError extends Error {
  constructor(
    readonly code: IntegrationErrorCode,
    message: string,
    /** Path the user may open to inspect the problem (never contains secrets). */
    readonly path: string | null = null,
  ) {
    super(message);
    this.name = 'IntegrationError';
  }
}

export const SERVER_NAME = 'modelbridge';
export const TOKEN_ENV = 'MODELBRIDGE_TOKEN';
/** Image generation can exceed Codex's 60 s default tool timeout (ADR 0003). */
export const CODEX_TOOL_TIMEOUT_SEC = 300;
