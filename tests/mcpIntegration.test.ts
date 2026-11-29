import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import WebSocket from 'ws';
import { DocumentStore } from '../src/server/documentStore.js';
import { WsBridgeServer } from '../src/server/wsBridge.js';
import { APP_MIME_TYPE, APP_URI, createAmarkMcpServer } from '../src/server/mcpServer.js';

const cleanupFns: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanupFns.splice(0).reverse()) {
    await fn();
  }
});

describe('Amark MCP + WS v0.3.0-beta.1 integration', () => {
  it('auto-aligns workspace via MCP listRoots(), supports workspace create_file, auto-save flush on WS close, and live sync', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-mcp-int-'));
    cleanupFns.push(() => fs.rmSync(root, { recursive: true, force: true }));

    const hostWs = path.join(root, 'antigravity-workspace');
    fs.mkdirSync(hostWs, { recursive: true });
    const initialNote = path.join(hostWs, 'existing.md');
    fs.writeFileSync(initialNote, '# Hello\n\nInitial body.\n', 'utf8');

    const store = new DocumentStore({
      dataDir: path.join(root, 'data'),
      autoSaveDelayMs: 5000,
    });
    const wsBridge = new WsBridgeServer(store);
    const port = await wsBridge.start();
    cleanupFns.push(() => wsBridge.stop());

    const server = createAmarkMcpServer({
      store,
      wsBridge,
      resolveHtml: () => '<!doctype html><html><head><title>Amark</title></head><body>ok</body></html>',
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: 'test-host', version: '1.0.0' },
      { capabilities: { roots: { listChanged: true } } }
    );
    client.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: [{ uri: pathToFileURL(hostWs).toString(), name: 'antigravity-workspace' }],
    }));

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanupFns.push(async () => {
      await client.close();
      await server.close();
    });

    await new Promise((r) => setTimeout(r, 40));

    // 1. Read UI resource and verify MIME + dynamic CSP + injected __AMARK_BOOT__
    const toolsList = await client.listTools();
    const editTool = toolsList.tools.find((t) => t.name === 'amark_edit') as
      | { _meta?: { ui?: unknown } }
      | undefined;
    // CRITICAL: amark_edit must NEVER carry `_meta.ui` so it never embeds a duplicate editor iframe inside the left chat stream!
    expect(editTool?._meta?.ui).toBeUndefined();

    const resList = await client.listResources();
    expect(resList.resources.some((r) => r.uri === APP_URI)).toBe(true);

    const uiRes = await client.readResource({ uri: APP_URI });
    const item = uiRes.contents[0] as {
      uri: string;
      mimeType?: string;
      text?: string;
      _meta?: { ui?: { csp?: { connectDomains?: string[] } } };
    };
    expect(item.mimeType).toBe(APP_MIME_TYPE);
    expect(item._meta?.ui?.csp?.connectDomains).toContain(`ws://127.0.0.1:${port}`);
    expect(item.text).toContain(`"wsPort":${port}`);
    expect(item.text).toContain('__AMARK_BOOT__');

    // 2. Call amark_open with {} -> opens workspace home aligned to hostWs
    const openHome = await client.callTool({ name: 'amark_open', arguments: {} });
    expect(openHome.isError).toBeFalsy();
    const homeSc = openHome.structuredContent as {
      hasActiveDocument: boolean;
      workspace: { workspaceRoot: string; parentDir: string | null };
    };
    expect(homeSc.hasActiveDocument).toBe(false);
    expect(homeSc.workspace.workspaceRoot).toBe(path.resolve(hostWs));
    expect(homeSc.workspace.parentDir).toBeNull();

    // 3. Create new document in workspace via app-only amark_app_workspace
    const createRes = await client.callTool({
      name: 'amark_app_workspace',
      arguments: { action: 'create_file', fileName: 'my-draft' },
    });
    expect(createRes.isError).toBeFalsy();
    const createdPath = path.join(path.resolve(hostWs), 'my-draft.md');
    expect(fs.existsSync(createdPath)).toBe(true);

    // 4. Connect real WebSocket client and receive live broadcast
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${wsBridge.getToken()}`);
    await new Promise<void>((resolve, reject) => {
      ws.on('message', (buf) => {
        const msg = JSON.parse(buf.toString()) as { type: string };
        if (msg.type === 'state') resolve();
      });
      ws.on('error', reject);
    });

    // 5. App-only sync bumps revision to rev-2, then closing WS immediately flushes to disk
    const syncRes = await client.callTool({
      name: 'amark_app_sync',
      arguments: {
        docId: store.getSnapshot().docId,
        content: '# My Draft\n\nFlushed when pane closed.\n',
        expectedRevision: 'rev-1',
      },
    });
    expect(syncRes.isError).toBeFalsy();

    ws.close();
    await new Promise((r) => setTimeout(r, 40));
    expect(fs.readFileSync(createdPath, 'utf8')).toBe('# My Draft\n\nFlushed when pane closed.\n');

    // 6. Model edit with cjk_format action works cleanly
    const cjkRes = await client.callTool({
      name: 'amark_edit',
      arguments: {
        action: 'cjk_format',
        expected_revision: 'rev-2',
        delivery: 'propose',
        summary: 'Amark CJK typography pass',
      },
    });
    expect(cjkRes.isError).toBeFalsy();

    // 7. Model edit with stale rev-1 fails with STALE_REVISION
    const staleEdit = await client.callTool({
      name: 'amark_edit',
      arguments: {
        action: 'write',
        expected_revision: 'rev-1',
        content: 'stale',
      },
    });
    expect(staleEdit.isError).toBe(true);
    expect((staleEdit.structuredContent as { code?: string })?.code).toBe('STALE_REVISION');
  });
});
