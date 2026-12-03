import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { UsageDailyRow } from '@modelbridge/core';
import { UserFacingError, type Handlers } from '../ipc/router.js';
import type { Services } from '../services.js';

/** Built worker entry (`out/main/csv-worker.js`); unpacked from asar in packaged builds. */
export function csvWorkerPath(appPath: string): string {
  return path.join(appPath.replace(/app\.asar$/, 'app.asar.unpacked'), 'out', 'main', 'csv-worker.js');
}

export function runCsvWorker(
  workerFile: string,
  file: string,
  rows: UsageDailyRow[],
  clientNames: Record<string, string>,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile, { workerData: { file, rows, clientNames } });
    worker.once('message', (m: { ok: boolean; rows?: number; message?: string }) => {
      if (m.ok) resolve(m.rows ?? 0);
      else
        reject(
          new UserFacingError(
            'EXPORT_FAILED',
            `Could not write the CSV file: ${m.message ?? 'unknown error'}`,
          ),
        );
    });
    worker.once('error', reject);
  });
}

export function createUsageExportHandler(s: Services, workerFile?: string): Handlers {
  return {
    'usage:exportCsv': async (q) => {
      const target = await s.shell.saveFile(`modelbridge-usage-${q.from}_${q.to}.csv`);
      if (!target) return { saved: false, rows: 0 };
      const rows = s.desktop.usage.rows({
        fromDay: q.from,
        toDay: q.to,
        ...(q.providerId ? { providerId: q.providerId } : {}),
        ...(q.modelId ? { modelId: q.modelId } : {}),
        ...(q.clientId ? { clientId: q.clientId } : {}),
      });
      const names = Object.fromEntries(s.ctx.clients.list().map((c) => [c.id, c.name]));
      const { app } = await import('electron');
      const count = await runCsvWorker(workerFile ?? csvWorkerPath(app.getAppPath()), target, rows, names);
      return { saved: true, rows: count };
    },
  };
}
