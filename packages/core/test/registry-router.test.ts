import { describe, expect, it, vi } from 'vitest';
import { ModelRegistry, seedConstraints } from '../src/services/registry.js';
import { ModelRouter } from '../src/services/router.js';
import type { ProviderAdapter, TextGenerator } from '../src/index.js';
import { FakeClock, MemModels, MemProviders, MemSettings } from './fakes.js';

const signal = new AbortController().signal;

function fakeAdapter(id: 'openai' | 'anthropic', models: string[] = [], text = true): ProviderAdapter {
  const gen: TextGenerator = { generateText: vi.fn() };
  return {
    id,
    testConnection: vi.fn(),
    listModels: vi.fn(async () =>
      models.map((m) => ({ modelId: m, displayName: null, capabilities: id === 'anthropic' ? (['text', 'code-review'] as const).slice() : [] })),
    ),
    validateModel: vi.fn(async (m: string) => models.includes(m)),
    ...(text ? { text: gen } : {}),
    ...(id === 'openai' ? { image: { generateImage: vi.fn() } } : {}),
  };
}

function setup() {
  const models = new MemModels();
  const providers = new MemProviders();
  const settings = new MemSettings();
  const clock = new FakeClock();
  const adapters = { openai: fakeAdapter('openai', ['gpt-image-x', 'gpt-text-x']), anthropic: fakeAdapter('anthropic', ['claude-x']) };
  const registry = new ModelRegistry(models, providers, settings, adapters, clock);
  const router = new ModelRouter(models, providers, adapters);
  return { models, providers, settings, clock, adapters, registry, router };
}

