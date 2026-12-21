// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@modelcontextprotocol/ext-apps';
import { DocumentStore } from '../src/server/documentStore.js';
import { runHookFromPayload } from '../src/hook/index.js';
import { formatComposedPinnedMessage } from '../src/shared/pinnedComposerFormat.js';
import { AppRoot } from '../src/ui/App.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-pin-strip-only-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Scheme A: Right-pane pinned quote strip + Hook-only injection (zero resurrection)', () => {
  it('injects unconsumed pins via PreInvocation even with legacy nativeContextActive=true and protects mid-turn pins', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'story.md');
    fs.writeFileSync(docPath, '# 第一章\n\n雨夜推门。\n\n角色对白第一句。\n\n角色对白第二句。\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: root });
    const cid = 'conv-pin-hook-1';
    store.recordConversationWorkspace(cid, root);
    store.openFile(docPath, { sessionId: cid });

    // Simulate legacy focus file where nativeContextActive was persisted as true
    store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '雨夜推门。', isEmpty: false, fromLine: 3, toLine: 3, mode: 'wysiwyg' },
      nativeContextActive: true,
    });
    store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '角色对白第一句。', isEmpty: false, fromLine: 5, toLine: 5, mode: 'wysiwyg' },
      nativeContextActive: true,
    });

    // Turn 1 Step 1 must inject both pins unconditionally and write <cid>.consumed.json
    const turn1Step1 = runHookFromPayload(
      { conversationId: cid, invocationNum: 1, workspacePaths: [root] },
      'pre-invocation',
      dataDir
    ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
    const msg1 = turn1Step1.injectSteps?.map((s) => s.systemMessage?.systemMessage || '').join('\n') ?? '';
    expect(msg1).toContain('【Amark 本轮固定引用（共 2 处）】');
    expect(msg1).toContain('雨夜推门。');
    expect(msg1).toContain('角色对白第一句。');

    // User pins a new quote while Agent is still in Step 2 of the current turn
    store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '角色对白第二句。', isEmpty: false, fromLine: 7, toLine: 7, mode: 'wysiwyg' },
      nativeContextActive: false,
    });

    // Step 2 (invocationNum: 2) must NOT steal the newly pinned quote
    const turn1Step2 = runHookFromPayload(
      { conversationId: cid, invocationNum: 2, workspacePaths: [root] },
      'pre-invocation',
      dataDir
    ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
    const msg2 = turn1Step2.injectSteps?.map((s) => s.systemMessage?.systemMessage || '').join('\n') ?? '';
    expect(msg2).not.toContain('角色对白第二句。');

    // Next user turn (invocationNum: 1) injects ONLY the newly pinned quote (old ones stay consumed)
    const turn2Step1 = runHookFromPayload(
      { conversationId: cid, invocationNum: 1, workspacePaths: [root] },
      'pre-invocation',
      dataDir
    ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
    const msg3 = turn2Step1.injectSteps?.map((s) => s.systemMessage?.systemMessage || '').join('\n') ?? '';
    expect(msg3).toContain('【Amark 本轮固定引用（共 1 处）】');
    expect(msg3).toContain('角色对白第二句。');
    expect(msg3).not.toContain('雨夜推门。');

    store.closeWatchers();
  });

  it('reconciles consumed pins reliably without fs.watch and never resurrects removed quotes', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'outline.md');
    fs.writeFileSync(docPath, '# 大纲\n\n段落A\n\n段落B\n\n段落C\n\n段落D\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: root });
    const cid = 'conv-reconcile-no-watch';
    store.recordConversationWorkspace(cid, root);
    store.openFile(docPath, { sessionId: cid });

    // Close fs watchers upfront to simulate missed fs.watch events
    store.closeWatchers();

    const s1 = store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '段落A', isEmpty: false, fromLine: 3, toLine: 3, mode: 'wysiwyg' },
      nativeContextActive: false,
    });
    const s2 = store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '段落B', isEmpty: false, fromLine: 5, toLine: 5, mode: 'wysiwyg' },
      nativeContextActive: false,
    });
    expect(s2.pinnedQuotes).toHaveLength(2);

    // Removing #1 must keep only #2 (re-indexed to #1) and never resurrect #1 when #3 is added
    const afterDel = store.removePinnedQuote(s1.pinnedQuotes[0].id, cid, false);
    expect(afterDel.pinnedQuotes).toHaveLength(1);
    expect(afterDel.pinnedQuotes[0].text).toBe('段落B');

    const afterAddC = store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '段落C', isEmpty: false, fromLine: 7, toLine: 7, mode: 'wysiwyg' },
      nativeContextActive: false,
    });
    expect(afterAddC.pinnedQuotes.map((q) => q.text)).toEqual(['段落B', '段落C']);

    // Hook consumes 段落B & 段落C -> writes <cid>.consumed.json (watchers are closed!)
    runHookFromPayload(
      { conversationId: cid, invocationNum: 1, workspacePaths: [root] },
      'pre-invocation',
      dataDir
    );

    // Even without fs.watch, adding 段落D reconciles consumed pins first and starts fresh at #1
    const afterAddD = store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '段落D', isEmpty: false, fromLine: 9, toLine: 9, mode: 'wysiwyg' },
      nativeContextActive: false,
    });
    expect(afterAddD.pinnedQuotes).toHaveLength(1);
    expect(afterAddD.pinnedQuotes[0].index).toBe(1);
    expect(afterAddD.pinnedQuotes[0].text).toBe('段落D');

    // Consume 段落D and verify getSnapshot + fresh DocumentStore restart both reconcile to empty
    store.flushAllDirtyToDisk();
    runHookFromPayload(
      { conversationId: cid, invocationNum: 1, workspacePaths: [root] },
      'pre-invocation',
      dataDir
    );
    const snapAfterConsume = store.getSnapshot(cid);
    expect(snapAfterConsume.pinnedQuotes).toHaveLength(0);

    const restartedStore = new DocumentStore({ dataDir, workspaceDir: root });
    expect(restartedStore.getSnapshot(cid).pinnedQuotes).toHaveLength(0);
    restartedStore.closeWatchers();
  });

  it('clears leftover host updateModelContext pills once on mount and never mirrors pinnedQuotes to host', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'chapter.md');
    fs.writeFileSync(docPath, '# 第二章\n\n第一段测试正文。\n\n第二段测试正文。\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: root });
    const cid = 'conv-ui-no-host-pills';
    store.recordConversationWorkspace(cid, root);
    store.openFile(docPath, { sessionId: cid });
    store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '第一段测试正文。', isEmpty: false, fromLine: 3, toLine: 3, mode: 'wysiwyg' },
      nativeContextActive: false,
    });
    const initialSnap = store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '第二段测试正文。', isEmpty: false, fromLine: 5, toLine: 5, mode: 'wysiwyg' },
      nativeContextActive: false,
    });

    const updateModelContextMock = vi.fn(async (_params?: unknown) => ({}));
    const mockMcpApp = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      getHostCapabilities: () => ({ message: true, updateModelContext: true }),
      getHostContext: () => ({}),
      callServerTool: vi.fn(async () => ({ structuredContent: initialSnap })),
      updateModelContext: updateModelContextMock,
      sendMessage: vi.fn(async () => ({})),
    } as unknown as App;

    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const reactRoot: Root = createRoot(hostEl);

    try {
      await act(async () => {
        reactRoot.render(
          React.createElement(AppRoot, {
            mcpApp: mockMcpApp,
            bootConfig: {},
            initialSnapshot: initialSnap,
            initialHostFile: null,
          })
        );
        await new Promise((r) => setTimeout(r, 60));
      });

      // Right-pane pinned strip renders both quotes with delete buttons
      const strip = hostEl.querySelector('.vmark-pinned-strip');
      expect(strip).not.toBeNull();
      const chips = hostEl.querySelectorAll('.vmark-pinned-chip');
      expect(chips).toHaveLength(2);
      expect(strip?.textContent).toContain('第一段测试正文。');
      expect(strip?.textContent).toContain('第二段测试正文。');

      // Host updateModelContext must ONLY have been called with empty content (clearing leftovers)
      expect(updateModelContextMock).toHaveBeenCalled();
      for (const call of updateModelContextMock.mock.calls) {
        expect(call[0]).toEqual({ content: [] });
      }
    } finally {
      act(() => {
        reactRoot.unmount();
      });
      hostEl.remove();
      store.closeWatchers();
    }
  });

  it('supports inline quote+text sequencing, reordering, note-preserving delete, and ordered Hook injection', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'plot.md');
    fs.writeFileSync(docPath, '# 第三单元\n\n二师兄设定段落。\n\n三师姐视角段落。\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: root });
    const cid = 'conv-inline-composer-1';
    store.recordConversationWorkspace(cid, root);
    store.openFile(docPath, { sessionId: cid });
    store.closeWatchers();

    // 1. Quote #1 -> type inline note -> Quote #2 -> type inline note
    const s1 = store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '二师兄设定段落。', isEmpty: false, fromLine: 3, toLine: 3, mode: 'wysiwyg' },
      nativeContextActive: false,
    });
    const id1 = s1.pinnedQuotes[0].id;
    store.updatePinnedComposer({
      sessionId: cid,
      leadNote: '整体审稿目标：',
      notesById: { [id1]: '上面是前文定案，对比下面：' },
    });

    // Re-pinning the same quote after typing a note must be allowed (not blocked by consecutive dedup)
    const s2 = store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '三师姐视角段落。', isEmpty: false, fromLine: 5, toLine: 5, mode: 'wysiwyg' },
      nativeContextActive: false,
    });
    const id2 = s2.pinnedQuotes[1].id;
    const afterNotes = store.updatePinnedComposer({
      sessionId: cid,
      notesById: { [id2]: '请按 #1 口径改写这段。' },
    });

    // Verify Markdown formatting order for Exit A (direct sendMessage)
    const composed = formatComposedPinnedMessage({
      quotes: afterNotes.pinnedQuotes,
      leadNote: afterNotes.pinnedLeadNote,
      workspaceRoot: root,
      locale: 'zh-CN',
    });
    const idxLead = composed.indexOf('整体审稿目标：');
    const idxQ1 = composed.indexOf('二师兄设定段落。');
    const idxNote1 = composed.indexOf('上面是前文定案，对比下面：');
    const idxQ2 = composed.indexOf('三师姐视角段落。');
    const idxNote2 = composed.indexOf('请按 #1 口径改写这段。');
    expect(idxLead).toBeGreaterThanOrEqual(0);
    expect(idxQ1).toBeGreaterThan(idxLead);
    expect(idxNote1).toBeGreaterThan(idxQ1);
    expect(idxQ2).toBeGreaterThan(idxNote1);
    expect(idxNote2).toBeGreaterThan(idxQ2);

    // 2. Reorder [id2, id1] updates indices cleanly
    const reordered = store.updatePinnedComposer({
      sessionId: cid,
      orderedPinIds: [id2, id1],
    });
    expect(reordered.pinnedQuotes.map((q) => q.id)).toEqual([id2, id1]);
    expect(reordered.pinnedQuotes.map((q) => q.index)).toEqual([1, 2]);

    // 3. Removing id1 (currently at index 1) preserves its note by merging into previous quote (id2)
    const afterRemove = store.removePinnedQuote(id1, cid, false);
    expect(afterRemove.pinnedQuotes).toHaveLength(1);
    expect(afterRemove.pinnedQuotes[0].id).toBe(id2);
    expect(afterRemove.pinnedQuotes[0].note).toContain('请按 #1 口径改写这段。');
    expect(afterRemove.pinnedQuotes[0].note).toContain('上面是前文定案，对比下面：');

    // 4. Exit B: Hook injects ordered leadNote + quote + inline note and reconciles both to empty
    const hookRes = runHookFromPayload(
      { conversationId: cid, invocationNum: 1, workspacePaths: [root] },
      'pre-invocation',
      dataDir
    ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
    const injected = hookRes.injectSteps?.map((s) => s.systemMessage?.systemMessage || '').join('\n') ?? '';
    expect(injected).toContain('【Amark 本轮顺序编排引用与说明');
    expect(injected).toContain('整体审稿目标：');
    expect(injected).toContain('三师姐视角段落。');
    expect(injected).toContain('上面是前文定案，对比下面：');

    const snapAfterConsume = store.getSnapshot(cid);
    expect(snapAfterConsume.pinnedQuotes).toHaveLength(0);
    expect(snapAfterConsume.pinnedLeadNote).toBe('');
  });

  it('clears backend pins before calling mcpApp.sendMessage when sending from PinnedQuoteComposer', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'draft.md');
    fs.writeFileSync(docPath, '# 草稿\n\n第一句原文。\n\n第二句原文。\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: root });
    const cid = 'conv-ui-send-composer';
    store.recordConversationWorkspace(cid, root);
    store.openFile(docPath, { sessionId: cid });
    const s1 = store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '第一句原文。', isEmpty: false, fromLine: 3, toLine: 3, mode: 'wysiwyg' },
      nativeContextActive: false,
    });
    store.updatePinnedComposer({
      sessionId: cid,
      notesById: { [s1.pinnedQuotes[0].id]: '先看这句，再对比下面：' },
    });
    const initialSnap = store.addPinnedQuote({
      sessionId: cid,
      selection: { text: '第二句原文。', isEmpty: false, fromLine: 5, toLine: 5, mode: 'wysiwyg' },
      nativeContextActive: false,
    });

    const callOrder: string[] = [];
    const sendMessageMock = vi.fn(async (_params?: unknown) => {
      callOrder.push('sendMessage');
      return {};
    });
    const callServerToolMock = vi.fn(async (params: { name: string; arguments?: Record<string, unknown> }) => {
      if (params.name === 'amark_app_pin' && params.arguments?.action === 'clear') {
        callOrder.push('clearPins');
        return { structuredContent: store.clearPinnedQuotes(cid, false) };
      }
      return { structuredContent: initialSnap };
    });

    const mockMcpApp = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      getHostCapabilities: () => ({ message: true, updateModelContext: true }),
      getHostContext: () => ({}),
      callServerTool: callServerToolMock,
      updateModelContext: vi.fn(async () => ({})),
      sendMessage: sendMessageMock,
    } as unknown as App;

    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const reactRoot: Root = createRoot(hostEl);

    try {
      await act(async () => {
        reactRoot.render(
          React.createElement(AppRoot, {
            mcpApp: mockMcpApp,
            bootConfig: {},
            initialSnapshot: initialSnap,
            initialHostFile: null,
          })
        );
        await new Promise((r) => setTimeout(r, 60));
      });

      const sendBtn = hostEl.querySelector('.vmark-quote-send-btn') as HTMLButtonElement | null;
      expect(sendBtn).not.toBeNull();
      expect(sendBtn?.disabled).toBe(false);

      await act(async () => {
        sendBtn!.click();
        await new Promise((r) => setTimeout(r, 60));
      });

      expect(callOrder).toEqual(['clearPins', 'sendMessage']);
      expect(sendMessageMock).toHaveBeenCalledTimes(1);
      const sentPayload = sendMessageMock.mock.calls[0][0] as {
        role: string;
        content: Array<{ type: string; text: string }>;
      };
      expect(sentPayload.role).toBe('user');
      const sentText = sentPayload.content[0].text;
      expect(sentText.indexOf('第一句原文。')).toBeLessThan(sentText.indexOf('先看这句，再对比下面：'));
      expect(sentText.indexOf('先看这句，再对比下面：')).toBeLessThan(sentText.indexOf('第二句原文。'));
    } finally {
      act(() => {
        reactRoot.unmount();
      });
      hostEl.remove();
      store.closeWatchers();
    }
  });
});
