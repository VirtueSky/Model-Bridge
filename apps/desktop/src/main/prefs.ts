// Desktop-only preferences (theme, background mode, …) in <dataDir>/desktop.json.
// Server settings stay in the shared database so the CLI sees them too.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { prefsView, type Prefs } from '../shared/ipc.js';

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  language: 'vi',
  launchAtLogin: false,
  backgroundMode: true,
  autoStartServer: true,
  wizardCompleted: false,
  firstCloseNoticeShown: false,
  autoCheckUpdates: true,
  skippedUpdateVersion: null,
};

export class PrefsStore {
  private value: Prefs;
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'desktop.json');
    this.value = this.load();
  }

  private load(): Prefs {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      // Keep valid keys, fall back to defaults for anything missing or invalid.
      const merged: Record<string, unknown> = { ...DEFAULT_PREFS };
      for (const [k, v] of Object.entries(raw)) {
        const field = prefsView.shape[k as keyof Prefs];
        if (field?.safeParse(v).success) merged[k] = v;
      }
      return prefsView.parse(merged);
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  get(): Prefs {
    return { ...this.value };
  }

  set(patch: Partial<Prefs>): Prefs {
    this.value = prefsView.parse({ ...this.value, ...patch });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.value, null, 2));
    renameSync(tmp, this.file);
    return this.get();
  }
}
