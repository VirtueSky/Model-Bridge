// Serves artifact previews for `mb-artifact://artifact/<id>` (design D5).
// Looks the id up in metadata, reads through the artifact store (realpath
// containment inside the output folder) and never exposes a filesystem path.
import type { AppContext } from '@modelbridge/local-server';

export interface ArtifactResponse {
  status: number;
  body: Uint8Array | string;
  headers: Record<string, string>;
}

const PREVIEWABLE = /^image\/(png|jpeg|webp|gif)$/;

const fail = (status: number, message: string): ArtifactResponse => ({
  status,
  body: message,
  headers: {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  },
});

export function parseArtifactUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'mb-artifact:' || url.host !== 'artifact') return null;
    const id = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export async function serveArtifact(
  ctx: Pick<AppContext, 'repos' | 'files'>,
  rawUrl: string,
): Promise<ArtifactResponse> {
  const id = parseArtifactUrl(rawUrl);
  if (!id) return fail(400, 'Invalid artifact URL.');
  const artifact = ctx.repos.artifacts.get(id);
  if (!artifact) return fail(404, 'Artifact not found.');
  if (!PREVIEWABLE.test(artifact.mimeType)) return fail(415, 'This artifact cannot be previewed.');
  const outputDir = ctx.repos.settings.get().outputDir;
  if (!outputDir) return fail(404, 'Artifact not available.');
  try {
    const bytes = await ctx.files.read(outputDir, artifact.relativePath);
    return {
      status: 200,
      body: bytes,
      headers: {
        'content-type': artifact.mimeType,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'",
      },
    };
  } catch {
    // Missing file, symlink escaping the folder, … — same generic answer, no path.
    return fail(404, 'Artifact not available.');
  }
}
