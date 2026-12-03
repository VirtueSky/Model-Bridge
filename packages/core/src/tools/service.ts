import { ModelBridgeError } from '../errors.js';
import type {
  ArtifactFileStore,
  ArtifactRepo,
  Clock,
  IdGenerator,
  ProviderRepo,
  SettingsRepo,
  WorkspaceRepo,
} from '../ports.js';
import { assertToolAllowed } from '../services/permissions.js';
import type { ModelRegistry } from '../services/registry.js';
import type { RequestContext, RequestManager } from '../services/request-manager.js';
import { CLI_NOT_INSTALLED, type ModelRouter } from '../services/router.js';
import { PROVIDER_KIND, type ClientRecord, type ModelRecord, type NormalizedUsage, type Settings, type ToolName } from '../types.js';
import { REVIEW_SYSTEM_PROMPT, buildReviewPrompt, parseReview } from './review.js';
import {
  TOOL_DEFINITIONS,
  formatValidationError,
  WORKSPACE_ID_RE,
  type AskAgentInput,
  type DelegateTaskInput,
  type GenerateImageInput,
  type GenerateTextInput,
  type GetArtifactInput,
  type GetModelCapabilitiesInput,
  type ListAvailableModelsInput,
  type ReviewCodeInput,
  type UsageOutput,
} from './schemas.js';

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  structured: Record<string, unknown>;
  content: ToolContent[];
}

export interface ToolCallContext {
  client: ClientRecord;
  /** Aborted when the client disconnects. */
  signal?: AbortSignal;
  /** JSON-RPC id of the tools/call request (for legacy cancellation). */
  externalId?: string | number | null;
}

export interface ToolServiceDeps {
  registry: ModelRegistry;
  router: ModelRouter;
  requests: RequestManager;
  settings: SettingsRepo;
  providers: ProviderRepo;
  artifacts: ArtifactRepo;
  files: ArtifactFileStore;
  ids: IdGenerator;
  clock: Clock;
  /** Registered workspaces for delegate_task; without it the tool reports no workspaces. */
  workspaces?: WorkspaceRepo;
}

const REVIEW_MAX_OUTPUT_TOKENS = 4096;
const LOCAL_TOOL_TIMEOUT_MS = 15_000;

function usageOut(u: NormalizedUsage | null): UsageOutput {
  if (!u || u.source === 'unknown') return null;
  return {
    input_tokens: u.inputTokens,
    output_tokens: u.outputTokens,
    cached_input_tokens: u.cachedInputTokens,
    image_count: u.imageCount,
  };
}

function timeoutFor(tool: ToolName, s: Settings): number {
  switch (tool) {
    case 'generate_text':
      return s.timeoutsMs.text;
    case 'generate_image':
      return s.timeoutsMs.image;
    case 'review_code':
      return s.timeoutsMs.review;
    case 'ask_claude':
    case 'ask_codex':
      return s.timeoutsMs.ask;
    case 'delegate_task':
      return s.timeoutsMs.delegate;
    default:
      return LOCAL_TOOL_TIMEOUT_MS;
  }
}

const toBase64 = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');

/** Executes MCP tools with validation, authorization, routing and request lifecycle (spec: mcp-tools). */
export class ToolService {
  constructor(private readonly d: ToolServiceDeps) {}

  async call(name: string, rawArgs: unknown, ctx: ToolCallContext): Promise<ToolResult> {
    const settings = this.d.settings.get();
    const tool = (Object.keys(TOOL_DEFINITIONS) as ToolName[]).find((t) => t === name);
    if (!tool) throw new ModelBridgeError('PERMISSION_DENIED', `Unknown tool "${name}".`);
    const def = TOOL_DEFINITIONS[tool];

    const { requestId, value, durationMs } = await this.d.requests.execute(
      {
        clientId: ctx.client.id,
        tool,
        timeoutMs: timeoutFor(tool, settings),
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        externalId: ctx.externalId ?? null,
      },
      async (rc) => {
        rc.setState('validating');
        assertToolAllowed(ctx.client, tool, settings);
        const parsed = def.input.safeParse(rawArgs ?? {});
        if (!parsed.success) throw new ModelBridgeError('INVALID_INPUT', `Invalid arguments: ${formatValidationError(parsed.error)}`);
        rc.setState('authorized');
        return this.dispatch(tool, parsed.data, rc, ctx, settings);
      },
    );
    const structured = { request_id: requestId, duration_ms: durationMs, ...value.structured };
    const check = def.output.safeParse(structured);
    if (!check.success) {
      throw new ModelBridgeError('INTERNAL_ERROR', 'The tool produced an invalid result.', { requestId, cause: check.error });
    }
    const content: ToolContent[] = [{ type: 'text', text: JSON.stringify(structured) }, ...value.content];
    return { structured, content };
  }

