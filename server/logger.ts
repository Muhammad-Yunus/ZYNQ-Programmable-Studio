import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

const LOG_DIR = path.resolve(process.cwd(), 'data', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'backend.log');
const MAX_LOG_BYTES = 2 * 1024 * 1024; // 2 MB cap with automatic rotation

function ensureLogDir() {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.existsSync(LOG_FILE)) {
      const stat = fs.statSync(LOG_FILE);
      if (stat.size > MAX_LOG_BYTES) {
        const rotated = path.join(LOG_DIR, 'backend.prev.log');
        try {
          if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
          fs.renameSync(LOG_FILE, rotated);
        } catch {
          // ignore rotation race on Windows if file handle is busy
        }
      }
    }
  } catch {
    // ignore log dir setup failure
  }
}

export function getArtifactsBaseDir(): string {
  const custom = process.env.ARTIFACTS_DIR?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  return path.resolve(process.cwd(), 'data', 'artifacts');
}

export function getLogFilePath(): string {
  return LOG_FILE;
}

export function getInstallLogPath(): string {
  return path.join(LOG_DIR, 'install.log');
}

export function getRecentInstallLogs(limit = 120): string[] {
  try {
    const file = getInstallLogPath();
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    return lines.slice(-Math.max(1, Math.min(500, limit)));
  } catch {
    return [];
  }
}

export function getInstallVerifyReport(): Record<string, unknown> | null {
  try {
    const reportPath = path.join(LOG_DIR, 'install-verify.json');
    if (!fs.existsSync(reportPath)) return null;
    const raw = fs.readFileSync(reportPath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function serverLog(
  level: LogLevel,
  scope: string,
  message: string,
  meta?: Record<string, unknown>
) {
  const ts = new Date().toISOString();
  const metaStr = meta && Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
  const line = `[${ts}] [${level}] [${scope}] ${message}${metaStr}`;

  if (level === 'ERROR') {
    console.error(line);
  } else if (level === 'WARN') {
    console.warn(line);
  } else {
    console.log(line);
  }

  try {
    ensureLogDir();
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch {
    // never crash server if disk log append fails
  }
}

export function getRecentServerLogs(limit = 120): string[] {
  try {
    if (!fs.existsSync(LOG_FILE)) return [];
    const raw = fs.readFileSync(LOG_FILE, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    return lines.slice(-Math.max(1, Math.min(500, limit)));
  } catch {
    return [];
  }
}

let reqSeq = 1;

export function expressRequestLogger(req: Request, res: Response, next: NextFunction) {
  // Only trace API calls (skip noisy static/Vite asset requests)
  if (!req.path.startsWith('/api')) {
    next();
    return;
  }

  const traceId = `req-${reqSeq++}`;
  const startedAt = Date.now();
  (req as Request & { traceId?: string }).traceId = traceId;

  res.on('finish', () => {
    const ms = Date.now() - startedAt;
    const status = res.statusCode;
    // Skip routine health poll unless failing
    if (req.path === '/api/health' && status < 400) return;

    const level: LogLevel = status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO';
    serverLog(level, 'HTTP', `${req.method} ${req.originalUrl} -> ${status} (${ms}ms)`, {
      traceId,
    });
  });

  next();
}

export function expressErrorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
) {
  const traceId = (req as Request & { traceId?: string }).traceId || 'unknown';
  serverLog('ERROR', 'EXPRESS', `Unhandled route error on ${req.method} ${req.originalUrl}: ${err.message}`, {
    traceId,
    stack: err.stack?.split('\n').slice(0, 4).join(' | '),
  });
  if (res.headersSent) return;
  res.status(500).json({
    error: err.message || 'Internal server error',
    traceId,
  });
}
