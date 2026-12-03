import { ModelBridgeError } from '../errors.js';
import type { Clock, ModelRepo, ProviderAdapterRegistry, ProviderRepo, SettingsRepo } from '../ports.js';
import {
  PROVIDER_SUPPORTED_CAPABILITIES,
  type Capability,
  type ModelConstraints,
  type ModelDefault,
  type ModelRecord,
  type ProviderId,
} from '../types.js';

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/;

/**
 * Verified parameter constraints seeded by model family (ADR 0002). Anything
 * else is `null` (unknown) and is not validated strictly.
 */
export function seedConstraints(providerId: ProviderId, modelId: string): ModelConstraints | null {
  if (providerId === 'openai' && /^gpt-image-/.test(modelId)) {
    return {
      image: {
        sizes: ['1024x1024', '1024x1536', '1536x1024', 'auto'],
        qualities: ['low', 'medium', 'high', 'auto'],
        outputFormats: ['png', 'jpeg', 'webp'],
      },
    };
  }
  return null;
}

export function assertCapabilitiesSupported(providerId: ProviderId, capabilities: readonly Capability[]): void {
  const supported = PROVIDER_SUPPORTED_CAPABILITIES[providerId];
  const bad = capabilities.filter((c) => !supported.includes(c));
  if (bad.length) {
    throw new ModelBridgeError(
      'CAPABILITY_UNSUPPORTED',
      `Provider "${providerId}" does not support: ${bad.join(', ')}. Supported: ${supported.join(', ')}.`,
    );
  }
}

export interface RefreshResult {
  added: string[];
  updated: string[];
  total: number;
}

/** Model registry: records, capabilities, defaults and cached discovery (spec: model-registry). */
export class ModelRegistry {
  constructor(
    private readonly models: ModelRepo,
    private readonly providers: ProviderRepo,
    private readonly settings: SettingsRepo,
    private readonly adapters: ProviderAdapterRegistry,
    private readonly clock: Clock,
  ) {}

  list(): ModelRecord[] {
    return this.models.list();
  }

  listDefaults(): ModelDefault[] {
    return this.models.listDefaults();
  }

  /** Capabilities for which this model is a default (any scope). */
  defaultsFor(providerId: ProviderId, modelId: string): Capability[] {
    return [
      ...new Set(
        this.models
          .listDefaults()
          .filter((d) => d.providerId === providerId && d.modelId === modelId)
          .map((d) => d.capability),
      ),
    ];
  }

  require(providerId: ProviderId, modelId: string): ModelRecord {
    const m = this.models.get(providerId, modelId);
    if (!m) throw new ModelBridgeError('MODEL_UNAVAILABLE', `Model "${modelId}" is not registered for ${providerId}.`);
    return m;
  }

  private adapter(providerId: ProviderId) {
    const a = this.adapters[providerId];
    if (!a) throw new ModelBridgeError('MODEL_UNAVAILABLE', `Provider "${providerId}" is not available.`);
    return a;
  }

  /**
   * Adds a custom model id. When `validate` is set, asks the provider whether
   * the id exists; an unknown id is stored as invalid and never enabled.
   */
  async addCustom(opts: {
    providerId: ProviderId;
    modelId: string;
    capabilities: Capability[];
    enable?: boolean;
    validate?: boolean;
    signal?: AbortSignal;
  }): Promise<ModelRecord> {
    const { providerId, modelId, capabilities } = opts;
    if (!MODEL_ID_RE.test(modelId)) throw new ModelBridgeError('INVALID_INPUT', 'Invalid model id.');
    assertCapabilitiesSupported(providerId, capabilities);
    let validation: ModelRecord['validation'] = 'unknown';
    if (opts.validate) {
      const ok = await this.adapter(providerId).validateModel(modelId, opts.signal ?? new AbortController().signal);
      validation = ok ? 'valid' : 'invalid';
    }
    const existing = this.models.get(providerId, modelId);
    const record: ModelRecord = {
      providerId,
      modelId,
      displayName: existing?.displayName ?? null,
      capabilities: [...new Set(capabilities)],
      enabled: validation !== 'invalid' && (opts.enable ?? existing?.enabled ?? false),
      constraints: existing?.constraints ?? seedConstraints(providerId, modelId),
      source: existing?.source ?? 'user',
      validation,
      checkedAt: opts.validate ? this.clock.now().toISOString() : (existing?.checkedAt ?? null),
    };
    this.models.upsert(record);
    if (validation === 'invalid') {
      throw new ModelBridgeError(
        'MODEL_UNAVAILABLE',
        `The ${providerId} API does not recognise model "${modelId}". It was saved as invalid and is not enabled.`,
      );
    }
    return record;
  }