  private dispatch(tool: ToolName, input: unknown, rc: RequestContext, ctx: ToolCallContext, s: Settings) {
    switch (tool) {
      case 'list_available_models':
        return Promise.resolve(this.listModels(input as ListAvailableModelsInput));
      case 'get_model_capabilities':
        return Promise.resolve(this.capabilities(input as GetModelCapabilitiesInput));
      case 'generate_text':
        return this.generateText(input as GenerateTextInput, rc, s);
      case 'generate_image':
        return this.generateImage(input as GenerateImageInput, rc, ctx, s);
      case 'review_code':
        return this.reviewCode(input as ReviewCodeInput, rc, s);
      case 'get_artifact':
        return this.getArtifact(input as GetArtifactInput, ctx, s);
      case 'ask_claude':
        return this.askAgent('claude-cli', input as AskAgentInput, rc, s);
      case 'ask_codex':
        return this.askAgent('codex-cli', input as AskAgentInput, rc, s);
      case 'list_workspaces':
        return Promise.resolve(this.listWorkspaces());
      case 'delegate_task':
        return this.delegateTask(input as DelegateTaskInput, rc, s);
    }
  }

  private async askAgent(providerId: 'claude-cli' | 'codex-cli', input: AskAgentInput, rc: RequestContext, s: Settings) {
    if (input.prompt.length > s.maxPromptChars) {
      throw new ModelBridgeError('INVALID_INPUT', `prompt is longer than the configured limit of ${s.maxPromptChars} characters.`);
    }
    const route = this.d.router.resolveText({
      capability: 'text',
      provider: providerId,
      ...(input.model ? { model: input.model } : {}),
    });
    rc.setRoute(route.model.providerId, route.model.modelId);
    rc.setAgent(null, 'ask');
    const r = await rc.callProvider(route.model.providerId, (signal) =>
      route.generator.generateText(
        { model: route.model.modelId, prompt: input.prompt, ...(input.system ? { system: input.system } : {}) },
        signal,
      ),
    );
    rc.setUsage(r.usage);
    rc.recordContent(input.prompt, r.text);
    return {
      structured: { provider: route.model.providerId, model: route.model.modelId, text: r.text, usage: usageOut(r.usage) },
      content: [] as ToolContent[],
    };
  }

  private listWorkspaces() {
    const workspaces = (this.d.workspaces?.list() ?? []).map((w) => ({ id: w.id, name: w.name, allow_write: w.allowWrite }));
    return { structured: { provider: null, model: null, workspaces }, content: [] as ToolContent[] };
  }

  private async delegateTask(input: DelegateTaskInput, rc: RequestContext, s: Settings) {
    if (input.task.length > s.maxPromptChars) {
      throw new ModelBridgeError('INVALID_INPUT', `task is longer than the configured limit of ${s.maxPromptChars} characters.`);
    }
    const mode = input.mode ?? 'read';
    const agentMode = mode === 'write' ? 'delegate-write' : 'delegate-read';
    // Same message for malformed and unknown ids: a path is never resolved.
    const ws = WORKSPACE_ID_RE.test(input.workspace_id) ? this.d.workspaces?.get(input.workspace_id) : null;
    rc.setAgent(ws ? ws.id : null, agentMode);
    if (!ws) {
      throw new ModelBridgeError(
        'INVALID_INPUT',
        `Workspace "${input.workspace_id}" is not registered. Call list_workspaces, or ask the user to register the folder in ModelBridge.`,
      );
    }
    if (!this.d.workspaces!.rootExists(ws.id)) {
      throw new ModelBridgeError('INVALID_INPUT', `The folder of workspace "${ws.name}" no longer exists. Ask the user to fix it in ModelBridge.`);
    }
    if (mode === 'write' && !ws.allowWrite) {
      throw new ModelBridgeError(
        'PERMISSION_DENIED',
        `Workspace "${ws.name}" is read-only. The user must allow writes for it in the ModelBridge app (or \`modelbridge workspace allow-write ${ws.id}\`).`,
      );
    }
    const providerId = input.agent === 'claude' ? 'claude-cli' : 'codex-cli';
    const route = this.d.router.resolveAgent({ provider: providerId, ...(input.model ? { model: input.model } : {}) });
    if (PROVIDER_KIND[route.model.providerId] !== 'cli-session') {
      throw new ModelBridgeError('CAPABILITY_UNSUPPORTED', `Provider "${route.model.providerId}" cannot run delegated tasks.`);
    }
    rc.setRoute(route.model.providerId, route.model.modelId);
    const r = await rc.callProvider(route.model.providerId, (signal) =>
      route.runner.runTask({ mode: agentMode, cwd: ws.rootPath, task: input.task, model: route.model.modelId }, signal),
    );
    rc.setUsage(r.usage);
    rc.recordContent(input.task, r.summary);
    return {
      structured: {
        provider: route.model.providerId,
        model: route.model.modelId,
        mode,
        summary: r.summary,
        changed_files: mode === 'write' ? r.changedFiles : null,
        usage: usageOut(r.usage),
      },
      content: [] as ToolContent[],
    };
  }

