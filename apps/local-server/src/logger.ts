import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { redactor } from '@modelbridge/core';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LoggerOptions {
  /** Directory for rotating log files; omit to log to stderr only. */
  dir?: string;
  level?: LogLevel;
  stderr?: boolean;
  maxBytes?: number;
  maxFiles?: number;
  fileName?: string;
}

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

function serializeError(err: unknown): unknown {
  if (err instanceof Error) {
    const e = err as Error & { code?: unknown; status?: unknown };
    return { name: e.name, message: e.message, ...(e.code ? { code: e.code } : {}), ...(e.status ? { status: e.status } : {}) };
  }
  return err;
}

/**
 * JSON-lines logger. Writes only to stderr (never stdout, which the stdio
 * bridge reserves for MCP) and to size-rotated files. Every record is
 * redacted before it is written.
 */
export function createLogger(opts: LoggerOptions = {}): Logger {
  const min = ORDER[opts.level ?? (process.env.MODELBRIDGE_LOG_LEVEL as LogLevel | undefined) ?? 'info'] ?? ORDER.info;
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
  const maxFiles = opts.maxFiles ?? 5;
  const file = opts.dir ? join(opts.dir, opts.fileName ?? 'modelbridge.log') : null;
  if (opts.dir) mkdirSync(opts.dir, { recursive: true });

  const rotate = () => {
    if (!file) return;
    try {
      if (statSync(file).size < maxBytes) return;
    } catch {
      return;
    }
    rmSync(`${file}.${maxFiles}`, { force: true });
    for (let i = maxFiles - 1; i >= 1; i--) {
      try {
        renameSync(`${file}.${i}`, `${file}.${i + 1}`);
      } catch {
        /* missing generation */
      }
    }
    renameSync(file, `${file}.1`);
  };

  const write = (level: LogLevel, msg: string, data?: Record<string, unknown>) => {
    if (ORDER[level] < min) return;
    const record: Record<string, unknown> = { time: new Date().toISOString(), level, msg };
    if (data) {
      for (const [k, v] of Object.entries(data)) record[k] = k === 'err' || k === 'error' ? serializeError(v) : v;
    }
    const line = `${JSON.stringify(redactor.redactValue(record))}\n`;
    if (opts.stderr ?? true) process.stderr.write(line);
    if (file) {
      try {
        rotate();
        appendFileSync(file, line);
      } catch {
        /* logging must never crash the server */
      }
    }
  };

  return {
    debug: (m, d) => write('debug', m, d),
    info: (m, d) => write('info', m, d),
    warn: (m, d) => write('warn', m, d),
    error: (m, d) => write('error', m, d),
  };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
