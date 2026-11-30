import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import type { App } from '@modelcontextprotocol/ext-apps';
import { createBootstrapBridge, type HostAppEventTarget } from '../src/ui/bootstrapBridge.js';
import { AdaptiveEditorTransport } from '../src/ui/transport.js';
import { DocumentStore } from '../src/server/documentStore.js';
import type { DocumentSnapshot } from '../src/shared/protocol.js';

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

describe('amark_file_viewer Cold-Start Bridge, Session Race Guard & .agents Deep Skill Docs', () => {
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

  it('captures one-shot toolinput + toolresult arriving before React useEffect mounts and coalesces duplicate URI launches', () => {
    const mockApp = createMockHostApp();
    const bridge = createBootstrapBridge();
    bridge.attach(mockApp);

    const mockWorkspaceSnap = {
      sessionId: 'cid-translate',
      hasActiveDocument: false,
      docId: '',
      filePath: null,
      title: 'Translate',
      content: '',
      revision: 'rev-0',
      dirty: false,
      saving: false,
      lastSavedAt: null,
      externalModified: false,
      updatedAt: new Date().toISOString(),
      selection: null,
      pinnedQuotes: [],
      pendingProposal: null,
      recentFiles: [],
      externalRecentFiles: [],
      workspace: {
        workspaceRoot: '/Users/test/Translate',
        workspaceName: 'Translate',
        currentDir: '/Users/test/Translate',
        relativeDir: '/',
        parentDir: null,
        entries: [],
      },
      settings: {
        locale: 'zh-CN',
        themeMode: 'dark',
        skinPreset: 'forest-night',
        cjkTemplateId: 'vmark-default',
        cjkVisualSpacing: true,
        editorFontSize: 'md',
        defaultMode: 'wysiwyg',
      },
      hostFile: {
        name: 'SKILL.md',
        resourceUri: 'antigravity-file://uuid-skill/SKILL.md',
      },
    };

    // Simulate Antigravity host firing `tool-input` and `tool-result` right after `connect()`,
    // BEFORE `AppRoot` has mounted its `useEffect` subscriber!
    mockApp.emit('toolinput', {
      arguments: {
        file: {
          name: 'SKILL.md',
          resourceUri: 'antigravity-file://uuid-skill/SKILL.md',
        },
      },
    });
    mockApp.emit('toolresult', {
      structuredContent: mockWorkspaceSnap,
    });

    // When `AppRoot` mounts later and reads `bridge.getState()`, nothing was lost:
    const bootState = bridge.getState();
    expect(bootState.latestSessionId).toBe('cid-translate');
    expect(bootState.latestToolSnapshot?.settings.themeMode).toBe('dark');
    expect(bootState.pendingHostFile).toEqual({
      seq: 1, // Coalesced into seq=1 instead of double-mounting
      file: {
        name: 'SKILL.md',
        resourceUri: 'antigravity-file://uuid-skill/SKILL.md',
      },
      sessionId: 'cid-translate',
    });

    bridge.consumePendingHostFile(1);
    expect(bridge.getState().pendingHostFile).toBeNull();

    // Subsequent warm click on another `.md` link notifies active subscriber immediately
    const received: string[] = [];
    const unsub = bridge.subscribe((st) => {
      if (st.pendingHostFile) {
        received.push(`${st.pendingHostFile.seq}:${st.pendingHostFile.file.name}`);
      }
    });
    mockApp.emit('toolinput', {
      arguments: {
        file: {
          name: 'AGENTS.md',
          resourceUri: 'antigravity-file://uuid-2/AGENTS.md',
        },
      },
    });
    expect(received).toEqual(['2:AGENTS.md']);
    unsub();
  });

  it('prevents stale boot.defaultSessionId WebSocket frames from hijacking an explicitly bound session', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    const addr = wss.address() as { port: number };
    const receivedClientMsgs: Array<Record<string, unknown>> = [];

    wss.on('connection', (socket, req) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const initialQuerySid = url.searchParams.get('sessionId') ?? 'cid-old-root';

      socket.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>;
        receivedClientMsgs.push(msg);
        if (msg.type === 'bind_session') {
          socket.send(
            JSON.stringify({
              type: 'state',
              snapshot: {
                sessionId: msg.sessionId,
                hasActiveDocument: false,
                docId: '',
                filePath: null,
                title: 'Translate',
                content: '',
                revision: 'rev-0',
                dirty: false,
                saving: false,
                lastSavedAt: null,
                externalModified: false,
                updatedAt: new Date().toISOString(),
                selection: null,
                pinnedQuotes: [],
                pendingProposal: null,
                recentFiles: [],
                externalRecentFiles: [],
                workspace: {
                  workspaceRoot: '/Users/test/Translate',
                  workspaceName: 'Translate',
                  currentDir: '/Users/test/Translate',
                  relativeDir: '/',
                  parentDir: null,
                  entries: [],
                },
                settings: {
                  locale: 'zh-CN',
                  themeMode: 'system',
                  skinPreset: 'meadow-inkstone',
                  cjkTemplateId: 'vmark-default',
                  cjkVisualSpacing: true,
                  editorFontSize: 'md',
                  defaultMode: 'wysiwyg',
                },
              },
            })
          );
        }
      });

      // Server initially greets with stale `initialQuerySid` (`cid-old-root`) + stale snapshot
      setTimeout(() => {
        socket.send(JSON.stringify({ type: 'auth_ok', sessionId: initialQuerySid }));
        socket.send(
          JSON.stringify({
            type: 'state',
            snapshot: {
              sessionId: 'cid-old-root',
              hasActiveDocument: false,
              docId: '',
              filePath: null,
              title: 'Root',
              content: '',
              revision: 'rev-0',
              dirty: false,
              saving: false,
              lastSavedAt: null,
              externalModified: false,
              updatedAt: new Date().toISOString(),
              selection: null,
              pinnedQuotes: [],
              pendingProposal: null,
              recentFiles: [],
              externalRecentFiles: [],
              workspace: {
                workspaceRoot: '/Users/test/Root',
                workspaceName: 'Root',
                currentDir: '/Users/test/Root',
                relativeDir: '/',
                parentDir: null,
                entries: [],
              },
              settings: {
                locale: 'zh-CN',
                themeMode: 'system',
                skinPreset: 'meadow-inkstone',
                cjkTemplateId: 'vmark-default',
                cjkVisualSpacing: true,
                editorFontSize: 'md',
                defaultMode: 'wysiwyg',
              },
            },
          })
        );
      }, 15);
    });

    const deliveredSessionIds: string[] = [];
    const dummyApp = {
      callServerTool: async () => ({ structuredContent: {} }),
    } as unknown as App;

    const transport = new AdaptiveEditorTransport(
      dummyApp,
      { wsPort: addr.port, wsToken: 'tok-1', defaultSessionId: 'cid-old-root' },
      undefined,
      {
        onSnapshot: (snap: DocumentSnapshot) => deliveredSessionIds.push(snap.sessionId),
        onTransportKind: () => {},
        onError: () => {},
      }
    );

    try {
      const startP = transport.start({ skipInitialFetch: true });
      // While WS handshake is in-flight on `cid-old-root`, `toolresult` binds `cid-translate`!
      transport.bindSession('cid-translate', { suppressFetch: true });
      await startP;
      await new Promise((r) => setTimeout(r, 40));

      expect(transport.getSessionId()).toBe('cid-translate');
      // Stale `cid-old-root` snapshot MUST be dropped, and `bind_session` for `cid-translate` MUST have fired!
      expect(deliveredSessionIds).toEqual(['cid-translate']);
      expect(receivedClientMsgs).toContainEqual({
        type: 'bind_session',
        sessionId: 'cid-translate',
      });
    } finally {
      transport.destroy();
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });

  it('lists `.agents` / `.claude` / `.gemini` workspace doc dirs (hiding `.git` & `.env`) and binds deep `.agents/skills/.../SKILL.md` to real local path', () => {
    const dataDir = mkTemp('amark-dot-data-');
    const wsDir = mkTemp('amark-dot-translate-');

    // Create `.git` + `.env` (must stay hidden) and `.agents/skills/fanyi-xiaoshuo-worker/SKILL.md` (depth 3!)
    fs.mkdirSync(path.join(wsDir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, '.env'), 'SECRET=1\n', 'utf8');
    fs.writeFileSync(path.join(wsDir, '.hidden.md'), '# Hidden\n', 'utf8');

    const skillDir = path.join(wsDir, '.agents', 'skills', 'fanyi-xiaoshuo-worker');
    const deepRefDir = path.join(skillDir, 'references', 'sub');
    fs.mkdirSync(deepRefDir, { recursive: true });

    const skillBody = '---\nname: fanyi-xiaoshuo-worker\n---\n\n# 翻译小说执行工作流\n';
    const skillPath = path.join(skillDir, 'SKILL.md');
    fs.writeFileSync(skillPath, skillBody, 'utf8');

    const deepRefBody = '# 第五层参考规范\n';
    const deepRefPath = path.join(deepRefDir, 'guide.md');
    fs.writeFileSync(deepRefPath, deepRefBody, 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
    try {
      const rootSnap = store.getSnapshot('cid-translate');
      const rootNames = rootSnap.workspace.entries.map((e) => e.name);
      expect(rootNames).toContain('.agents');
      expect(rootNames).not.toContain('.git');
      expect(rootNames).not.toContain('.env');
      expect(rootNames).not.toContain('.hidden.md');

      // Browse into `.agents/skills/fanyi-xiaoshuo-worker` via UI directory browser
      const browsed = store.browseDirectory(skillDir, 'cid-translate');
      expect(browsed.workspace.entries.map((e) => e.name)).toContain('SKILL.md');

      // Mount via `antigravity-file://` (`amark_file_viewer`) at depth 3 -> binds directly to real local file!
      const mountedSkill = store.mountVirtualHostFile({
        sessionId: 'cid-translate',
        resourceUri: 'antigravity-file://uuid-99/SKILL.md',
        name: 'SKILL.md',
        content: skillBody,
      });
      expect(mountedSkill.hasActiveDocument).toBe(true);
      expect(mountedSkill.isExternalPath).toBe(false);
      expect(mountedSkill.filePath).toBe(store.openFile(skillPath, { sessionId: 'cid-translate' }).filePath);

      // Even depth 5 (`references/sub/guide.md`) binds directly to real local file!
      const mountedDeep = store.mountVirtualHostFile({
        sessionId: 'cid-translate',
        resourceUri: 'antigravity-file://uuid-100/guide.md',
        name: 'guide.md',
        content: deepRefBody,
      });
      expect(mountedDeep.isExternalPath).toBe(false);
      expect(mountedDeep.title).toBe('guide.md');
    } finally {
      store.closeWatchers();
    }
  });
});
