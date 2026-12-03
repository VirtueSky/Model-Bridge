// Electron security baseline (spec desktop-shell, design D5).
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, net, protocol, session, shell, type WebContents } from 'electron';
import { containedPath, isAllowedExternal } from './security-url.js';

export { containedPath, isAllowedExternal };

export const APP_ORIGIN = 'app://bundle';

export const PROD_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: mb-artifact:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

// Vite dev server needs inline preamble scripts and the HMR websocket.
const DEV_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: mb-artifact:",
  "font-src 'self' data:",
  "connect-src 'self' ws: http://localhost:*",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

/** Must run before `app.whenReady()`. */
export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    {
      scheme: 'mb-artifact',
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    },
  ]);
}

export function devRendererUrl(): string | null {
  return !app.isPackaged && process.env.ELECTRON_RENDERER_URL ? process.env.ELECTRON_RENDERER_URL : null;
}

export function rendererEntryUrl(): string {
  return devRendererUrl() ?? `${APP_ORIGIN}/index.html`;
}

/** Origins allowed to load in the window and to call IPC. */
export function isTrustedUrl(url: string | undefined): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  // Node reports origin "null" for custom schemes, so compare scheme + host.
  if (parsed.protocol === 'app:' && parsed.host === 'bundle') return true;
  const dev = devRendererUrl();
  return dev !== null && parsed.origin === new URL(dev).origin;
}

/** Serves the packaged renderer from `app://bundle/…` with a strict CSP. */
export function registerAppProtocol(rendererRoot: string): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'bundle') return new Response('Not found', { status: 404 });
    const file = containedPath(rendererRoot, url.pathname === '/' ? '/index.html' : url.pathname);
    if (!file) return new Response('Forbidden', { status: 403 });
    let res = await net.fetch(pathToFileURL(file).toString()).catch(() => null);
    if (!res || !res.ok) {
      // SPA fallback for client-side routes without a file extension.
      if (path.extname(file)) return new Response('Not found', { status: 404 });
      res = await net.fetch(pathToFileURL(path.join(rendererRoot, 'index.html')).toString());
    }
    const headers = new Headers(res.headers);
    headers.set('Content-Security-Policy', PROD_CSP);
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(res.body, { status: res.status, headers });
  });
}

/** Session-wide hardening: deny permissions, CSP for the dev server. */
export function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  if (devRendererUrl()) {
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [DEV_CSP] } });
    });
  }
}

export interface HardenOptions {
  log(message: string): void;
}

/** Blocks navigation away from the app and any new windows. */
export function hardenWebContents(wc: WebContents, opts: HardenOptions): void {
  const block = (event: { preventDefault(): void }, url: string) => {
    if (isTrustedUrl(url)) return;
    event.preventDefault();
    opts.log(`blocked navigation to ${url}`);
  };
  wc.on('will-navigate', block);
  wc.on('will-redirect', block);
  wc.on('will-frame-navigate', (event) => {
    if (!isTrustedUrl(event.url)) {
      event.preventDefault();
      opts.log(`blocked frame navigation to ${event.url}`);
    }
  });
  wc.on('will-attach-webview', (event) => event.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternal(url)) void shell.openExternal(url);
    else opts.log(`blocked window.open to ${url}`);
    return { action: 'deny' };
  });
}