  private listModels(input: ListAvailableModelsInput): { structured: Record<string, unknown>; content: ToolContent[] } {
    // "Credential" = API key for api-key providers, a usable CLI session for CLI providers (design D5).
    const keyed = new Set(
      this.d.providers
        .list()
        .filter((p) =>
          p.enabled && PROVIDER_KIND[p.id] === 'cli-session'
            ? p.authStatus !== 'logged_out' && p.lastTestResult !== CLI_NOT_INSTALLED
            : Boolean(p.credentialRef),
        )
        .map((p) => p.id),
    );
    const enabledProviders = new Set(this.d.providers.list().filter((p) => p.enabled).map((p) => p.id));
    const models = this.d.registry
      .list()
      .filter((m) => m.enabled && enabledProviders.has(m.providerId))
      .filter((m) => !input.capability || m.capabilities.includes(input.capability))
      .map((m) => ({
        provider: m.providerId,
        model: m.modelId,
        display_name: m.displayName,
        capabilities: m.capabilities,
        default_for: this.d.registry.defaultsFor(m.providerId, m.modelId),
        credential_configured: keyed.has(m.providerId),
      }));
    return { structured: { provider: null, model: null, models }, content: [] };
  }

  private findModel(modelId: string, provider?: ModelRecord['providerId']): ModelRecord {
    const matches = this.d.registry.list().filter((m) => m.modelId === modelId && (!provider || m.providerId === provider));
    if (matches.length === 0) throw new ModelBridgeError('MODEL_UNAVAILABLE', `Model "${modelId}" is not registered.`);
    if (matches.length > 1) throw new ModelBridgeError('INVALID_INPUT', `Model "${modelId}" exists for several providers; pass "provider".`);
    return matches[0]!;
  }

  private capabilities(input: GetModelCapabilitiesInput) {
    const m = this.findModel(input.model, input.provider);
    const img = m.constraints?.image;
    const image_parameters = m.capabilities.includes('image-generation')
      ? {
          size: img?.sizes ?? 'unknown',
          quality: img?.qualities ?? 'unknown',
          output_format: img?.outputFormats ?? 'unknown',
        }
      : null;
    return {
      structured: {
        provider: m.providerId,
        model: m.modelId,
        enabled: m.enabled,
        capabilities: m.capabilities,
        default_for: this.d.registry.defaultsFor(m.providerId, m.modelId),
        image_parameters,
      },
      content: [] as ToolContent[],
    };
  }

  private async generateText(input: GenerateTextInput, rc: RequestContext, s: Settings) {
    if (input.prompt.length > s.maxPromptChars) {
      throw new ModelBridgeError('INVALID_INPUT', `prompt is longer than the configured limit of ${s.maxPromptChars} characters.`);
    }
    const route = this.d.router.resolveText({
      capability: 'text',
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
    });
    rc.setRoute(route.model.providerId, route.model.modelId);
    const r = await rc.callProvider(route.model.providerId, (signal) =>
      route.generator.generateText(
        {
          model: route.model.modelId,
          prompt: input.prompt,
          ...(input.system ? { system: input.system } : {}),
          ...(input.max_output_tokens ? { maxOutputTokens: input.max_output_tokens } : {}),
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        },
        signal,
      ),
    );
    rc.setUsage(r.usage);
    rc.recordContent(input.prompt, r.text);
    return {
      structured: {
        provider: route.model.providerId,
        model: route.model.modelId,
        text: r.text,
        finish_reason: r.finishReason,
        usage: usageOut(r.usage),
      },
      content: [] as ToolContent[],
    };
  }

  private checkImageParams(model: ModelRecord, input: GenerateImageInput): void {
    const c = model.constraints?.image;
    if (!c) return;
    const checks: [string, string | undefined, string[] | null][] = [
      ['size', input.size, c.sizes],
      ['quality', input.quality, c.qualities],
      ['output_format', input.output_format, c.outputFormats],
    ];
    for (const [field, value, allowed] of checks) {
      if (value !== undefined && allowed && !allowed.includes(value)) {
        throw new ModelBridgeError(
          'INVALID_INPUT',
          `${field} "${value}" is not supported by ${model.modelId}. Supported: ${allowed.join(', ')}.`,
        );
      }
    }
  }

