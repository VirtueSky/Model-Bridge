import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ModelBridgeError } from '@modelbridge/core';
import { FsArtifactFileStore, sniffImageMime } from '../src/artifact-files.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const WEBP = new Uint8Array([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP'), 1]);
const fixedNow = () => new Date(2026, 11, 3, 10, 0, 0);
const id = (n: number) => `art_01JTESTARTIFACT${String(n).padStart(6, '0')}`;

let base: string;
let out: string;
let store: FsArtifactFileStore;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'mb-art-'));
  out = join(base, 'Dự án', 'Ảnh game');
  mkdirSync(out, { recursive: true });
  store = new FsArtifactFileStore({ now: fixedNow });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const expectIoError = async (p: Promise<unknown>, msg?: RegExp) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ModelBridgeError);
  expect((err as ModelBridgeError).code).toBe('ARTIFACT_IO_ERROR');
  if (msg) expect((err as ModelBridgeError).message).toMatch(msg);
};

describe('sniffImageMime', () => {
  it('detects png, jpeg, webp and rejects others', () => {
    expect(sniffImageMime(PNG)).toBe('image/png');
    expect(sniffImageMime(JPEG)).toBe('image/jpeg');
    expect(sniffImageMime(WEBP)).toBe('image/webp');
    expect(sniffImageMime(new TextEncoder().encode('<svg></svg>'))).toBeNull();
  });
});

describe('FsArtifactFileStore', () => {
  it('writes and reads back in a Unicode + space directory', async () => {
    const stored = await store.write(out, { id: id(1), data: PNG, mimeType: 'image/png', maxBytes: 1000 });
    expect(stored.relativePath).toBe(`2026-12-03/${id(1)}.png`);
    expect(stored.absolutePath).toContain('Ảnh game');
    expect(Array.from(await store.read(out, stored.relativePath))).toEqual(Array.from(PNG));
    expect(readdirSync(join(out, '2026-12-03'))).toEqual([`${id(1)}.png`]); // no temp files left
  });

  it('handles concurrent writes without overwriting', async () => {
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => store.write(out, { id: id(n), data: JPEG, mimeType: 'image/jpeg', maxBytes: 1000 })),
    );
    expect(new Set(results.map((r) => r.absolutePath)).size).toBe(5);
    expect(readdirSync(join(out, '2026-12-03'))).toHaveLength(5);
  });

  it('refuses to overwrite an existing artifact and cleans up the temp file', async () => {
    await store.write(out, { id: id(1), data: PNG, mimeType: 'image/png', maxBytes: 1000 });
    await expectIoError(store.write(out, { id: id(1), data: PNG, mimeType: 'image/png', maxBytes: 1000 }), /overwrite/);
    expect(readdirSync(join(out, '2026-12-03'))).toEqual([`${id(1)}.png`]);
  });

  it('rejects content that does not match the declared type, and oversized data', async () => {
    await expectIoError(store.write(out, { id: id(1), data: JPEG, mimeType: 'image/png', maxBytes: 1000 }), /not a valid/);
    await expectIoError(store.write(out, { id: id(2), data: PNG, mimeType: 'image/png', maxBytes: 4 }), /size/);
    await expectIoError(store.write(out, { id: id(3), data: PNG, mimeType: 'image/svg+xml', maxBytes: 1000 }));
  });

  it('refuses to write through a junction/symlink that escapes the output directory', async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(out, '2026-12-03'), 'junction');
    await expectIoError(store.write(out, { id: id(1), data: PNG, mimeType: 'image/png', maxBytes: 1000 }), /outside/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('rejects traversal and arbitrary paths on read', async () => {
    await expectIoError(store.read(out, '../secret.png'), /Invalid artifact path/);
    await expectIoError(store.read(out, 'C:/Windows/win.ini'), /Invalid artifact path/);
    await expectIoError(store.read(out, `2026-12-03/../../${id(1)}.png`), /Invalid artifact path/);
  });

  it('reports a manually deleted file as ARTIFACT_IO_ERROR', async () => {
    const s = await store.write(out, { id: id(1), data: PNG, mimeType: 'image/png', maxBytes: 1000 });
    unlinkSync(s.absolutePath);
    await expectIoError(store.read(out, s.relativePath), /no longer exists/);
    await expect(store.remove(out, s.relativePath)).resolves.toBeUndefined();
  });

  it('fails clearly when the output directory does not exist', async () => {
    await expectIoError(
      store.write(join(base, 'missing'), { id: id(1), data: PNG, mimeType: 'image/png', maxBytes: 1000 }),
      /does not exist/,
    );
  });
});
