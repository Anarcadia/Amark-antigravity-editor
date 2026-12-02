// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@modelcontextprotocol/ext-apps';
import { createBootstrapBridge, type HostAppEventTarget } from '../src/ui/bootstrapBridge.js';
import { AdaptiveEditorTransport } from '../src/ui/transport.js';
import { AppRoot } from '../src/ui/App.js';
import { DocumentStore } from '../src/server/documentStore.js';
import { WsBridgeServer } from '../src/server/wsBridge.js';
import type { DocumentSnapshot } from '../src/shared/protocol.js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMockHostApp(): HostAppEventTarget & {
  emit: (type: string, payload: unknown) => void;
} {
  const map = new Map<string, Set<(payload: unknown) => void>>();
  return {
    addEventListener(type, listener) {
      let set = map.get(type);
      if (!set) {
        set = new Set();
        map.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      map.get(type)?.delete(listener);
    },
    emit(type, payload) {
      for (const fn of [...(map.get(type) ?? [])]) {
        fn(payload);
      }
    },
  };
}

describe('Windows Real-Machine Telemetry Regressions (First-Click Blank & OneDrive 3s Scan)', () => {
  const tempDirs: string[] = [];

  function mkTemp(prefix: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  }

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('never stamps stale previous conversation latestSessionId onto new toolinput launches across conversation switches', () => {
    const mockApp = createMockHostApp();
    const bridge = createBootstrapBridge();
    bridge.attach(mockApp);

    // 1. Previous conversation `73d38061` was active earlier
    mockApp.emit('toolresult', {
      structuredContent: {
        sessionId: '73d38061-old-conv',
        hasActiveDocument: false,
        workspace: {
          workspaceRoot: '/mock/swr_SisaModel',
          workspaceName: 'swr_SisaModel',
          currentDir: '/mock/swr_SisaModel',
          relativeDir: '/',
          parentDir: null,
          entries: [],
        },
      },
    });
    expect(bridge.getState().latestSessionId).toBe('73d38061-old-conv');

    // 2. User switches to new conversation `18c79c95` and clicks a newly AI-written `.md` file:
    //    `toolinput` arrives BEFORE `toolresult` (120ms OneDrive dir scan lag)
    mockApp.emit('toolinput', {
      arguments: {
        file: {
          name: '噪声彩图HUD与浮窗绘制机制.md',
          resourceUri: 'antigravity-file://uuid-hud/hud.md',
        },
      },
    });

    // Must NOT inherit stale `73d38061-old-conv`! `sessionId` stays `null` until `toolresult` arrives
    const midState = bridge.getState();
    expect(midState.pendingHostFile).toEqual({
      seq: 1,
      file: {
        name: '噪声彩图HUD与浮窗绘制机制.md',
        resourceUri: 'antigravity-file://uuid-hud/hud.md',
      },
      sessionId: null,
    });

    // 3. `toolresult` arrives 120ms later carrying authoritative `18c79c95-new-conv` -> coalesces into `seq: 1`!
    mockApp.emit('toolresult', {
      structuredContent: {
        sessionId: '18c79c95-new-conv',
        hasActiveDocument: false,
        workspace: {
          workspaceRoot: '/mock/WayneVault',
          workspaceName: 'WayneVault',
          currentDir: '/mock/WayneVault',
          relativeDir: '/',
          parentDir: null,
          entries: [],
        },
        hostFile: {
          name: '噪声彩图HUD与浮窗绘制机制.md',
          resourceUri: 'antigravity-file://uuid-hud/hud.md',
        },
      },
    });

    const resolvedState = bridge.getState();
    expect(resolvedState.latestSessionId).toBe('18c79c95-new-conv');
    expect(resolvedState.pendingHostFile).toEqual({
      seq: 1,
      file: {
        name: '噪声彩图HUD与浮窗绘制机制.md',
        resourceUri: 'antigravity-file://uuid-hud/hud.md',
      },
      sessionId: '18c79c95-new-conv',
    });
  });

  it('auto-rebinds a single reused side-pane WebSocket when a new conversation opens a document, without hijacking multi-window sessions', async () => {
    const root = mkTemp('amark-rebind-');
    const dataDir = path.join(root, 'data');
    const wsOld = path.join(root, 'swr_SisaModel');
    const wsNew = path.join(root, 'WayneVault');
    fs.mkdirSync(wsOld, { recursive: true });
    fs.mkdirSync(wsNew, { recursive: true });
    const newDocPath = path.join(wsNew, 'MFC暗色主题对话框实现技巧.md');
    fs.writeFileSync(newDocPath, '# MFC Dark Theme\n\nBody loaded on first click.\n', 'utf8');

    const store = new DocumentStore({ dataDir });
    store.recordConversationWorkspace('73d38061-old', wsOld);
    store.recordConversationWorkspace('9691d000-new', wsNew);

    const bridge = new WsBridgeServer(store);
    const port = await bridge.start();

    const receivedSnapshots: DocumentSnapshot[] = [];
    const dummyApp = {
      callServerTool: async () => ({ structuredContent: {} }),
    } as unknown as App;

    const client1 = new AdaptiveEditorTransport(
      dummyApp,
      { wsPort: port, wsToken: bridge.getToken() },
      '73d38061-old',
      {
        onSnapshot: (snap) => receivedSnapshots.push(snap),
        onTransportKind: () => {},
        onError: () => {},
      }
    );

    try {
      await client1.start();
      await new Promise((r) => setTimeout(r, 30));
      expect(client1.getSessionId()).toBe('73d38061-old');

      // Explicit open in `9691d000-new` while `client1` is the sole reused side-pane WS connection
      store.openFile(newDocPath, { sessionId: '9691d000-new', allowOutsideWorkspace: true });
      store.notifyExplicitSessionOpen('9691d000-new');
      await new Promise((r) => setTimeout(r, 40));

      expect(client1.getSessionId()).toBe('9691d000-new');
      const lastSnap = receivedSnapshots[receivedSnapshots.length - 1];
      expect(lastSnap.sessionId).toBe('9691d000-new');
      expect(lastSnap.hasActiveDocument).toBe(true);
      expect(lastSnap.title).toBe('MFC暗色主题对话框实现技巧.md');

      // Now connect a 2nd independent window client on `conv-win-2` -> multi-window guard must NOT hijack either!
      store.recordConversationWorkspace('conv-win-2', wsOld);
      store.recordConversationWorkspace('conv-win-3', wsNew);
      const client2 = new AdaptiveEditorTransport(
        dummyApp,
        { wsPort: port, wsToken: bridge.getToken() },
        'conv-win-2',
        {
          onSnapshot: () => {},
          onTransportKind: () => {},
          onError: () => {},
        }
      );
      await client2.start();
      await new Promise((r) => setTimeout(r, 30));

      store.openFile(newDocPath, { sessionId: 'conv-win-3', allowOutsideWorkspace: true });
      store.notifyExplicitSessionOpen('conv-win-3');
      await new Promise((r) => setTimeout(r, 40));

      expect(client1.getSessionId()).toBe('9691d000-new');
      expect(client2.getSessionId()).toBe('conv-win-2');
      client2.destroy();
    } finally {
      client1.destroy();
      await bridge.stop();
    }
  });

  it('bounds mountVirtualHostFile under fast sync budget, binds unique live-updated files (#2/#13), and persists host_* drafts', () => {
    const root = mkTemp('amark-fastmount-');
    const dataDir = path.join(root, 'data');
    const cppWorkspace = path.join(root, 'swr_SisaModel');
    const vaultWorkspace = path.join(root, 'WayneVault');
    fs.mkdirSync(path.join(vaultWorkspace, '临时'), { recursive: true });

    // Create 450 nested C++ directories to simulate large Windows repo
    for (let i = 0; i < 90; i++) {
      fs.mkdirSync(path.join(cppWorkspace, `mod_${i}`, 'src', 'detail', 'impl'), {
        recursive: true,
      });
    }

    const liveReportPath = path.join(
      vaultWorkspace,
      '临时',
      'Amark文档打开监控测试报告-2026-12-02.md'
    );
    fs.writeFileSync(
      liveReportPath,
      '# 监控报告\n\n第 1 次快照正文 + 监控脚本刚追加的一行新记录\n',
      'utf8'
    );
    fs.writeFileSync(path.join(vaultWorkspace, 'README.md'), '# Local Vault Readme\n', 'utf8');

    const store = new DocumentStore({ dataDir });
    store.recordConversationWorkspace('conv-vault', vaultWorkspace);
    store.recordConversationWorkspace('conv-cpp', cppWorkspace);

    // Case A (#2 reproduction): Host snapshot lags 1 write behind disk, unique specific filename in workspace
    const t0 = Date.now();
    const mountedLive = store.mountVirtualHostFile({
      sessionId: 'conv-vault',
      resourceUri: 'antigravity-file://ce7f4218/report.md',
      name: 'Amark文档打开监控测试报告-2026-12-02.md',
      content: '# 监控报告\n\n第 1 次快照正文\n',
    });
    const elapsedLive = Date.now() - t0;

    expect(elapsedLive).toBeLessThan(250);
    expect(mountedLive.docId.startsWith('doc_')).toBe(true);
    expect(mountedLive.filePath).toBe(path.resolve(liveReportPath));

    // Case B: Unmatched generic `README.md` across 450+ directories finishes within fast budget & persists host_* draft
    const t1 = Date.now();
    const mountedVirtual = store.mountVirtualHostFile({
      sessionId: 'conv-cpp',
      resourceUri: 'antigravity-file://external-readme/README.md',
      name: 'README.md',
      content: '# Completely Different External Readme\n',
    });
    const elapsedVirtual = Date.now() - t1;

    expect(elapsedVirtual).toBeLessThan(250);
    expect(mountedVirtual.docId.startsWith('host_')).toBe(true);
    expect(mountedVirtual.content).toContain('Completely Different External Readme');

    store.closeWatchers();
    // Flush scheduled draft persistence check
    expect(fs.existsSync(path.join(dataDir, 'focus', 'conv-cpp.json'))).toBe(true);
  });

  it('retries transient empty readServerResource on freshly written AI Markdown so 1st click renders body text', async () => {
    const tmp = mkTemp('amark-retry-ui-');
    const wsDir = path.join(tmp, 'WayneVault');
    fs.mkdirSync(wsDir, { recursive: true });
    const aiDocPath = path.join(wsDir, 'AI新写文档.md');
    const aiDocText = '# AI 新写标题\n\n第一次点击即可完整显示正文。';
    fs.writeFileSync(aiDocPath, aiDocText, 'utf8');

    const store = new DocumentStore({ dataDir: path.join(tmp, 'data') });
    store.recordConversationWorkspace('cid-ai', wsDir);
    const bridgeServer = new WsBridgeServer(store);
    const port = await bridgeServer.start();

    const hostEvents = createMockHostApp();
    const bootstrapBridge = createBootstrapBridge();
    bootstrapBridge.attach(hostEvents);

    let readAttempts = 0;
    const mockMcpApp = {
      addEventListener: hostEvents.addEventListener,
      removeEventListener: hostEvents.removeEventListener,
      getHostCapabilities: () => ({ message: true, updateModelContext: true }),
      getHostContext: () => ({}),
      readServerResource: vi.fn(async () => {
        readAttempts += 1;
        // 1st attempt returns empty string (simulating Windows/OneDrive write-flush lag)
        if (readAttempts === 1) {
          return { contents: [{ text: '' }] };
        }
        return { contents: [{ text: aiDocText }] };
      }),
      callServerTool: vi.fn(async () => ({ structuredContent: {} })),
      updateModelContext: vi.fn(async () => ({})),
      sendMessage: vi.fn(async () => ({})),
    } as unknown as App;

    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const reactRoot: Root = createRoot(hostEl);

    try {
      act(() => {
        reactRoot.render(
          React.createElement(AppRoot, {
            mcpApp: mockMcpApp,
            bootConfig: { wsPort: port, wsToken: bridgeServer.getToken() },
            bootstrapBridge,
            initialSnapshot: null,
            initialHostFile: null,
          })
        );
      });

      // Fire `toolinput` first, then `toolresult` 90ms later (exceeding old 50ms timer!)
      act(() => {
        hostEvents.emit('toolinput', {
          arguments: {
            file: {
              name: 'AI新写文档.md',
              resourceUri: 'antigravity-file://uuid-fresh/AI新写文档.md',
            },
          },
        });
      });

      await act(async () => {
        await new Promise((r) => setTimeout(r, 90));
        hostEvents.emit('toolresult', {
          structuredContent: {
            ...store.getSnapshot('cid-ai'),
            hostFile: {
              name: 'AI新写文档.md',
              resourceUri: 'antigravity-file://uuid-fresh/AI新写文档.md',
            },
          },
        });
        await new Promise((r) => setTimeout(r, 320));
      });

      expect(readAttempts).toBe(2);
      expect(hostEl.textContent).toContain('AI 新写标题');
      expect(hostEl.textContent).toContain('第一次点击即可完整显示正文');
    } finally {
      act(() => {
        reactRoot.unmount();
      });
      hostEl.remove();
      await bridgeServer.stop();
    }
  });
});
