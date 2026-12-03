import Anthropic from '@anthropic-ai/sdk';
import type { DiscoveredModel, NormalizedUsage, ProviderAdapter, TextRequest, TextResult } from '@modelbridge/core';
import { SDK_TIMEOUT_MS, connectionCheck, guard, nonNegInt, requireKey, type AdapterOptions } from './shared.js';

/** Default when the client does not pass max_output_tokens (Anthropic requires max_tokens; ADR 0002). */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 4096;

interface AnthropicUsageLike {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function mapAnthropicUsage(usage: AnthropicUsageLike | null | undefined): NormalizedUsage {
  if (!usage) return { inputTokens: null, outputTokens: null, cachedInputTokens: null, imageCount: null, source: 'unknown' };
  return {
    inputTokens: nonNegInt(usage.input_tokens),
    outputTokens: nonNegInt(usage.output_tokens),
    cachedInputTokens: nonNegInt(usage.cache_read_input_tokens),
    imageCount: null,
    source: 'provider',
  };
}

export function createAnthropicAdapter(opts: AdapterOptions): ProviderAdapter {
  const client = async () =>
    new Anthropic({
      apiKey: await requireKey('anthropic', opts.getApiKey),
      maxRetries: 0,
      timeout: SDK_TIMEOUT_MS,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
    });

  return {
    id: 'anthropic',

    testConnection: (signal) =>
      connectionCheck('anthropic', () =>
        guard('anthropic', signal, async () => (await client()).models.list({ limit: 1 }, { signal })),
      ),

    async listModels(signal): Promise<DiscoveredModel[]> {
      return guard('anthropic', signal, async () => {
        const out: DiscoveredModel[] = [];
        for await (const m of (await client()).models.list({}, { signal })) {
          const info = m as { id: string; display_name?: string | null; lifecycle?: string | null };
          // Models returned by the Anthropic Models API are Messages-API text models;
          // only active ones get the provider-verified text/code-review capabilities.
          const active = info.lifecycle === undefined || info.lifecycle === null || info.lifecycle === 'active';
          out.push({
            modelId: info.id,
            displayName: info.display_name ?? null,
            capabilities: active ? ['text', 'code-review'] : [],
          });
        }
        return out;
      });
    },

    async validateModel(modelId, signal): Promise<boolean> {
      try {
        await guard('anthropic', signal, async () => (await client()).models.retrieve(modelId, {}, { signal }));
        return true;
      } catch (err) {
        if ((err as { status?: number }).status === 404) return false;
        throw err;
      }
    },

    text: {
      async generateText(req: TextRequest, signal: AbortSignal): Promise<TextResult> {
        return guard('anthropic', signal, async () => {
          const res = await (await client()).messages.create(
            {
              model: req.model,
              max_tokens: req.maxOutputTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
              messages: [{ role: 'user', content: req.prompt }],
              ...(req.system ? { system: req.system } : {}),
              ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            },
            { signal },
          );
          const text = res.content
            .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text)
            .join('');
          return { text, finishReason: res.stop_reason ?? null, usage: mapAnthropicUsage(res.usage) };
        });
      },
    },
  };
}
