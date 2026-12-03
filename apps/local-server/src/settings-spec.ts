// Settings keys shared by the CLI (`modelbridge config`) and the desktop app,
// so both validate exactly the same way.
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import type { Settings } from '@modelbridge/core';

/** A setting value failed validation; the message is user-facing. */
export class SettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingError';
  }
}

export interface SettingSpec {
  get(s: Settings): unknown;
  parse(v: string): Partial<Settings> | ((s: Settings) => Partial<Settings>);
  restart?: boolean;
  description: string;
}

export const intIn = (name: string, min: number, max: number) => (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new SettingError(`${name} must be an integer between ${min} and ${max}.`);
  return n;
};

export const SETTINGS: Record<string, SettingSpec> = {
  port: { get: (s) => s.port, parse: (v) => ({ port: intIn('port', 1024, 65535)(v) }), restart: true, description: 'HTTP port (loopback only)' },
  'output-dir': {
    get: (s) => s.outputDir,
    parse: (v) => {
      let real: string;
      try {
        real = realpathSync(v);
        if (!statSync(real).isDirectory()) throw new Error('not a directory');
        accessSync(real, constants.W_OK);
      } catch {
        throw new SettingError(`Output folder "${v}" does not exist or is not writable.`);
      }
      return { outputDir: real };
    },
    description: 'Folder where generated images are saved',
  },
  'max-concurrency': { get: (s) => s.maxConcurrency, parse: (v) => ({ maxConcurrency: intIn('max-concurrency', 1, 32)(v) }), description: 'Concurrent provider calls (all providers)' },
  'provider-concurrency': {
    get: (s) => s.perProviderConcurrency,
    parse: (v) => ({ perProviderConcurrency: intIn('provider-concurrency', 1, 32)(v) }),
    description: 'Concurrent calls per provider',
  },
  'queue-size': { get: (s) => s.queueSize, parse: (v) => ({ queueSize: intIn('queue-size', 0, 1000)(v) }), description: 'Max queued requests' },
  'timeout-text': {
    get: (s) => s.timeoutsMs.text / 1000,
    parse: (v) => (s) => ({ timeoutsMs: { ...s.timeoutsMs, text: intIn('timeout-text', 5, 3600)(v) * 1000 } }),
    description: 'generate_text timeout (seconds)',
  },
  'timeout-image': {
    get: (s) => s.timeoutsMs.image / 1000,
    parse: (v) => (s) => ({ timeoutsMs: { ...s.timeoutsMs, image: intIn('timeout-image', 5, 3600)(v) * 1000 } }),
    description: 'generate_image timeout (seconds)',
  },
  'timeout-review': {
    get: (s) => s.timeoutsMs.review / 1000,
    parse: (v) => (s) => ({ timeoutsMs: { ...s.timeoutsMs, review: intIn('timeout-review', 5, 3600)(v) * 1000 } }),
    description: 'review_code timeout (seconds)',
  },
  'rate-limit': { get: (s) => s.rateLimitPerMinute, parse: (v) => ({ rateLimitPerMinute: intIn('rate-limit', 1, 10_000)(v) }), description: 'Tool calls per minute per client' },
  'max-body-kb': { get: (s) => s.maxBodyBytes / 1024, parse: (v) => ({ maxBodyBytes: intIn('max-body-kb', 16, 102_400)(v) * 1024 }), description: 'Max HTTP request body (KiB)' },
  'inline-image-kb': {
    get: (s) => s.inlineImageMaxBytes / 1024,
    parse: (v) => ({ inlineImageMaxBytes: intIn('inline-image-kb', 0, 102_400)(v) * 1024 }),
    description: 'Max image size returned inline (KiB)',
  },
  'retention-days': {
    get: (s) => s.historyRetentionDays,
    parse: (v) => ({ historyRetentionDays: intIn('retention-days', 1, 3650)(v) }),
    description: 'Request history retention (days)',
  },
  'store-content': {
    get: (s) => s.storeContent,
    parse: (v) => {
      if (!/^(true|false)$/.test(v)) throw new SettingError('store-content must be true or false.');
      return { storeContent: v === 'true' };
    },
    description: 'Store prompts/responses in history (off by default)',
  },
};
