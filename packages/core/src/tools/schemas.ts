import * as z from 'zod/v4';
import { CAPABILITIES, PROVIDER_IDS, type ToolName } from '../types.js';

/** Hard upper bounds enforced by the schema; tighter configurable limits are checked by handlers. */
export const SCHEMA_LIMITS = {
  prompt: 200_000,
  system: 50_000,
  code: 500_000,
  instructions: 10_000,
  modelId: 200,
  imagePrompt: 32_000,
} as const;

const provider = z.enum(PROVIDER_IDS).describe('Provider id. Omit to use the default model for the capability.');
const model = z
  .string()
  .min(1)
  .max(SCHEMA_LIMITS.modelId)
  .describe('Model id as listed by list_available_models. Omit to use the configured default.');
const capability = z.enum(CAPABILITIES);

// ---------------- Inputs ----------------

export const listAvailableModelsInput = z
  .object({ capability: capability.optional().describe('Only return models with this capability.') })
  .strict();

export const getModelCapabilitiesInput = z.object({ model, provider: provider.optional() }).strict();

export const generateTextInput = z
  .object({
    prompt: z.string().min(1).max(SCHEMA_LIMITS.prompt).describe('The user prompt sent to the model.'),
    system: z.string().max(SCHEMA_LIMITS.system).optional().describe('Optional system instructions.'),
    provider: provider.optional(),
    model: model.optional(),
    max_output_tokens: z.number().int().min(1).max(200_000).optional(),
    temperature: z.number().min(0).max(2).optional(),
  })
  .strict();

export const IMAGE_OUTPUT_FORMATS = ['png', 'jpeg', 'webp'] as const;

export const generateImageInput = z
  .object({
    prompt: z.string().min(1).max(SCHEMA_LIMITS.imagePrompt).describe('Description of the image to generate.'),
    provider: provider.optional(),
    model: model.optional(),
    size: z
      .string()
      .regex(/^(auto|\d{2,5}x\d{2,5})$/, 'size must be "auto" or WIDTHxHEIGHT')
      .optional()
      .describe('e.g. 1024x1024. Check get_model_capabilities for supported values.'),
    quality: z
      .string()
      .regex(/^[a-z]{1,16}$/)
      .optional()
      .describe('e.g. low, medium, high. Check get_model_capabilities for supported values.'),
    output_format: z.enum(IMAGE_OUTPUT_FORMATS).optional(),
  })
  .strict();

export const REVIEW_FOCUS = ['correctness', 'security', 'performance', 'readability'] as const;

export const reviewCodeInput = z
  .object({
    code: z
      .string()
      .min(1)
      .max(SCHEMA_LIMITS.code)
      .describe('The source code to review (content, not a file path). Only this text is sent to the provider.'),
    language: z.string().max(50).optional(),
    focus: z.array(z.enum(REVIEW_FOCUS)).max(4).optional(),
    instructions: z.string().max(SCHEMA_LIMITS.instructions).optional(),
    provider: provider.optional(),
    model: model.optional(),
  })
  .strict();

export const getArtifactInput = z
  .object({
    artifact_id: z
      .string()
      .regex(/^art_[0-9A-Za-z]{10,40}$/, 'invalid artifact id')
      .describe('Artifact id returned by generate_image.'),
    include_content: z.boolean().optional().describe('Include inline image content (default true).'),
  })
  .strict();

const cliModel = z
  .string()
  .min(1)
  .max(SCHEMA_LIMITS.modelId)
  .describe('Model id or alias as listed by list_available_models. Omit to use the default for that agent.');

export const askAgentInput = z
  .object({
    prompt: z.string().min(1).max(SCHEMA_LIMITS.prompt).describe('The question or instruction for the other agent.'),
    system: z.string().max(SCHEMA_LIMITS.system).optional().describe('Optional system instructions.'),
    model: cliModel.optional(),
  })
  .strict();

export const listWorkspacesInput = z.object({}).strict();

/** Workspace ids are opaque (`ws_` + ULID). Paths are never accepted. */
export const WORKSPACE_ID_RE = /^ws_[0-9A-Za-z]{10,40}$/;
export const DELEGATE_AGENTS = ['claude', 'codex'] as const;
export const DELEGATE_MODES = ['read', 'write'] as const;

