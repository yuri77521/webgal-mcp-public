#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { inspectConfig, loadConfig } from './config.js';
import { createServer } from './server.js';
import { AppError, publicError } from './errors.js';

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === 'playtest') {
    const { playtest } = await import('./playtest/cli.js');
    await playtest(args.slice(1));
    return;
  }
  if (args[0] === 'doctor') {
    const { doctor } = await import('./doctor.js');
    await doctor(args.slice(1));
    return;
  }
  if (args.length === 7 && args[0] === '--config' && args[2] === '--catalog-live2d') {
    const { exportLive2dCatalog } = await import('./live2d/catalog-export.js');
    await exportLive2dCatalog(await loadConfig(args[1]), args[3], args[4], args[5], args[6]);
    return;
  }
  if ((args.length !== 2 && args.length !== 4) || args[0] !== '--config' || (args.length === 4 && (args[2] !== '--state-root' || !args[3]))) throw new AppError('CONFIG_REQUIRED', 'Usage: webgal-mcp --config <local configuration file> [--state-root <private state directory outside projects>]');
  const { config, issues } = await inspectConfig(args[1], 'server');
  const handle = serveStdio(() => createServer(config, { stateRoot: args[3], issues }));
  let closed = false;
  const detachSignals = () => {
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
  };
  const shutdown = () => {
    if (closed) return;
    closed = true;
    detachSignals();
    const forceExit = setTimeout(() => process.exit(process.exitCode ?? 0), 3000);
    forceExit.unref();
    void handle.close().catch(() => {});
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.stdin.once('end', detachSignals);
  process.stdin.once('close', detachSignals);
}
main().catch(error => {
  process.stderr.write(`${JSON.stringify(publicError(error))}\n`);
  process.exitCode = 1;
});
