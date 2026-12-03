import { ModelBridgeError } from '../errors.js';
import type { ImageGenerator, ModelRepo, ProviderAdapter, ProviderAdapterRegistry, ProviderRepo, TextGenerator } from '../ports.js';
import { PROVIDER_KIND, type Capability, type CliProviderId, type ModelRecord, type ProviderId, type ToolName } from '../types.js';

/** `ProviderRecord.lastTestResult` of a CLI provider whose executable was not found by the last check. */
export const CLI_NOT_INSTALLED = 'not_installed';
export const CLI_NAMES: Record<CliProviderId, string> = { 'claude-cli': 'Claude Code', 'codex-cli': 'Codex' };
export const CLI_LOGIN_HINT: Record<CliProviderId, string> = { 'claude-cli': 'claude auth login', 'codex-cli': 'codex login' };

export const TOOL_CAPABILITY: Partial<Record<ToolName, Capability>> = {
  generate_text: 'text',
  generate_image: 'image-generation',
  review_code: 'code-review',
  ask_claude: 'text',
  ask_codex: 'text',
};

export interface RouteRequest {
  capability: Capability;
  provider?: ProviderId;
  model?: string;
}

export interface Route {
  model: ModelRecord;
  adapter: ProviderAdapter;
}

export interface TextRoute extends Route {
  generator: TextGenerator;
}

export interface ImageRoute extends Route {
  generator: ImageGenerator;
}

const hint = 'Run `modelbridge model list` to see configured models.';

/**
 * Deterministic routing (spec: model-registry):
 * 1. use the provider/model the client asked for, else
 * 2. resolve the default for the capability,
 * 3. check enabled, credential and capability,
 * 4. return the adapter. Never falls back to another model or provider.
 */
export class ModelRouter {
  constructor(
    private readonly models: ModelRepo,
    private readonly providers: ProviderRepo,
    private readonly adapters: ProviderAdapterRegistry,
  ) {}

  private pick(req: RouteRequest): ModelRecord {
    const { capability, provider, model } = req;
    if (model) {
      const candidates = this.models.list().filter((m) => m.modelId === model && (!provider || m.providerId === provider));
      if (candidates.length === 0) {
        throw new ModelBridgeError(
          'MODEL_UNAVAILABLE',
          provider
            ? `Model "${model}" is not registered for provider "${provider}". ${hint}`
            : `Model "${model}" is not registered. ${hint}`,
        );
      }
      if (candidates.length > 1) {
        throw new ModelBridgeError('INVALID_INPUT', `Model "${model}" exists for several providers; pass "provider".`);
      }
      return candidates[0]!;
    }
    const defaults = this.models.listDefaults().filter((d) => d.capability === capability);
    const def = provider
      ? (defaults.find((d) => d.scope === provider) ?? defaults.find((d) => d.scope === '*' && d.providerId === provider))
      : defaults.find((d) => d.scope === '*');
    if (!def) {
      throw new ModelBridgeError(
        'MODEL_UNAVAILABLE',
        `No default model is configured for "${capability}"${provider ? ` on ${provider}` : ''}. Pass "model" or ask the user to run \`modelbridge model set-default ${capability} <provider> <model>\`.`,
      );
    }
    const m = this.models.get(def.providerId, def.modelId);
    if (!m) throw new ModelBridgeError('MODEL_UNAVAILABLE', `The default model for "${capability}" no longer exists. ${hint}`);
    return m;
  }

  resolve(req: RouteRequest): Route {
    const model = this.pick(req);
    if (!model.enabled) {
      throw new ModelBridgeError('MODEL_UNAVAILABLE', `Model "${model.modelId}" is disabled. ${hint}`);
    }
    const provider = this.providers.get(model.providerId);
    if (!provider.enabled) {
      throw new ModelBridgeError('MODEL_UNAVAILABLE', `Provider "${model.providerId}" is disabled.`);
    }
    if (!model.capabilities.includes(req.capability)) {
      throw new ModelBridgeError(
        'CAPABILITY_UNSUPPORTED',
        `Model "${model.modelId}" does not support "${req.capability}". Its capabilities: ${model.capabilities.join(', ') || 'none'}.`,
      );
    }
    // Credential check depends on the provider kind (design D5). Never falls back between kinds.
    if (PROVIDER_KIND[model.providerId] === 'cli-session') {
      if (provider.lastTestResult === CLI_NOT_INSTALLED) {
        throw new ModelBridgeError(
          'MODEL_UNAVAILABLE',
          `The ${CLI_NAMES[model.providerId as CliProviderId]} CLI was not found. Ask the user to install it, or set its path with \`modelbridge provider set-path ${model.providerId} <path>\`.`,
        );
      }
      if (provider.authStatus === 'logged_out') {
        throw new ModelBridgeError(
          'PROVIDER_AUTH_FAILED',
          `${CLI_NAMES[model.providerId as CliProviderId]} is not logged in. Ask the user to log in (\`${CLI_LOGIN_HINT[model.providerId as CliProviderId]}\`) and then run \`modelbridge provider check ${model.providerId}\`.`,
        );
      }
    } else if (!provider.credentialRef) {
      throw new ModelBridgeError(
        'PROVIDER_AUTH_FAILED',
        `No API key is configured for ${model.providerId}. Ask the user to run \`modelbridge provider set-key ${model.providerId}\`.`,
      );
    }
    const adapter = this.adapters[model.providerId];
    if (!adapter) throw new ModelBridgeError('MODEL_UNAVAILABLE', `Provider "${model.providerId}" is not available.`);
    return { model, adapter };
  }

  resolveText(req: Omit<RouteRequest, 'capability'> & { capability: 'text' | 'code-review' }): TextRoute {
    const route = this.resolve(req);
    if (!route.adapter.text) {
      throw new ModelBridgeError('CAPABILITY_UNSUPPORTED', `Provider "${route.model.providerId}" cannot generate text.`);
    }
    return { ...route, generator: route.adapter.text };
  }

  /** Route for delegate_task: the provider's adapter must implement `agent`. */
  resolveAgent(req: Omit<RouteRequest, 'capability'>): Route & { runner: NonNullable<ProviderAdapter['agent']> } {
    const route = this.resolve({ ...req, capability: 'text' });
    if (!route.adapter.agent) {
      throw new ModelBridgeError('CAPABILITY_UNSUPPORTED', `Provider "${route.model.providerId}" cannot run delegated tasks.`);
    }
    return { ...route, runner: route.adapter.agent };
  }

  resolveImage(req: Omit<RouteRequest, 'capability'>): ImageRoute {
    const route = this.resolve({ ...req, capability: 'image-generation' });
    if (!route.adapter.image) {
      throw new ModelBridgeError('CAPABILITY_UNSUPPORTED', `Provider "${route.model.providerId}" cannot generate images.`);
    }
    return { ...route, generator: route.adapter.image };
  }
}
