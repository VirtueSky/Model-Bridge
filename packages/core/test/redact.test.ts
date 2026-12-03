import { describe, expect, it } from 'vitest';
import { REDACTED, Redactor, maskSecret } from '../src/redact.js';

describe('Redactor', () => {
  const openaiKey = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWx1234';
  const anthropicKey = 'sk-ant-api03-ZyXwVuTsRqPoNm-9876';
  const mbToken = 'mb_q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6';

  it('redacts secret-shaped strings', () => {
    const r = new Redactor();
    const text = `openai=${openaiKey} anthropic=${anthropicKey} token=${mbToken}`;
    const out = r.redact(text);
    for (const s of [openaiKey, anthropicKey, mbToken]) expect(out).not.toContain(s);
    expect(out).toContain(REDACTED);
  });

  it('redacts Authorization headers but keeps the header name', () => {
    const r = new Redactor();
    expect(r.redact('Authorization: Bearer abcdefghijklmnop')).toBe(`Authorization: ${REDACTED}`);
    expect(r.redact('{"authorization":"Bearer xyz12345678"}')).not.toContain('xyz12345678');
  });

  it('redacts registered secrets that do not match any pattern', () => {
    const r = new Redactor();
    r.addSecret('custom-secret-value-42');
    expect(r.redact('error: key custom-secret-value-42 invalid')).toBe(`error: key ${REDACTED} invalid`);
  });

  it('deep-redacts objects and secret-named keys', () => {
    const r = new Redactor();
    const out = r.redactValue({ headers: { authorization: 'x', other: `k ${openaiKey}` }, list: [mbToken], n: 1 });
    expect(out).toEqual({ headers: { authorization: REDACTED, other: `k ${REDACTED}` }, list: [REDACTED], n: 1 });
  });

  it('leaves ordinary text untouched', () => {
    expect(new Redactor().redact('generate a neon sky background, task-list ok')).toBe(
      'generate a neon sky background, task-list ok',
    );
  });
});

describe('maskSecret', () => {
  it('shows prefix and last 4 characters only', () => {
    expect(maskSecret('sk-proj-AbCdEfGhIjKlMnOp1234')).toBe('sk-proj-…1234');
    expect(maskSecret('sk-ant-api03-xyzxyzxyz9876')).toBe('sk-ant-…9876');
    expect(maskSecret('short')).toBe('…');
  });
});
