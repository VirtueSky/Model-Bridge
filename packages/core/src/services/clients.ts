import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ModelBridgeError } from '../errors.js';
import type { ClientRepo, Clock, IdGenerator } from '../ports.js';
import { FREE_TOOLS, TOOL_NAMES, type ClientRecord, type ToolName } from '../types.js';

export const TOKEN_PREFIX = 'mb_';
const TOKEN_RE = /^mb_[A-Za-z0-9_-]{43}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 256-bit CSPRNG token, base64url encoded. */
export function generateToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

export function tokenVerifier(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function verifiersEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

export interface IssuedToken {
  client: ClientRecord;
  /** Shown to the user exactly once; never stored. */
  token: string;
}

export function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

/** Local client identities and Local Access Tokens (spec: client-access). */
export class ClientService {
  constructor(
    private readonly repo: ClientRepo,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  create(name: string, permissions: readonly ToolName[] = FREE_TOOLS): IssuedToken {
    if (!NAME_RE.test(name)) {
      throw new ModelBridgeError('INVALID_INPUT', 'Client name must be 1-64 characters: letters, digits, ".", "_" or "-".');
    }
    if (this.repo.getByName(name)) throw new ModelBridgeError('INVALID_INPUT', `A client named "${name}" already exists.`);
    const token = generateToken();
    const client: ClientRecord = {
      id: this.ids.clientId(),
      name,
      tokenPrefix: token.slice(0, 10),
      tokenVerifier: tokenVerifier(token),
      permissions: [...new Set(permissions)],
      createdAt: this.clock.now().toISOString(),
      lastSeenAt: null,
      tokenRotatedAt: null,
      revokedAt: null,
    };
    this.repo.insert(client);
    return { client, token };
  }

  require(nameOrId: string): ClientRecord {
    const c = this.repo.get(nameOrId) ?? this.repo.getByName(nameOrId);
    if (!c) throw new ModelBridgeError('INVALID_INPUT', `No client named "${nameOrId}".`);
    return c;
  }

  list(): ClientRecord[] {
    return this.repo.list();
  }

  /** Issues a new token; the previous one stops working immediately. */
  rotate(nameOrId: string): IssuedToken {
    const c = this.require(nameOrId);
    const token = generateToken();
    const client = this.repo.update(c.id, {
      tokenPrefix: token.slice(0, 10),
      tokenVerifier: tokenVerifier(token),
      tokenRotatedAt: this.clock.now().toISOString(),
      revokedAt: null,
    });
    return { client, token };
  }

  /** Revokes the client: its token is rejected from the next request on. */
  revoke(nameOrId: string): ClientRecord {
    const c = this.require(nameOrId);
    // Replace the verifier with an unguessable value so no token can match it.
    return this.repo.update(c.id, {
      revokedAt: this.clock.now().toISOString(),
      tokenVerifier: tokenVerifier(generateToken()),
    });
  }

  remove(nameOrId: string): void {
    this.repo.remove(this.require(nameOrId).id);
  }

  setPermissions(nameOrId: string, permissions: readonly ToolName[]): ClientRecord {
    const c = this.require(nameOrId);
    return this.repo.update(c.id, { permissions: [...new Set(permissions)] });
  }

  grant(nameOrId: string, tools: readonly ToolName[]): ClientRecord {
    const c = this.require(nameOrId);
    return this.setPermissions(c.id, [...c.permissions, ...tools]);
  }

  revokeTools(nameOrId: string, tools: readonly ToolName[]): ClientRecord {
    const c = this.require(nameOrId);
    return this.setPermissions(
      c.id,
      c.permissions.filter((t) => !tools.includes(t)),
    );
  }

  /**
   * Authenticates a bearer token. Returns the client or null. Updates
   * `lastSeenAt` on success. The verifier comparison is constant-time.
   */
  authenticate(token: string | null | undefined): ClientRecord | null {
    if (!token || !TOKEN_RE.test(token)) return null;
    const verifier = tokenVerifier(token);
    const c = this.repo.findByVerifier(verifier);
    if (!c || c.revokedAt || !verifiersEqual(c.tokenVerifier, verifier)) return null;
    return this.repo.update(c.id, { lastSeenAt: this.clock.now().toISOString() });
  }
}
