#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DocumentStore } from './documentStore.js';
import { WsBridgeServer } from './wsBridge.js';
import { createAmarkMcpServer, loadHtmlFromDiskOrFallback } from './mcpServer.js';

interface CliOptions {
  dataDir: string;
  workspaceDir?: string;
  uiHtmlPath: string;
}

function parseCliArgs(argv: string[]): CliOptions {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  let dataDir = process.env.AMARK_DATA_DIR || path.join(os.tmpdir(), 'amark-data');
  let workspaceDir = process.env.AMARK_WORKSPACE || undefined;
  let uiHtmlPath = process.env.AMARK_UI_HTML || path.resolve(__dirname, '../ui/app.html');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith('--workspace=')) {
      workspaceDir = arg.slice('--workspace='.length);
    } else if (arg === '--workspace' && argv[i + 1]) {
      workspaceDir = argv[++i];
    } else if (arg.startsWith('--ui-html=')) {
      uiHtmlPath = arg.slice('--ui-html='.length);
    } else if (arg === '--ui-html' && argv[i + 1]) {
      uiHtmlPath = argv[++i];
    }
  }

  return { dataDir, workspaceDir, uiHtmlPath };
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  const store = new DocumentStore({
    dataDir: opts.dataDir,
    workspaceDir: opts.workspaceDir,
  });

  const uiDir = path.dirname(opts.uiHtmlPath);
  const wsBridge = new WsBridgeServer(store, { uiDir });
  const wsPort = await wsBridge.start();
  process.stderr.write(`[amark] WS bridge listening on ws://127.0.0.1:${wsPort}\n`);

  const mcpServer = createAmarkMcpServer({
    store,
    wsBridge,
    uiDir,
    resolveHtml: () => loadHtmlFromDiskOrFallback(opts.uiHtmlPath),
  });

  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
  store.startBackgroundUpdateCheck();

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    store.flushAllDirtyToDisk();
    await wsBridge.stop().catch(() => undefined);
    await mcpServer.close().catch(() => undefined);
    process.exit(0);
  };

  // Prevent orphan WS server processes when stdio pipe closes on Windows or macOS
  transport.onclose = () => void shutdown();
  process.stdin.on('end', () => void shutdown());
  process.stdin.on('close', () => void shutdown());
  process.on('exit', () => {
    store.flushAllDirtyToDisk();
  });
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  process.stderr.write(`[amark] Fatal startup error: ${String(err)}\n`);
  process.exit(1);
});
