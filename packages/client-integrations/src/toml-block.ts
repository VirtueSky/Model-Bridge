// Text-level editing of the `[mcp_servers.modelbridge]` block in Codex's
// config.toml (design D7): everything outside the block is kept byte-for-byte.
// The file is parsed before and after; other content must be semantically
// identical, otherwise the edit is refused.
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import { IntegrationError, SERVER_NAME } from './types.js';

type Table = Record<string, unknown>;

/** Splits a TOML header key path, honouring quoted keys: mcp_servers."model.bridge".env */
export function parseHeaderPath(inner: string): string[] | null {
  const parts: string[] = [];
  let i = 0;
  const s = inner.trim();
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    let key: string;
    const q = s[i];
    if (q === '"' || q === "'") {
      const end = s.indexOf(q, i + 1);
      if (end < 0) return null;
      key = s.slice(i + 1, end);
      i = end + 1;
    } else {
      const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i));
      if (!m) return null;
      key = m[0];
      i += key.length;
    }
    parts.push(key);
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (i < s.length) {
      if (s[i] !== '.') return null;
      i++;
    }
  }
  return parts;
}

interface Line {
  text: string;
  /** Header key path when the line is a table header outside multi-line strings. */
  header: string[] | null;
}

function scan(text: string): { lines: Line[]; eol: string } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const raw = text.split(/\r?\n/);
  let inMulti: string | null = null;
  const lines = raw.map((t): Line => {
    let header: string[] | null = null;
    if (!inMulti) {
      const m =
        /^\s*\[(?!\[)\s*([^\]]+?)\s*\]\s*(#.*)?$/.exec(t) ?? /^\s*\[\[\s*([^\]]+?)\s*\]\]\s*(#.*)?$/.exec(t);
      if (m) header = parseHeaderPath(m[1]!);
    }
    // Track multi-line strings so a "[...]" line inside one is not taken as a header.
    for (const delim of ['"""', "'''"]) {
      let idx = t.indexOf(delim);
      while (idx >= 0) {
        if (inMulti === null) inMulti = delim;
        else if (inMulti === delim) inMulti = null;
        idx = t.indexOf(delim, idx + 3);
      }
    }
    return { text: t, header };
  });
  return { lines, eol };
}

const isOurs = (h: string[] | null) => h !== null && h[0] === 'mcp_servers' && h[1] === SERVER_NAME;

/** Line ranges [start, end) belonging to `[mcp_servers.modelbridge]` and its sub-tables. */
function ourRanges(lines: Line[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isOurs(lines[i]!.header)) continue;
    let end = i + 1;
    while (end < lines.length && lines[end]!.header === null) end++;
    // Leave trailing blank/comment lines to whatever follows.
    let trimmed = end;
    while (trimmed > i + 1 && /^\s*(#.*)?$/.test(lines[trimmed - 1]!.text)) trimmed--;
    ranges.push([i, trimmed]);
    i = end - 1;
  }
  return ranges;
}

export function parseToml(text: string, file: string | null = null): Table {
  try {
    return parse(text) as Table;
  } catch (err) {
    throw new IntegrationError(
      'CORRUPT_CONFIG',
      `The Codex configuration file is not valid TOML: ${(err as Error).message.split('\n')[0]}`,
      file,
    );
  }
}

function withoutOurs(doc: Table): Table {
  const copy = structuredClone(doc);
  const servers = copy.mcp_servers as Table | undefined;
  if (servers && typeof servers === 'object') {
    delete servers[SERVER_NAME];
    if (Object.keys(servers).length === 0) delete copy.mcp_servers;
  }
  return copy;
}

export function getOurEntry(text: string): Table | null {
  const doc = parseToml(text);
  const entry = (doc.mcp_servers as Table | undefined)?.[SERVER_NAME];
  return entry && typeof entry === 'object' ? (entry as Table) : null;
}

const tomlString = (s: string) => JSON.stringify(s);
const tomlKey = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));

export interface CodexEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
  toolTimeoutSec: number;
}

