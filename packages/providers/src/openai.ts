import OpenAI from 'openai';
import {
  ModelBridgeError,
  type DiscoveredModel,
  type ImageRequest,
  type ImageResult,
  type NormalizedUsage,
  type ProviderAdapter,
  type TextRequest,
  type TextResult,
} from '@modelbridge/core';
import { SDK_TIMEOUT_MS, connectionCheck, guard, nonNegInt, requireKey, type AdapterOptions } from './shared.js';

const FORMAT_MIME: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

interface OpenAIUsageLike {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: object | null;
}

export function mapOpenAIUsage(usage: OpenAIUsageLike | null | undefined, imageCount: number | null = null): NormalizedUsage {
  if (!usage) return { inputTokens: null, outputTokens: null, cachedInputTokens: null, imageCount, source: 'unknown' };
  return {
    inputTokens: nonNegInt(usage.input_tokens),
    outputTokens: nonNegInt(usage.output_tokens),
    cachedInputTokens: nonNegInt((usage.input_tokens_details as { cached_tokens?: unknown } | null | undefined)?.cached_tokens),
    imageCount,
    source: 'provider',
  };
}

export function createOpenAIAdapter(opts: AdapterOptions): ProviderAdapter {
  const client = async () =>
    new OpenAI({
      apiKey: await requireKey('openai', opts.getApiKey),
      maxRetries: 0,
      timeout: SDK_TIMEOUT_MS,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
    });

  return {
    id: 'openai',

    testConnection: (signal) =>
      connectionCheck('openai', () => guard('openai', signal, async () => (await client()).models.list({ signal }))),

    async listModels(signal): Promise<DiscoveredModel[]> {
      return guard('openai', signal, async () => {
        const out: DiscoveredModel[] = [];
        for await (const m of (await client()).models.list({ signal })) {
          out.push({ modelId: m.id, displayName: null, capabilities: [] });
        }
        return out;
      });
    },

    async validateModel(modelId, signal): Promise<boolean> {
      try {
        await guard('openai', signal, async () => (await client()).models.retrieve(modelId, { signal }));
        return true;
      } catch (err) {
        if ((err as { status?: number }).status === 404) return false;
        throw err;
      }
    },

    text: {
      async generateText(req: TextRequest, signal: AbortSignal): Promise<TextResult> {
        return guard('openai', signal, async () => {
          const res = await (await client()).responses.create(
            {
              model: req.model,
              input: req.prompt,
              ...(req.system ? { instructions: req.system } : {}),
              ...(req.maxOutputTokens ? { max_output_tokens: req.maxOutputTokens } : {}),
              ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            },
            { signal },
          );
          const finish = res.status === 'incomplete' ? (res.incomplete_details?.reason ?? 'incomplete') : (res.status ?? null);
          return { text: res.output_text ?? '', finishReason: finish, usage: mapOpenAIUsage(res.usage) };
        });
      },
    },

    image: {
      async generateImage(req: ImageRequest, signal: AbortSignal): Promise<ImageResult> {
        return guard('openai', signal, async () => {
          const res = await (await client()).images.generate(
            {
              model: req.model,
              prompt: req.prompt,
              n: 1,
              ...(req.size ? { size: req.size } : {}),
              ...(req.quality ? { quality: req.quality as 'low' } : {}),
              ...(req.outputFormat ? { output_format: req.outputFormat } : {}),
            },
            { signal },
          );
          const format = res.output_format ?? req.outputFormat ?? 'png';
          const mimeType = FORMAT_MIME[format];
          if (!mimeType) {
            throw new ModelBridgeError('INVALID_INPUT', `The provider returned an unsupported image format: ${format}.`);
          }
          const images = (res.data ?? []).flatMap((d) =>
            d.b64_json ? [{ data: new Uint8Array(Buffer.from(d.b64_json, 'base64')), mimeType }] : [],
          );
          if (images.length === 0) {
            throw new ModelBridgeError('INTERNAL_ERROR', 'The OpenAI API returned no image data.');
          }
          return { images, usage: mapOpenAIUsage(res.usage, images.length) };
        });
      },
    },
  };
}
