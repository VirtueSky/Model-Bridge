import { describe, expect, it } from 'vitest';
import { testProviderBaseUrl } from '../src/context.js';

describe('testProviderBaseUrl (test-only provider endpoint override)', () => {
  it('accepts loopback http URLs only', () => {
    expect(testProviderBaseUrl('openai', { MODELBRIDGE_TEST_OPENAI_BASE_URL: 'http://127.0.0.1:5555/v1' })).toBe('http://127.0.0.1:5555/v1');
    expect(testProviderBaseUrl('anthropic', { MODELBRIDGE_TEST_ANTHROPIC_BASE_URL: 'http://localhost:5555' })).toBe('http://localhost:5555/');
  });
  it('ignores remote, https or malformed URLs', () => {
    expect(testProviderBaseUrl('openai', { MODELBRIDGE_TEST_OPENAI_BASE_URL: 'http://evil.example.com/v1' })).toBeUndefined();
    expect(testProviderBaseUrl('openai', { MODELBRIDGE_TEST_OPENAI_BASE_URL: 'https://127.0.0.1/v1' })).toBeUndefined();
    expect(testProviderBaseUrl('openai', { MODELBRIDGE_TEST_OPENAI_BASE_URL: 'not a url' })).toBeUndefined();
    expect(testProviderBaseUrl('openai', {})).toBeUndefined();
  });
});
