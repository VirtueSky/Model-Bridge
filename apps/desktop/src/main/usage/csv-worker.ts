// worker_threads entry: formats and writes the usage CSV off the main event loop.
import { writeFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import type { UsageDailyRow } from '@modelbridge/core';
import { buildUsageCsv } from './csv.js';

interface Job {
  file: string;
  rows: UsageDailyRow[];
  clientNames: Record<string, string>;
}

const job = workerData as Job;
try {
  writeFileSync(job.file, buildUsageCsv(job.rows, job.clientNames), 'utf8');
  parentPort?.postMessage({ ok: true, rows: job.rows.length });
} catch (err) {
  parentPort?.postMessage({ ok: false, message: (err as Error).message });
}