  private async generateImage(input: GenerateImageInput, rc: RequestContext, ctx: ToolCallContext, s: Settings) {
    const outputDir = s.outputDir;
    if (!outputDir) {
      throw new ModelBridgeError(
        'ARTIFACT_IO_ERROR',
        'No artifact output folder is configured. Ask the user to run `modelbridge config set output-dir <folder>`.',
      );
    }
    await this.d.files.checkWritable(outputDir);
    const route = this.d.router.resolveImage({
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
    });
    this.checkImageParams(route.model, input);
    rc.setRoute(route.model.providerId, route.model.modelId);
    const r = await rc.callProvider(route.model.providerId, (signal) =>
      route.generator.generateImage(
        {
          model: route.model.modelId,
          prompt: input.prompt,
          ...(input.size ? { size: input.size } : {}),
          ...(input.quality ? { quality: input.quality } : {}),
          ...(input.output_format ? { outputFormat: input.output_format } : {}),
        },
        signal,
      ),
    );
    rc.setUsage(r.usage); // recorded even if saving the file fails below
    const image = r.images[0]!;
    const artifactId = this.d.ids.artifactId();
    const stored = await this.d.files.write(outputDir, {
      id: artifactId,
      data: image.data,
      mimeType: image.mimeType,
      maxBytes: s.maxImageBytes,
    });
    this.d.artifacts.insert({
      id: artifactId,
      requestId: rc.requestId,
      ownerClientId: ctx.client.id,
      relativePath: stored.relativePath,
      mimeType: image.mimeType,
      sizeBytes: stored.sizeBytes,
      createdAt: this.d.clock.now().toISOString(),
    });
    rc.recordContent(input.prompt, `artifact ${artifactId}`);
    const inline = stored.sizeBytes <= s.inlineImageMaxBytes;
    return {
      structured: {
        provider: route.model.providerId,
        model: route.model.modelId,
        artifact_id: artifactId,
        mime_type: image.mimeType,
        file_path: stored.absolutePath,
        size_bytes: stored.sizeBytes,
        inline,
        usage: usageOut(r.usage),
      },
      content: inline ? [{ type: 'image' as const, data: toBase64(image.data), mimeType: image.mimeType }] : [],
    };
  }

  private async reviewCode(input: ReviewCodeInput, rc: RequestContext, s: Settings) {
    if (input.code.length > s.maxCodeChars) {
      throw new ModelBridgeError('INVALID_INPUT', `code is longer than the configured limit of ${s.maxCodeChars} characters.`);
    }
    const route = this.d.router.resolveText({
      capability: 'code-review',
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
    });
    rc.setRoute(route.model.providerId, route.model.modelId);
    const prompt = buildReviewPrompt(input);
    const r = await rc.callProvider(route.model.providerId, (signal) =>
      route.generator.generateText(
        { model: route.model.modelId, prompt, system: REVIEW_SYSTEM_PROMPT, maxOutputTokens: REVIEW_MAX_OUTPUT_TOKENS },
        signal,
      ),
    );
    rc.setUsage(r.usage);
    rc.recordContent(prompt, r.text);
    const review = parseReview(r.text);
    return {
      structured: {
        provider: route.model.providerId,
        model: route.model.modelId,
        parse_status: review.parseStatus,
        summary: review.summary,
        findings: review.findings,
        review_text: review.reviewText,
        usage: usageOut(r.usage),
      },
      content: [] as ToolContent[],
    };
  }

  private async getArtifact(input: GetArtifactInput, ctx: ToolCallContext, s: Settings) {
    const a = this.d.artifacts.get(input.artifact_id);
    // Same error for "missing" and "owned by another client": do not reveal existence.
    if (!a || a.ownerClientId !== ctx.client.id) {
      throw new ModelBridgeError('INVALID_INPUT', `Artifact "${input.artifact_id}" was not found.`);
    }
    if (!s.outputDir) throw new ModelBridgeError('ARTIFACT_IO_ERROR', 'No artifact output folder is configured.');
    const data = await this.d.files.read(s.outputDir, a.relativePath);
    const inline = (input.include_content ?? true) && data.byteLength <= s.inlineImageMaxBytes;
    return {
      structured: {
        provider: null,
        model: null,
        artifact_id: a.id,
        mime_type: a.mimeType,
        file_path: this.d.files.absolutePath(s.outputDir, a.relativePath),
        size_bytes: data.byteLength,
        created_at: a.createdAt,
        inline,
      },
      content: inline ? [{ type: 'image' as const, data: toBase64(data), mimeType: a.mimeType }] : [],
    };
  }
}
