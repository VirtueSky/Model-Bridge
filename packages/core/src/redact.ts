export const REDACTED = '[REDACTED]';

const PATTERNS: RegExp[] = [
  // Authorization header values (keep the header name).
  /(authorization["']?\s*[:=]\s*["']?)(?:bearer\s+)?[^\s"',}]+/gi,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  // Anthropic, then OpenAI style keys (sk-ant-..., sk-proj-..., sk-...).
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  // ModelBridge local access tokens and control secrets.
  /\bmb_[A-Za-z0-9_-]{16,}/g,
  /\bmbc_[A-Za-z0-9_-]{16,}/g,
];

/**
 * Redacts known secrets and secret-shaped strings from text. Known secrets are
 * registered at runtime (e.g. loaded provider keys) so even keys that do not
 * match a pattern never reach logs or responses.
 */
export class Redactor {
  private readonly known = new Set<string>();

  addSecret(secret: string | null | undefined): void {
    if (secret && secret.length >= 8) this.known.add(secret);
  }

  removeSecret(secret: string): void {
    this.known.delete(secret);
  }

  redact(text: string): string {
    let out = text;
    for (const secret of this.known) out = out.split(secret).join(REDACTED);
    for (const re of PATTERNS) {
      out = out.replace(re, (match, prefix: unknown) =>
        typeof prefix === 'string' && match.startsWith(prefix) ? `${prefix}${REDACTED}` : REDACTED,
      );
    }
    return out;
  }

  /** Deep-redacts strings in a JSON-like value. Keys named like secrets are fully replaced. */
  redactValue<T>(value: T): T {
    return this.walk(value, 0) as T;
  }

  private walk(value: unknown, depth: number): unknown {
    if (depth > 20) return REDACTED;
    if (typeof value === 'string') return this.redact(value);
    if (Array.isArray(value)) return value.map((v) => this.walk(v, depth + 1));
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = SECRET_KEY.test(k) && v !== null && v !== undefined ? REDACTED : this.walk(v, depth + 1);
      }
      return out;
    }
    return value;
  }
}

const SECRET_KEY = /^(authorization|api[_-]?key|apikey|token|secret|password|x-api-key)$/i;

/** Process-wide redactor shared by logger, history and error output. */
export const redactor = new Redactor();

export function redact(text: string): string {
  return redactor.redact(text);
}

/** Masks a secret for display: short prefix + last 4 characters. */
export function maskSecret(secret: string): string {
  if (secret.length <= 8) return '…';
  const prefixMatch = /^(sk-ant-|sk-proj-|sk-|mb_)/.exec(secret);
  const prefix = prefixMatch ? prefixMatch[1] : secret.slice(0, 3);
  return `${prefix}…${secret.slice(-4)}`;
}
