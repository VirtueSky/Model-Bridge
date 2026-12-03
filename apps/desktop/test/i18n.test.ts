// vi and en must define the same keys, and every key the renderer uses must exist (task 8.6).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { en } from '../src/renderer/src/i18n/en.js';
import { vi } from '../src/renderer/src/i18n/vi.js';

const keys = (o: object, prefix = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    typeof v === 'string' ? [`${prefix}${k}`] : keys(v as object, `${prefix}${k}.`),
  );

const SRC = fileURLToPath(new URL('../src/renderer/src', import.meta.url));
const files = (d: string): string[] =>
  readdirSync(d).flatMap((f) => {
    const p = path.join(d, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
  });

describe('i18n', () => {
  it('vi and en have the same keys', () => {
    expect(keys(en).sort()).toEqual(keys(vi).sort());
  });

  it('every literal t("…") key used by the renderer exists', () => {
    const all = new Set(keys(vi));
    const missing: string[] = [];
    for (const f of files(SRC)) {
      for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([a-zA-Z0-9_.-]+)'/g)) {
        const k = m[1]!;
        // Prefix keys used as objects (e.g. t('x', {returnObjects})) are rare; require a leaf or a branch.
        if (!all.has(k) && !keys(vi).some((x) => x.startsWith(`${k}.`))) missing.push(`${path.basename(f)}: ${k}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
