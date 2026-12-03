import { randomBytes } from 'node:crypto';
import { constants, promises as fsp } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ModelBridgeError, type ArtifactFileStore, type StoredArtifactFile } from '@modelbridge/core';

export const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

/** Checks magic bytes so stored files really are the declared image type. */
export function sniffImageMime(data: Uint8Array): string | null {
  const b = data;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a)
    return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  )
    return 'image/webp';
  return null;
}

const ioError = (message: string, cause?: unknown) => new ModelBridgeError('ARTIFACT_IO_ERROR', message, { cause });

const RELATIVE_PATH_RE = /^\d{4}-\d{2}-\d{2}\/art_[0-9A-Za-z]{10,40}\.(png|jpg|webp)$/;
const ID_RE = /^art_[0-9A-Za-z]{10,40}$/;

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export interface FsArtifactFileStoreOptions {
  now?: () => Date;
}

/**
 * Writes artifacts only inside the authorized output directory, using
 * canonical (realpath) containment checks, unique names and atomic writes.
 */
export class FsArtifactFileStore implements ArtifactFileStore {
  private readonly now: () => Date;

  constructor(opts: FsArtifactFileStoreOptions = {}) {
    this.now = opts.now ?? (() => new Date());
  }

  private async realRoot(outputDir: string): Promise<string> {
    try {
      const real = await fsp.realpath(outputDir);
      if (!(await fsp.stat(real)).isDirectory()) throw new Error('not a directory');
      return real;
    } catch (err) {
      throw ioError('The configured artifact output directory does not exist or is not accessible.', err);
    }
  }

  async checkWritable(outputDir: string): Promise<void> {
    const root = await this.realRoot(outputDir);
    try {
      await fsp.access(root, constants.W_OK);
    } catch (err) {
      throw ioError('The configured artifact output directory is not writable.', err);
    }
  }

  async write(
    outputDir: string,
    input: { id: string; data: Uint8Array; mimeType: string; maxBytes: number },
  ): Promise<StoredArtifactFile> {
    const { id, data, mimeType, maxBytes } = input;
    if (!ID_RE.test(id)) throw ioError('Invalid artifact id.');
    const ext = MIME_EXTENSIONS[mimeType];
    if (!ext) throw ioError(`Unsupported artifact type: ${mimeType}.`);
    if (data.byteLength === 0 || data.byteLength > maxBytes) {
      throw ioError(`Artifact size ${data.byteLength} bytes is outside the allowed range (max ${maxBytes}).`);
    }
    if (sniffImageMime(data) !== mimeType) throw ioError(`Provider returned data that is not a valid ${mimeType} image.`);

    const root = await this.realRoot(outputDir);
    const day = localDay(this.now());
    const dayDir = join(root, day);
    let realDayDir: string;
    try {
      await fsp.mkdir(dayDir, { recursive: true });
      realDayDir = await fsp.realpath(dayDir);
    } catch (err) {
      throw ioError('Could not create the artifact folder.', err);
    }
    if (!isInside(root, realDayDir) || relative(root, realDayDir) !== day) {
      throw ioError('Refusing to write outside the authorized output directory (symlink or junction detected).');
    }

    const finalPath = join(realDayDir, `${id}.${ext}`);
    const tmpPath = join(realDayDir, `.${id}.${randomBytes(4).toString('hex')}.tmp`);
    let handle: fsp.FileHandle | undefined;
    try {
      handle = await fsp.open(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o644);
      await handle.writeFile(data);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await this.commit(tmpPath, finalPath);
    } catch (err) {
      await handle?.close().catch(() => undefined);
      await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
      if (err instanceof ModelBridgeError) throw err;
      throw ioError('Writing the artifact file failed.', err);
    }
    return { relativePath: `${day}/${id}.${ext}`, absolutePath: finalPath, sizeBytes: data.byteLength };
  }

  /** Moves tmp → final without ever overwriting an existing file. */
  private async commit(tmpPath: string, finalPath: string): Promise<void> {
    try {
      await fsp.link(tmpPath, finalPath); // fails with EEXIST instead of overwriting
      await fsp.rm(tmpPath, { force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') throw ioError('An artifact with this name already exists; refusing to overwrite.', err);
      if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV' && code !== 'ENOSYS') throw err;
    }
    // Filesystems without hard links: check-then-rename (ids are unique, so races are not expected).
    const exists = await fsp.access(finalPath).then(
      () => true,
      () => false,
    );
    if (exists) throw ioError('An artifact with this name already exists; refusing to overwrite.');
    await fsp.rename(tmpPath, finalPath);
  }

  private async resolveExisting(outputDir: string, relativePath: string): Promise<string> {
    if (!RELATIVE_PATH_RE.test(relativePath)) throw ioError('Invalid artifact path.');
    const root = await this.realRoot(outputDir);
    const candidate = join(root, ...relativePath.split('/'));
    let real: string;
    try {
      real = await fsp.realpath(candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw ioError('The artifact file no longer exists (it may have been moved or deleted).', err);
      }
      throw ioError('The artifact file is not accessible.', err);
    }
    if (!isInside(root, real)) throw ioError('Refusing to read outside the authorized output directory.');
    return real;
  }

  /** Canonical path of an existing artifact, refusing anything outside `outputDir`. */
  realPath(outputDir: string, relativePath: string): Promise<string> {
    return this.resolveExisting(outputDir, relativePath);
  }

  async read(outputDir: string, relativePath: string): Promise<Uint8Array> {
    const real = await this.resolveExisting(outputDir, relativePath);
    try {
      return new Uint8Array(await fsp.readFile(real));
    } catch (err) {
      throw ioError('Reading the artifact file failed.', err);
    }
  }

  absolutePath(outputDir: string, relativePath: string): string {
    return join(outputDir, ...relativePath.split('/')).split('/').join(sep);
  }

  async remove(outputDir: string, relativePath: string): Promise<void> {
    try {
      const real = await this.resolveExisting(outputDir, relativePath);
      await fsp.rm(real, { force: true });
    } catch (err) {
      if (err instanceof ModelBridgeError && /no longer exists/.test(err.message)) return;
      throw err;
    }
  }
}
