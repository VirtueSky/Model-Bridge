#!/usr/bin/env node
// Starts a ModelBridge server with MOCK providers (no network, no API cost) for
// manual testing with MCP Inspector or real clients. Uses a throwaway data dir.
//
//   pnpm build && node scripts/mock-server.mjs [port]
//
// Prints a full-access token. Never use this with real API keys.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../apps/local-server/dist/index.js';
import { MemoryCredentialStore } from '../packages/storage-local/dist/index.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const usage = { inputTokens: 5, outputTokens: 7, cachedInputTokens: null, imageCount: null, source: 'provider' };
const base = {
  testConnection: async () => ({ ok: true, errorCode: null, message: 'mock' }),
  listModels: async () => [],
  validateModel: async () => true,
};
const text = {
  generateText: async (req) => ({ text: `[mock ${req.model}] ${req.prompt.slice(0, 200)}`, finishReason: 'completed', usage }),
};
const adapters = {
  openai: {
    id: 'openai',
    ...base,
    text,
    image: { generateImage: async () => ({ images: [{ data: new Uint8Array(PNG), mimeType: 'image/png' }], usage: { ...usage, imageCount: 1 } }) },
  },
  anthropic: { id: 'anthropic', ...base, text },
};

const dir = mkdtempSync(join(tmpdir(), 'modelbridge-mock-'));
const outDir = join(dir, 'artifacts');
mkdirSync(outDir);
const credentials = new MemoryCredentialStore();
await credentials.set('openai', 'sk-mock-not-a-real-key-000000');
await credentials.set('anthropic', 'sk-ant-mock-not-a-real-key-0000');

const srv = await startServer({ dataDir: dir, port: Number(process.argv[2] ?? 17990), credentials, adapters });
const { app } = srv;
for (const [p, m, caps] of [
  ['openai', 'mock-gpt-text', ['text', 'code-review']],
  ['openai', 'gpt-image-mock', ['image-generation']],
  ['anthropic', 'mock-claude', ['text', 'code-review']],
]) {
  await app.registry.addCustom({ providerId: p, modelId: m, capabilities: caps, enable: true });
}
app.registry.setDefault('text', 'openai', 'mock-gpt-text');
app.registry.setDefault('image-generation', 'openai', 'gpt-image-mock');
app.registry.setDefault('code-review', 'anthropic', 'mock-claude');
app.registry.setDefault('text', 'anthropic', 'mock-claude', 'anthropic');
for (const p of ['openai', 'anthropic']) app.repos.providers.update(p, { credentialRef: `provider:${p}` });
app.repos.settings.update({ outputDir: outDir });
const { token } = app.clients.create('inspector', ['list_available_models', 'get_model_capabilities', 'generate_text', 'generate_image', 'review_code', 'get_artifact']);

process.stdout.write(`MOCK ModelBridge running at ${srv.url}\nData dir: ${dir}\nToken: ${token}\n`);
const stop = () => void srv.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