export function renderEntry(e: CodexEntry, eol = '\n'): string {
  const lines = [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${tomlString(e.command)}`,
    `args = [${e.args.map(tomlString).join(', ')}]`,
    `tool_timeout_sec = ${e.toolTimeoutSec}`,
  ];
  if (Object.keys(e.env).length) {
    lines.push('', `[mcp_servers.${SERVER_NAME}.env]`);
    for (const [k, v] of Object.entries(e.env)) lines.push(`${tomlKey(k)} = ${tomlString(v)}`);
  }
  return lines.join(eol);
}

/** Refuses layouts we cannot edit as a block (e.g. inline `modelbridge = { … }`). */
function assertEditable(text: string, lines: Line[], file: string | null): Table {
  const before = parseToml(text, file);
  const hasEntry = Boolean((before.mcp_servers as Table | undefined)?.[SERVER_NAME]);
  if (hasEntry && ourRanges(lines).length === 0) {
    throw new IntegrationError(
      'UNSUPPORTED',
      'The existing modelbridge entry uses a layout the app cannot edit safely (inline table). Edit it manually.',
      file,
    );
  }
  return before;
}

function verify(before: Table, afterText: string, file: string | null, expectEntry: boolean): void {
  const after = parseToml(afterText, file);
  if (!isDeepStrictEqual(withoutOurs(before), withoutOurs(after))) {
    throw new IntegrationError(
      'VERIFY_FAILED',
      'Refusing to write: the edit would change other settings.',
      file,
    );
  }
  const has = Boolean((after.mcp_servers as Table | undefined)?.[SERVER_NAME]);
  if (has !== expectEntry)
    throw new IntegrationError(
      'VERIFY_FAILED',
      'Refusing to write: the modelbridge entry did not come out as expected.',
      file,
    );
}

/** Inserts or replaces the modelbridge block; returns the new file text. */
export function upsertBlock(text: string, entry: CodexEntry, file: string | null = null): string {
  const { lines, eol } = scan(text);
  const before = assertEditable(text, lines, file);
  const ranges = ourRanges(lines);
  const block = renderEntry(entry, eol).split(eol);
  let out: string[];
  if (ranges.length) {
    const first = ranges[0]![0];
    out = [];
    for (let i = 0; i < lines.length; i++) {
      if (i === first) out.push(...block);
      if (ranges.some(([a, b]) => i >= a && i < b)) continue;
      out.push(lines[i]!.text);
    }
  } else {
    out = lines.map((l) => l.text);
    while (out.length && out.at(-1) === '') out.pop();
    if (out.length) out.push('');
    out.push(...block, '');
  }
  const result = out.join(eol);
  verify(before, result, file, true);
  return result;
}

/** Removes the modelbridge block (and its sub-tables); other bytes untouched. */
export function removeBlock(text: string, file: string | null = null): string {
  const { lines, eol } = scan(text);
  const before = assertEditable(text, lines, file);
  const ranges = ourRanges(lines);
  if (!ranges.length) return text;
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (ranges.some(([a, b]) => i >= a && i < b)) continue;
    kept.push(lines[i]!.text);
  }
  // Collapse the blank lines left where the block was.
  const out: string[] = [];
  for (const l of kept) if (!(l === '' && out.at(-1) === '')) out.push(l);
  const result = out.join(eol);
  verify(before, result, file, false);
  return result;
}

/** Sets `key = value` inside `[mcp_servers.modelbridge]` (used after `codex mcp add`). */
export function setBlockKey(text: string, key: string, value: number, file: string | null = null): string {
  const { lines, eol } = scan(text);
  const before = assertEditable(text, lines, file);
  const main = lines.findIndex((l) => isOurs(l.header) && l.header!.length === 2);
  if (main < 0)
    throw new IntegrationError('VERIFY_FAILED', 'The modelbridge entry was not found after adding it.', file);
  let end = main + 1;
  while (end < lines.length && lines[end]!.header === null) end++;
  const out = lines.map((l) => l.text);
  const re = new RegExp(`^\\s*${key}\\s*=`);
  const existing = out.slice(main + 1, end).findIndex((l) => re.test(l));
  if (existing >= 0) out[main + 1 + existing] = `${key} = ${value}`;
  else out.splice(main + 1, 0, `${key} = ${value}`);
  const result = out.join(eol);
  verify(before, result, file, true);
  return result;
}
