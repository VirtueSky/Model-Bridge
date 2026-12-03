import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  ProviderError,
  type ImageResult,
  type ProviderAdapter,
  type TextRequest,
  type TextResult,
  type ToolName,
} from '@modelbridge/core';
import { MemoryCredentialStore } from '@modelbridge/storage-local';
import type { Logger } from '../src/logger.js';
import { startServer, type RunningServer } from '../src/server.js';

export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
export const OPENAI_KEY = 'sk-proj-TESTKEY0123456789abcdefXYZ';

export interface FakeProviderControl {
  /** When set, text generation waits until aborted (simulates a slow provider). */
  slow: boolean;
  calls: TextRequest[];
  aborted: number;
  failWith: unknown;
}

export function fakeAdapters(control: FakeProviderControl): Record<'openai' | 'anthropic', ProviderAdapter> {
  const text = async (req: TextRequest, signal: AbortSignal): Promise<TextResult> => {
    control.calls.push(req);
    if (control.failWith) throw control.failWith;
    if (control.slow) {
      await new Promise<void>((_, reject) =>
        signal.addEventListener('abort', () => {
          control.aborted++;
          reject(new ProviderError({ provider: 'openai', kind: 'abort', message: 'aborted' }));
        }),
      );
    }
    return {
      text: `echo: ${req.prompt}`,
      finishReason: 'completed',
      usage: { inputTokens: 3, outputTokens: 4, cachedInputTokens: null, imageCount: null, source: 'provider' },
    };
  };
  const image = async (): Promise<ImageResult> => ({
    images: [{ data: PNG, mimeType: 'image/png' }],
    usage: { inputTokens: 5, outputTokens: 100, cachedInputTokens: null, imageCount: 1, source: 'provider' },
  });
  const base = {
    testConnection: async () => ({ ok: true, errorCode: null, message: 'ok' }),
    listModels: async () => [],
    validateModel: async () => true,
  };
  return {
    openai: { id: 'openai', ...base, text: { generateText: text }, image: { generateImage: image } },
    anthropic: { id: 'anthropic', ...base, text: { generateText: text } },
  };
}

export interface CapturingLogger extends Logger {
  lines: string[];
}

export function capturingLogger(): CapturingLogger {
  const lines: string[] = [];
  const push = (level: string) => (msg: string, data?: Record<string, unknown>) => {
    lines.push(JSON.stringify({ level, msg, ...data }));
  };
  return { lines, debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') };
}

export interface TestServer {
  srv: RunningServer;
  dir: string;
  outDir: string;
  control: FakeProviderControl;
  logger: CapturingLogger;
  token(name: string, tools?: ToolName[]): string;
  cleanup(): Promise<void>;
}

export const ALL_TOOLS: ToolName[] = [
  'list_available_models',
  'get_model_capabilities',
  'generate_text',
  'generate_image',
  'review_code',
  'get_artifact',
];

export async function bootServer(opts: { dir?: string; port?: number } = {}): Promise<TestServer> {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'mb-srv-'));
  const outDir = join(dir, 'out put');
  mkdirSync(outDir, { recursive: true });
  const control: FakeProviderControl = { slow: false, calls: [], aborted: 0, failWith: null };
  const logger = capturingLogger();
  const credentials = new MemoryCredentialStore();
  await credentials.set('openai', OPENAI_KEY);
  const srv = await startServer({
    dataDir: dir,
    port: opts.port ?? 0,
    credentials,
    adapters: fakeAdapters(control),
    logger,
  });
  const { app } = srv;
  await app.registry.addCustom({ providerId: 'openai', modelId: 'gpt-text-x', capabilities: ['text', 'code-review'], enable: true });
  await app.registry.addCustom({ providerId: 'openai', modelId: 'gpt-image-x', capabilities: ['image-generation'], enable: true });
  app.registry.setDefault('text', 'openai', 'gpt-text-x');
  app.registry.setDefault('code-review', 'openai', 'gpt-text-x');
  app.registry.setDefault('image-generation', 'openai', 'gpt-image-x');
  app.repos.providers.update('openai', { credentialRef: 'provider:openai' });
  app.repos.settings.update({ outputDir: outDir });
  return {
    srv,
    dir,
    outDir,
    control,
    logger,
    token: (name, tools = ALL_TOOLS) => app.clients.create(name, tools).token,
    async cleanup() {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export type Era = 'legacy' | 'modern';

export async function connect(url: string, token: string, era: Era = 'legacy'): Promise<Client> {
  const client = new Client(
    { name: 'test-client', version: '1.0.0' },
    era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : { versionNegotiation: { mode: 'legacy' } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  return client;
}

export function parseToolError(result: { content?: unknown; isError?: boolean }): { code: string; message: string; request_id: string | null } {
  const first = (result.content as { type: string; text?: string }[] | undefined)?.[0];
  return JSON.parse(first?.text ?? '{}');
}
