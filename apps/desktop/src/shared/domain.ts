// Domain constants mirrored from @modelbridge/core so the renderer bundle does
// not pull in core (which uses node:crypto). test/shared-domain.test.ts keeps
// them identical to core.
export const CAPABILITIES = ['text', 'image-generation', 'vision', 'code-review'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const PROVIDER_IDS = ['openai', 'anthropic', 'claude-cli', 'codex-cli'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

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

export const FREE_TOOLS: readonly ToolName[] = [
  'list_available_models',
  'get_model_capabilities',
  'get_artifact',
  'list_workspaces',
];
export const PAID_TOOLS: readonly ToolName[] = [
  'generate_text',
  'generate_image',
  'review_code',
  'ask_claude',
  'ask_codex',
  'delegate_task',
];

export const PROVIDER_SUPPORTED_CAPABILITIES: Record<ProviderId, readonly Capability[]> = {
  openai: ['text', 'image-generation', 'code-review'],
  anthropic: ['text', 'code-review'],
  'claude-cli': ['text', 'code-review'],
  'codex-cli': ['text', 'code-review'],
};

/** Providers that use a logged-in CLI session instead of an API key. */
export const CLI_PROVIDER_IDS = ['claude-cli', 'codex-cli'] as const satisfies readonly ProviderId[];
export const isCliProvider = (id: string): id is (typeof CLI_PROVIDER_IDS)[number] => (CLI_PROVIDER_IDS as readonly string[]).includes(id);

export const PROVIDER_LINKS: Record<ProviderId, { keysUrl: string; billingUrl: string }> = {
  openai: {
    keysUrl: 'https://platform.openai.com/api-keys',
    billingUrl: 'https://platform.openai.com/usage',
  },
  anthropic: {
    keysUrl: 'https://console.anthropic.com/settings/keys',
    billingUrl: 'https://console.anthropic.com/settings/billing',
  },
  // CLI providers have no API key; keysUrl points at the install guide.
  'claude-cli': {
    keysUrl: 'https://docs.claude.com/en/docs/claude-code/setup',
    billingUrl: 'https://claude.ai/settings/usage',
  },
  'codex-cli': {
    keysUrl: 'https://developers.openai.com/codex/cli',
    billingUrl: 'https://chatgpt.com/codex/settings/usage',
  },
};
