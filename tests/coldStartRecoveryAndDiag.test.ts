// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@modelcontextprotocol/ext-apps';
import { createHostConnector } from '../src/ui/hostConnector.js';
import { AdaptiveEditorTransport } from '../src/ui/transport.js';
import { DocumentStore } from '../src/server/documentStore.js';

describe('Cold-start host handshake timeout, WS recovery, and startup diagnostics', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('bounds initial host connect timeout and recovers automatically in background', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const seenTimeouts: Array<number | undefined> = [];
    const mockApp = {
      connect: vi.fn(async (_transport?: unknown, opts?: { timeout?: number }) => {
        calls += 1;
        seenTimeouts.push(opts?.timeout);
        if (calls === 1) {
          throw new Error('Request timed out');
        }
      }),
    };

    const onRecovered = vi.fn();
    const connector = createHostConnector(mockApp, {
      initialTimeoutMs: 2200,
      retryTimeoutMs: 3000,
      retryDelaysMs: [600, 1500],
      isEmbedded: true,
    });
    connector.subscribeConnected(onRecovered);

    const firstOk = await connector.connectInitial();
    expect(firstOk).toBe(false);
    expect(connector.isConnected()).toBe(false);
    expect(seenTimeouts[0]).toBe(2200);
    expect(onRecovered).not.toHaveBeenCalled();

    // Background retry fires after 600ms and succeeds
    await vi.advanceTimersByTimeAsync(650);
    expect(connector.isConnected()).toBe(true);
    expect(seenTimeouts[1]).toBe(3000);
    expect(onRecovered).toHaveBeenCalledTimes(1);

    const diag = connector.getDiagnostics();
    expect(diag.hostConnectOk).toBe(true);
    expect(diag.hostConnectAttempts).toBe(2);
    expect(diag.hostConnectRecoveredLater).toBe(true);
    expect(diag.hostConnectError).toBeNull();

    connector.dispose();
  });

  it('does not schedule background retries when running standalone outside iframe', async () => {
    vi.useFakeTimers();
    const mockApp = {
      connect: vi.fn(async () => {
        throw new Error('Standalone preview');
      }),
    };

    const connector = createHostConnector(mockApp, {
      initialTimeoutMs: 1000,
      retryDelaysMs: [200, 500],
      isEmbedded: false,
    });

    const firstOk = await connector.connectInitial();
    expect(firstOk).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(mockApp.connect).toHaveBeenCalledTimes(1);
    connector.dispose();
  });

  it('schedules WS reconnect after initial WS failure and skips uninitialized host RPC errors', async () => {
    vi.useFakeTimers();

    class MockWebSocket {
      static OPEN = 1;
      static instances: MockWebSocket[] = [];
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((evt: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      sent: string[] = [];

      constructor(public url: string) {
        MockWebSocket.instances.push(this);
        const idx = MockWebSocket.instances.length;
        // 1st attempt fails immediately; 2nd attempt succeeds with auth_ok
        setTimeout(() => {
          if (idx === 1) {
            this.onerror?.();
            this.onclose?.();
          } else {
            this.readyState = MockWebSocket.OPEN;
            this.onopen?.();
            this.onmessage?.({
              data: JSON.stringify({ type: 'auth_ok', sessionId: 'default' }),
            });
          }
        }, 10);
      }

      send(data: string) {
        this.sent.push(data);
      }

      close() {
        this.readyState = 3;
      }
    }

    vi.stubGlobal('WebSocket', MockWebSocket);

    const callServerTool = vi.fn(async () => ({
      structuredContent: undefined,
      isError: false,
    }));
    const mockApp = { callServerTool } as unknown as App;
    const onError = vi.fn();
    const kinds: string[] = [];

    const transport = new AdaptiveEditorTransport(
      mockApp,
      { wsPort: 19999, wsToken: 'tok_test', defaultSessionId: 'default' },
      'default',
      {
        onSnapshot: vi.fn(),
        onTransportKind: (k) => kinds.push(k),
        onError,
      },
      { isHostConnected: () => false }
    );

    const startPromise = transport.start();
    await vi.advanceTimersByTimeAsync(20);
    await startPromise;

    // Initial WS failed -> did NOT call uninitialized host RPC, did NOT emit spurious error
    expect(callServerTool).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(transport.getStartupTransportMeta().initialWsFailed).toBe(true);
    expect(kinds).toContain('rpc');

    // Background WS reconnect fires at 1500ms and recovers to 'ws'
    await vi.advanceTimersByTimeAsync(1600);
    expect(MockWebSocket.instances.length).toBe(2);
    expect(kinds[kinds.length - 1]).toBe('ws');

    transport.destroy();
  });

  it('passes bounded 8000ms timeout to fallback amark_app_state RPC when host is connected', async () => {
    const callServerTool = vi.fn(async () => ({
      structuredContent: undefined,
      isError: false,
    }));
    const mockApp = { callServerTool } as unknown as App;

    const transport = new AdaptiveEditorTransport(
      mockApp,
      {},
      'default',
      {
        onSnapshot: vi.fn(),
        onTransportKind: vi.fn(),
        onError: vi.fn(),
      },
      { isHostConnected: () => true }
    );

    await transport.fetchStateViaRpc();
    expect(callServerTool).toHaveBeenCalledWith(
      { name: 'amark_app_state', arguments: { sessionId: 'default' } },
      { timeout: 8000 }
    );
    transport.destroy();
  });

  it('persists rolling startup diagnostics (max 50 entries) to plugin dataDir', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-diag-'));
    const dataDir = path.join(tmpRoot, 'data');
    const wsDir = path.join(tmpRoot, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });

    const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
    try {
      for (let i = 0; i < 55; i++) {
        store.recordStartupDiagnostic({
          clientOs: 'win32',
          hostConnectMs: 2200 + i,
          hostConnectOk: false,
          hostConnectAttempts: 2,
          hostConnectRecoveredLater: true,
          hostConnectError: 'Request timed out',
          wsConnectMs: 120,
          initialWsFailed: false,
          firstSnapshotMs: 2400 + i,
          transportKind: 'ws',
          recordedAt: new Date(1700000000000 + i * 1000).toISOString(),
        });
      }

      const logPath = path.join(dataDir, 'startup-diag.jsonl');
      expect(fs.existsSync(logPath)).toBe(true);
      const lines = fs
        .readFileSync(logPath, 'utf8')
        .trim()
        .split('\n');
      expect(lines.length).toBe(50);
      const first = JSON.parse(lines[0]) as { hostConnectMs: number };
      const last = JSON.parse(lines[lines.length - 1]) as { hostConnectMs: number };
      expect(first.hostConnectMs).toBe(2205);
      expect(last.hostConnectMs).toBe(2254);
    } finally {
      store.closeWatchers();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