export const delegateTaskInput = z
  .object({
    agent: z.enum(DELEGATE_AGENTS).describe('Which agent runs the task: "claude" (Claude Code) or "codex" (Codex).'),
    workspace_id: z
      .string()
      .min(1)
      .max(64)
      .describe('Id of a workspace the user registered in ModelBridge (see list_workspaces). Not a path.'),
    task: z.string().min(1).max(SCHEMA_LIMITS.prompt).describe('What the agent should do in the workspace.'),
    mode: z
      .enum(DELEGATE_MODES)
      .optional()
      .describe('"read" (default) cannot change files. "write" may edit files and needs the user to allow writes for the workspace.'),
    model: cliModel.optional(),
  })
  .strict();

// ---------------- Outputs ----------------

export const usageOutput = z
  .object({
    input_tokens: z.number().int().nullable(),
    output_tokens: z.number().int().nullable(),
    cached_input_tokens: z.number().int().nullable(),
    image_count: z.number().int().nullable(),
  })
  .nullable();

const meta = {
  request_id: z.string(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  duration_ms: z.number().int().min(0),
};

const constraintValues = z.union([z.array(z.string()), z.literal('unknown')]);

export const listAvailableModelsOutput = z.object({
  ...meta,
  models: z.array(
    z.object({
      provider: z.string(),
      model: z.string(),
      display_name: z.string().nullable(),
      capabilities: z.array(capability),
      default_for: z.array(capability),
      credential_configured: z.boolean(),
    }),
  ),
});

export const getModelCapabilitiesOutput = z.object({
  ...meta,
  enabled: z.boolean(),
  capabilities: z.array(capability),
  default_for: z.array(capability),
  image_parameters: z
    .object({ size: constraintValues, quality: constraintValues, output_format: constraintValues })
    .nullable(),
});

export const generateTextOutput = z.object({
  ...meta,
  text: z.string(),
  finish_reason: z.string().nullable(),
  usage: usageOutput,
});

export const generateImageOutput = z.object({
  ...meta,
  artifact_id: z.string(),
  mime_type: z.string(),
  file_path: z.string(),
  size_bytes: z.number().int(),
  inline: z.boolean(),
  usage: usageOutput,
});

export const reviewFinding = z.object({
  severity: z.enum(['critical', 'high', 'medium', 'low', 'info']),
  title: z.string(),
  detail: z.string(),
  line: z.number().int().nullable(),
});

export const reviewCodeOutput = z.object({
  ...meta,
  parse_status: z.enum(['structured', 'unstructured']),
  summary: z.string().nullable(),
  findings: z.array(reviewFinding),
  review_text: z.string().nullable(),
  usage: usageOutput,
});

export const askAgentOutput = z.object({
  ...meta,
  text: z.string(),
  usage: usageOutput,
});

export const listWorkspacesOutput = z.object({
  ...meta,
  workspaces: z.array(z.object({ id: z.string(), name: z.string(), allow_write: z.boolean() })),
});

export const delegateTaskOutput = z.object({
  ...meta,
  mode: z.enum(DELEGATE_MODES),
  summary: z.string(),
  changed_files: z.array(z.string()).nullable(),
  usage: usageOutput,
});

export const getArtifactOutput = z.object({
  ...meta,
  artifact_id: z.string(),
  mime_type: z.string(),
  file_path: z.string(),
  size_bytes: z.number().int(),
  created_at: z.string(),
  inline: z.boolean(),
});

// ---------------- Tool definitions ----------------

export interface ToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ToolDefinition {
  name: ToolName;
  description: string;
  input: z.ZodType;
  output: z.ZodType;
  annotations: ToolAnnotations;
}

const ann = (title: string, readOnly: boolean, openWorld: boolean): ToolAnnotations => ({
  title,
  readOnlyHint: readOnly,
  destructiveHint: false,
  idempotentHint: readOnly,
  openWorldHint: openWorld,
});

export const TOOL_DEFINITIONS: Record<ToolName, ToolDefinition> = {
  list_available_models: {
    name: 'list_available_models',
    description:
      'List the enabled models ModelBridge can call (OpenAI, Anthropic), with capabilities and defaults. Free; does not call any provider.',
    input: listAvailableModelsInput,
    output: listAvailableModelsOutput,
    annotations: ann('List available models', true, false),
  },
  get_model_capabilities: {
    name: 'get_model_capabilities',
    description:
      'Show capabilities and supported image parameters (size, quality, output_format) of one model. Free; reads local registry only.',
    input: getModelCapabilitiesInput,
    output: getModelCapabilitiesOutput,
    annotations: ann('Get model capabilities', true, false),
  },
  generate_text: {
    name: 'generate_text',
    description:
      "Generate text with another provider's model (e.g. ask Claude via Anthropic, or an OpenAI model). Billed to the user's API key.",
    input: generateTextInput,
    output: generateTextOutput,
    annotations: ann('Generate text', false, true),
  },
  generate_image: {
    name: 'generate_image',
    description:
      "Generate an image with an OpenAI image model and save it to the user's authorized output folder. Returns an artifact id and file path. Billed to the user's API key.",
    input: generateImageInput,
    output: generateImageOutput,
    annotations: ann('Generate image', false, true),
  },
  review_code: {
    name: 'review_code',
    description:
      "Ask another provider's model to review the code you pass in `code` (only that text is sent). Returns a summary and structured findings. Billed to the user's API key.",
    input: reviewCodeInput,
    output: reviewCodeOutput,
    annotations: ann('Review code', false, true),
  },
  get_artifact: {
    name: 'get_artifact',
    description: 'Get an artifact (e.g. generated image) previously created by this client, by artifact id.',
    input: getArtifactInput,
    output: getArtifactOutput,
    annotations: ann('Get artifact', true, false),
  },
  ask_claude: {
    name: 'ask_claude',
    description:
      "Ask Claude (through the user's logged-in Claude Code CLI) a question. Answer-only: the sub-agent cannot read files, run commands or use tools. Uses the user's Claude subscription quota.",
    input: askAgentInput,
    output: askAgentOutput,
    annotations: ann('Ask Claude', false, true),
  },
  ask_codex: {
    name: 'ask_codex',
    description:
      "Ask Codex (through the user's logged-in Codex CLI) a question. Answer-only: the sub-agent cannot read files, run commands or use tools. Uses the user's ChatGPT subscription quota.",
    input: askAgentInput,
    output: askAgentOutput,
    annotations: ann('Ask Codex', false, true),
  },
  list_workspaces: {
    name: 'list_workspaces',
    description:
      'List the workspaces the user registered for delegate_task (id, name, whether writes are allowed). Free; no paths are returned.',
    input: listWorkspacesInput,
    output: listWorkspacesOutput,
    annotations: ann('List workspaces', true, false),
  },
  delegate_task: {
    name: 'delegate_task',
    description:
      "Give a task to the other agent (Claude Code or Codex) inside a workspace the user registered. Read-only by default; mode \"write\" works only if the user allowed writes for that workspace, and never runs shell commands. Uses the user's subscription quota.",
    input: delegateTaskInput,
    output: delegateTaskOutput,
    annotations: { ...ann('Delegate task', false, true), readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
};

export type ListAvailableModelsInput = z.infer<typeof listAvailableModelsInput>;
export type GetModelCapabilitiesInput = z.infer<typeof getModelCapabilitiesInput>;
export type GenerateTextInput = z.infer<typeof generateTextInput>;
export type GenerateImageInput = z.infer<typeof generateImageInput>;
export type ReviewCodeInput = z.infer<typeof reviewCodeInput>;
export type GetArtifactInput = z.infer<typeof getArtifactInput>;
export type AskAgentInput = z.infer<typeof askAgentInput>;
export type ListWorkspacesInput = z.infer<typeof listWorkspacesInput>;
export type DelegateTaskInput = z.infer<typeof delegateTaskInput>;
export type UsageOutput = z.infer<typeof usageOutput>;
export type ReviewFinding = z.infer<typeof reviewFinding>;

/** Formats a Zod error into a short, agent-readable message without echoing input values. */
export function formatValidationError(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`)
    .join('; ');
}
