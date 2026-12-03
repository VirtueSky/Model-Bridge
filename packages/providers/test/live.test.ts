/**
 * Live smoke tests against the real provider APIs. SKIPPED by default.
 *
 *   MODELBRIDGE_LIVE_TESTS=1            enable free checks (test connection, list models)
 *   MODELBRIDGE_LIVE_PAID=1             additionally run one tiny billed text generation
 *   OPENAI_API_KEY / ANTHROPIC_API_KEY  keys (a provider without a key is skipped)
 *   MODELBRIDGE_LIVE_OPENAI_TEXT_MODEL / MODELBRIDGE_LIVE_ANTHROPIC_TEXT_MODEL  model ids for paid checks
 */
import { describe, expect, it } from 'vitest';
import { createAnthropicAdapter } from '../src/anthropic.js';
import { createOpenAIAdapter } from '../src/openai.js';

const live = process.env.MODELBRIDGE_LIVE_TESTS === '1';
const paid = live && process.env.MODELBRIDGE_LIVE_PAID === '1';

const providers = [
  {
    name: 'openai',
    key: process.env.OPENAI_API_KEY,
    model: process.env.MODELBRIDGE_LIVE_OPENAI_TEXT_MODEL,
    make: (key: string) => createOpenAIAdapter({ getApiKey: async () => key }),
  },
  {
    name: 'anthropic',
    key: process.env.ANTHROPIC_API_KEY,
    model: process.env.MODELBRIDGE_LIVE_ANTHROPIC_TEXT_MODEL,
    make: (key: string) => createAnthropicAdapter({ getApiKey: async () => key }),
  },
];

for (const p of providers) {
  describe.skipIf(!live || !p.key)(`live ${p.name} (free checks)`, () => {
    it('tests the connection and lists models', async () => {
      const a = p.make(p.key!);
      const signal = AbortSignal.timeout(30_000);
      expect(await a.testConnection(signal)).toMatchObject({ ok: true });
      expect((await a.listModels(signal)).length).toBeGreaterThan(0);
    });
  });

  describe.skipIf(!paid || !p.key || !p.model)(`live ${p.name} (billed)`, () => {
    it('generates a tiny text response', async () => {
      const r = await p.make(p.key!).text!.generateText(
        { model: p.model!, prompt: 'Reply with the single word: pong', maxOutputTokens: 16 },
        AbortSignal.timeout(60_000),
      );
      expect(r.text.length).toBeGreaterThan(0);
      expect(r.usage.source).toBe('provider');
    });
  });
}
