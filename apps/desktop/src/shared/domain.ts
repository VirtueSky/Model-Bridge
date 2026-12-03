// Domain constants mirrored from @modelbridge/core so the renderer bundle does
// not pull in core (which uses node:crypto). test/shared-domain.test.ts keeps
// them identical to core.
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

export const FREE_TOOLS: readonly ToolName[] = [
  'list_available_models',
  'get_model_capabilities',
  'get_artifact',
];
export const PAID_TOOLS: readonly ToolName[] = ['generate_text', 'generate_image', 'review_code'];

export const PROVIDER_SUPPORTED_CAPABILITIES: Record<ProviderId, readonly Capability[]> = {
  openai: ['text', 'image-generation', 'code-review'],
  anthropic: ['text', 'code-review'],
};

export const PROVIDER_LINKS: Record<ProviderId, { keysUrl: string; billingUrl: string }> = {
  openai: {
    keysUrl: 'https://platform.openai.com/api-keys',
    billingUrl: 'https://platform.openai.com/usage',
  },
  anthropic: {
    keysUrl: 'https://console.anthropic.com/settings/keys',
    billingUrl: 'https://console.anthropic.com/settings/billing',
  },
};
