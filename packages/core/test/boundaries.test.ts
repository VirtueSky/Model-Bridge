import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * packages/core must stay free of Electron, storage, filesystem, network/process
 * and provider/MCP SDK dependencies so it can be reused by the desktop app or a
 * future cloud runtime (design.md D2).
 */
const FORBIDDEN: RegExp[] = [
  /^electron$/,
  /^(node:)?sqlite$/,
  /^(node:)?fs(\/promises)?$/,
  /^(node:)?child_process$/,
  /^(node:)?https?$/,
  /^(node:)?net$/,
  /^openai(\/.*)?$/,
  /^@anthropic-ai\//,
  /^@modelcontextprotocol\//,
  /^@napi-rs\/keyring$/,
  /^@modelbridge\/(?!core$)/,
];

const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function listTs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return listTs(full);
    return full.endsWith('.ts') && !full.endsWith('.test.ts') ? [full] : [];
  });
}

export function findForbiddenImports(source: string): string[] {
  const hits: string[] = [];
  for (const m of source.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2] ?? '';
    if (FORBIDDEN.some((re) => re.test(spec))) hits.push(spec);
  }
  return hits;
}

describe('core dependency boundaries', () => {
  it('detects forbidden imports (self-check)', () => {
    expect(findForbiddenImports(`import { DatabaseSync } from 'node:sqlite';`)).toEqual(['node:sqlite']);
    expect(findForbiddenImports(`import fs from "node:fs";`)).toEqual(['node:fs']);
    expect(findForbiddenImports(`import type OpenAI from 'openai';`)).toEqual(['openai']);
    expect(findForbiddenImports(`const e = await import('electron');`)).toEqual(['electron']);
    expect(findForbiddenImports(`import { z } from 'zod/v4';\nimport { x } from './x.js';`)).toEqual([]);
  });

  it('packages/core/src has no forbidden imports', () => {
    const srcDir = fileURLToPath(new URL('../src', import.meta.url));
    const offenders = listTs(srcDir).flatMap((file) =>
      findForbiddenImports(readFileSync(file, 'utf8')).map((spec) => `${file}: ${spec}`),
    );
    expect(offenders).toEqual([]);
  });
});