describe('ModelRegistry', () => {
  it('stores discovered models disabled, keeping existing user configuration', async () => {
    const { registry, models } = setup();
    await registry.addCustom({ providerId: 'openai', modelId: 'gpt-text-x', capabilities: ['text'], enable: true });
    const r = await registry.refresh('openai', signal);
    expect(r.added).toEqual(['gpt-image-x']);
    expect(models.get('openai', 'gpt-image-x')).toMatchObject({ enabled: false, capabilities: [], source: 'discovered' });
    expect(models.get('openai', 'gpt-image-x')?.constraints).toEqual(seedConstraints('openai', 'gpt-image-x'));
    expect(models.get('openai', 'gpt-text-x')).toMatchObject({ enabled: true, capabilities: ['text'], source: 'user' });
  });

  it('keeps provider-verified capabilities for Anthropic discoveries but leaves them disabled', async () => {
    const { registry, models } = setup();
    await registry.refresh('anthropic', signal);
    expect(models.get('anthropic', 'claude-x')).toMatchObject({ enabled: false, capabilities: ['text', 'code-review'] });
  });

  it('caches discovery with a TTL', async () => {
    const { registry, adapters, clock, settings } = setup();
    expect(await registry.refreshIfStale('openai', signal)).not.toBeNull();
    expect(await registry.refreshIfStale('openai', signal)).toBeNull();
    clock.advance(settings.get().discoveryTtlMs + 1);
    expect(await registry.refreshIfStale('openai', signal)).not.toBeNull();
    expect(adapters.openai.listModels).toHaveBeenCalledTimes(2);
  });

  it('rejects unknown custom model ids and does not enable them', async () => {
    const { registry, models } = setup();
    await expect(
      registry.addCustom({ providerId: 'openai', modelId: 'my-model-x', capabilities: ['text'], enable: true, validate: true }),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(models.get('openai', 'my-model-x')).toMatchObject({ enabled: false, validation: 'invalid' });
    expect(() => registry.setEnabled('openai', 'my-model-x', true)).toThrow(/failed validation/);
  });

  it('refuses capabilities the provider cannot serve', async () => {
    const { registry } = setup();
    await expect(
      registry.addCustom({ providerId: 'anthropic', modelId: 'claude-x', capabilities: ['image-generation'] }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' });
    await registry.addCustom({ providerId: 'openai', modelId: 'gpt-text-x', capabilities: ['text'] });
    expect(() => registry.setCapabilities('openai', 'gpt-text-x', ['vision'])).toThrow(
      expect.objectContaining({ code: 'CAPABILITY_UNSUPPORTED' }),
    );
  });

  it('only allows enabled models with the capability as default', async () => {
    const { registry } = setup();
    await registry.addCustom({ providerId: 'openai', modelId: 'gpt-image-x', capabilities: ['image-generation'] });
    expect(() => registry.setDefault('image-generation', 'openai', 'gpt-image-x')).toThrow(/disabled/);
    registry.setEnabled('openai', 'gpt-image-x', true);
    expect(() => registry.setDefault('text', 'openai', 'gpt-image-x')).toThrow(
      expect.objectContaining({ code: 'CAPABILITY_UNSUPPORTED' }),
    );
    registry.setDefault('image-generation', 'openai', 'gpt-image-x');
    expect(registry.defaultsFor('openai', 'gpt-image-x')).toEqual(['image-generation']);
    registry.setCapabilities('openai', 'gpt-image-x', ['text']);
    expect(registry.defaultsFor('openai', 'gpt-image-x')).toEqual([]);
  });
});

describe('ModelRouter', () => {
  async function configured() {
    const s = setup();
    await s.registry.addCustom({ providerId: 'anthropic', modelId: 'claude-x', capabilities: ['text', 'code-review'], enable: true });
    await s.registry.addCustom({ providerId: 'openai', modelId: 'gpt-text-x', capabilities: ['text'], enable: true });
    await s.registry.addCustom({ providerId: 'openai', modelId: 'gpt-image-x', capabilities: ['image-generation'], enable: true });
    s.registry.setDefault('text', 'openai', 'gpt-text-x');
    s.registry.setDefault('text', 'anthropic', 'claude-x', 'anthropic');
    s.providers.update('openai', { credentialRef: 'provider:openai' });
    s.providers.update('anthropic', { credentialRef: 'provider:anthropic' });
    return s;
  }

  it('fails clearly with an empty registry', () => {
    const { router } = setup();
    expect(() => router.resolve({ capability: 'text' })).toThrow(expect.objectContaining({ code: 'MODEL_UNAVAILABLE' }));
  });

  it('uses the requested model, else the provider default, else the global default', async () => {
    const { router } = await configured();
    expect(router.resolve({ capability: 'text', model: 'claude-x' }).model.modelId).toBe('claude-x');
    expect(router.resolve({ capability: 'text', provider: 'anthropic' }).model.modelId).toBe('claude-x');
    expect(router.resolve({ capability: 'text' }).model.modelId).toBe('gpt-text-x');
  });

  it('rejects a disabled model without falling back', async () => {
    const { router, registry } = await configured();
    registry.setEnabled('openai', 'gpt-text-x', false);
    expect(() => router.resolve({ capability: 'text', model: 'gpt-text-x' })).toThrow(
      expect.objectContaining({ code: 'MODEL_UNAVAILABLE' }),
    );
    expect(() => router.resolve({ capability: 'text' })).toThrow(expect.objectContaining({ code: 'MODEL_UNAVAILABLE' }));
  });

  it('rejects capability mismatch', async () => {
    const { router } = await configured();
    expect(() => router.resolveImage({ model: 'gpt-text-x' })).toThrow(
      expect.objectContaining({ code: 'CAPABILITY_UNSUPPORTED' }),
    );
  });

  it('rejects provider/model mismatch', async () => {
    const { router } = await configured();
    expect(() => router.resolve({ capability: 'text', provider: 'anthropic', model: 'gpt-text-x' })).toThrow(
      expect.objectContaining({ code: 'MODEL_UNAVAILABLE' }),
    );
  });

  it('rejects a provider without credentials', async () => {
    const { router, providers } = await configured();
    providers.update('anthropic', { credentialRef: null });
    expect(() => router.resolve({ capability: 'code-review', model: 'claude-x' })).toThrow(
      expect.objectContaining({ code: 'PROVIDER_AUTH_FAILED' }),
    );
  });

  it('returns typed generators', async () => {
    const { router, adapters } = await configured();
    expect(router.resolveText({ capability: 'text', provider: 'anthropic' }).generator).toBe(adapters.anthropic.text);
    expect(router.resolveImage({ model: 'gpt-image-x' }).generator).toBe(adapters.openai.image);
  });
});
