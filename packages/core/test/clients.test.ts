import { describe, expect, it } from 'vitest';
import { ClientService, generateToken, tokenVerifier } from '../src/services/clients.js';
import { allowedTools, assertToolAllowed } from '../src/services/permissions.js';
import { DEFAULT_SETTINGS, FREE_TOOLS, ModelBridgeError } from '../src/index.js';
import { FakeClock, MemClients, SeqIds } from './fakes.js';

const setup = () => {
  const repo = new MemClients();
  const clock = new FakeClock();
  return { repo, clock, svc: new ClientService(repo, new SeqIds(), clock) };
};

describe('tokens', () => {
  it('generates 256-bit base64url tokens with mb_ prefix', () => {
    const t = generateToken();
    expect(t).toMatch(/^mb_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(t.slice(3), 'base64url')).toHaveLength(32);
    expect(generateToken()).not.toBe(t);
  });
});

describe('ClientService', () => {
  it('creates a client with free tools by default and stores only the verifier', () => {
    const { svc, repo } = setup();
    const { client, token } = svc.create('claude-code');
    expect(client.permissions).toEqual([...FREE_TOOLS]);
    const stored = JSON.stringify([...repo.rows.values()]);
    expect(stored).not.toContain(token);
    expect(stored).toContain(tokenVerifier(token));
  });

  it('authenticates valid tokens, updates lastSeenAt and rejects bad ones', () => {
    const { svc, clock } = setup();
    const { token } = svc.create('codex');
    clock.advance(5000);
    const c = svc.authenticate(token);
    expect(c?.name).toBe('codex');
    expect(c?.lastSeenAt).toBe(clock.now().toISOString());
    expect(svc.authenticate('mb_' + 'A'.repeat(43))).toBeNull();
    expect(svc.authenticate('garbage')).toBeNull();
    expect(svc.authenticate(undefined)).toBeNull();
  });

  it('rotation invalidates the old token immediately', () => {
    const { svc } = setup();
    const { token: oldToken } = svc.create('codex');
    const { token: newToken } = svc.rotate('codex');
    expect(svc.authenticate(oldToken)).toBeNull();
    expect(svc.authenticate(newToken)?.name).toBe('codex');
  });

  it('revocation rejects the token from the next request on', () => {
    const { svc } = setup();
    const { token } = svc.create('codex');
    expect(svc.authenticate(token)).not.toBeNull();
    svc.revoke('codex');
    expect(svc.authenticate(token)).toBeNull();
  });

  it('validates names and prevents duplicates', () => {
    const { svc } = setup();
    svc.create('claude-code');
    expect(() => svc.create('claude-code')).toThrow(ModelBridgeError);
    expect(() => svc.create('bad name!')).toThrow(/Client name/);
  });

  it('grants and revokes tools', () => {
    const { svc } = setup();
    svc.create('codex');
    expect(svc.grant('codex', ['review_code']).permissions).toContain('review_code');
    expect(svc.revokeTools('codex', ['review_code']).permissions).not.toContain('review_code');
  });
});

describe('permission policy', () => {
  const settings = { ...DEFAULT_SETTINGS, disabledTools: [] };

  it('discovery reflects client grants', () => {
    expect(allowedTools({ permissions: ['list_available_models'] }, settings)).toEqual(['list_available_models']);
  });

  it('denies tools the client was not granted', () => {
    expect(() => assertToolAllowed({ name: 'codex', permissions: ['list_available_models'] }, 'generate_image', settings)).toThrow(
      expect.objectContaining({ code: 'PERMISSION_DENIED' }),
    );
  });

  it('denies globally disabled tools even when granted', () => {
    const s = { ...settings, disabledTools: ['review_code' as const] };
    expect(allowedTools({ permissions: ['review_code', 'get_artifact'] }, s)).toEqual(['get_artifact']);
    expect(() => assertToolAllowed({ name: 'x', permissions: ['review_code'] }, 'review_code', s)).toThrow(/disabled/);
  });

  it('denies unknown tool names', () => {
    expect(() => assertToolAllowed({ name: 'x', permissions: [] }, 'run_shell', settings)).toThrow(/Unknown tool/);
  });
});
