import 'dotenv/config';
if (process.argv.includes('--prod')) {
  process.env.NODE_ENV = 'production';
}
import express from 'express';
import path from 'path';
import { seedDatabaseIfEmpty } from './server/db/seed';
import { apiRouter } from './server/index';
import {
  expressErrorHandler,
  expressRequestLogger,
  getArtifactsBaseDir,
  getInstallVerifyReport,
  serverLog,
} from './server/logger';
import {
  cleanupStaleRunningBuilds,
  getLocalToolchainStatus,
} from './server/toolchain/realToolchainRunner';
import fs from 'fs';

async function startServer() {
  await seedDatabaseIfEmpty();
  cleanupStaleRunningBuilds();

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '10mb' }));
  app.use(expressRequestLogger);
  app.use('/api', apiRouter);
  app.use(expressErrorHandler);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const artifactsDir = getArtifactsBaseDir();
  let artifactsWritable = true;
  try {
    fs.mkdirSync(artifactsDir, { recursive: true });
    fs.accessSync(artifactsDir, fs.constants.W_OK);
  } catch {
    artifactsWritable = false;
  }

  const tc = getLocalToolchainStatus();
  const installReport = getInstallVerifyReport();
  serverLog('INFO', 'STARTUP', `ZYNQ Programmable Studio listening on http://0.0.0.0:${PORT}`, {
    platform: `${process.platform}-${process.arch}`,
    node: process.version,
    mode: process.env.NODE_ENV || 'development',
    artifactsDir,
    artifactsWritable,
    installVerified: Boolean(installReport),
    vivado: tc.tools.vivado.path || 'missing',
    xsct: tc.tools.xsct.path || 'missing',
    hwServer: tc.tools.hwServer.path || 'missing',
    bootgen: tc.tools.bootgen.path || 'missing',
    armGcc: tc.tools.armGcc.path || 'missing',
  });

  if (!artifactsWritable) {
    serverLog('ERROR', 'WORKSPACE', `Artifacts directory is not writable: ${artifactsDir}`);
  }
  for (const warn of tc.warnings || []) {
    serverLog('WARN', 'TOOLCHAIN', warn);
  }

  const server = app.listen(PORT, '0.0.0.0');

  const shutdown = (sig: string) => {
    serverLog('INFO', 'SHUTDOWN', `Received ${sig}, closing HTTP server cleanly.`);
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  serverLog('ERROR', 'PROCESS', `Unhandled Promise Rejection: ${String(reason)}`);
});
process.on('uncaughtException', (err) => {
  serverLog('ERROR', 'PROCESS', `Uncaught Exception: ${err.message}`, {
    stack: err.stack?.split('\n').slice(0, 4).join(' | '),
  });
});

startServer().catch((err) => {
  serverLog('ERROR', 'STARTUP', `Failed to start ZYNQ Programmable Studio server: ${(err as Error).message}`);
  process.exit(1);
});