  setCapabilities(providerId: ProviderId, modelId: string, capabilities: Capability[]): ModelRecord {
    const m = this.require(providerId, modelId);
    assertCapabilitiesSupported(providerId, capabilities);
    const next = { ...m, capabilities: [...new Set(capabilities)] };
    this.models.upsert(next);
    // A model cannot remain the default for a capability it no longer has.
    for (const d of this.models.listDefaults()) {
      if (d.providerId === providerId && d.modelId === modelId && !next.capabilities.includes(d.capability)) {
        this.models.clearDefault(d.capability, d.scope);
      }
    }
    return next;
  }

  setConstraints(providerId: ProviderId, modelId: string, constraints: ModelConstraints | null): ModelRecord {
    const next = { ...this.require(providerId, modelId), constraints };
    this.models.upsert(next);
    return next;
  }

  setEnabled(providerId: ProviderId, modelId: string, enabled: boolean): ModelRecord {
    const m = this.require(providerId, modelId);
    if (enabled && m.validation === 'invalid') {
      throw new ModelBridgeError('MODEL_UNAVAILABLE', `Model "${modelId}" failed validation and cannot be enabled.`);
    }
    const next = { ...m, enabled };
    this.models.upsert(next);
    return next;
  }

  remove(providerId: ProviderId, modelId: string): void {
    this.require(providerId, modelId);
    this.models.remove(providerId, modelId);
  }

  /** Sets the default model for a capability, globally (`*`) or for one provider. */
  setDefault(capability: Capability, providerId: ProviderId, modelId: string, scope: ProviderId | '*' = '*'): ModelDefault {
    const m = this.require(providerId, modelId);
    if (!m.enabled) throw new ModelBridgeError('MODEL_UNAVAILABLE', `Model "${modelId}" is disabled; enable it first.`);
    if (!m.capabilities.includes(capability)) {
      throw new ModelBridgeError('CAPABILITY_UNSUPPORTED', `Model "${modelId}" does not have capability "${capability}".`);
    }
    if (scope !== '*' && scope !== providerId) {
      throw new ModelBridgeError('INVALID_INPUT', `A ${scope} default must point to a ${scope} model.`);
    }
    const def: ModelDefault = { capability, scope, providerId, modelId };
    this.models.setDefault(def);
    return def;
  }

  clearDefault(capability: Capability, scope: ProviderId | '*' = '*'): void {
    this.models.clearDefault(capability, scope);
  }

  isDiscoveryStale(providerId: ProviderId): boolean {
    const at = this.providers.get(providerId).discoveredAt;
    if (!at) return true;
    return this.clock.now().getTime() - new Date(at).getTime() > this.settings.get().discoveryTtlMs;
  }

  /**
   * Refreshes the model list from the provider. New models are stored disabled
   * with only provider-verified capabilities; existing records keep the
   * user's capabilities, enabled flag and constraints.
   */
  async refresh(providerId: ProviderId, signal: AbortSignal): Promise<RefreshResult> {
    const discovered = await this.adapter(providerId).listModels(signal);
    const now = this.clock.now().toISOString();
    const result: RefreshResult = { added: [], updated: [], total: discovered.length };
    for (const d of discovered) {
      const existing = this.models.get(providerId, d.modelId);
      if (existing) {
        this.models.upsert({ ...existing, displayName: d.displayName ?? existing.displayName, validation: 'valid', checkedAt: now });
        result.updated.push(d.modelId);
      } else {
        const supported = PROVIDER_SUPPORTED_CAPABILITIES[providerId];
        this.models.upsert({
          providerId,
          modelId: d.modelId,
          displayName: d.displayName,
          capabilities: d.capabilities.filter((c) => supported.includes(c)),
          enabled: false,
          constraints: seedConstraints(providerId, d.modelId),
          source: 'discovered',
          validation: 'valid',
          checkedAt: now,
        });
        result.added.push(d.modelId);
      }
    }
    this.providers.update(providerId, { discoveredAt: now });
    return result;
  }

  /** Refreshes only when the cached list is older than the TTL. */
  async refreshIfStale(providerId: ProviderId, signal: AbortSignal): Promise<RefreshResult | null> {
    return this.isDiscoveryStale(providerId) ? this.refresh(providerId, signal) : null;
  }
}
