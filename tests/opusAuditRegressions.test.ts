// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { describe, expect, it, vi } from 'vitest';
import { htmlToMarkdownBody, markdownBodyToHtml } from '../src/shared/markdownCodec.js';
import { MarkdownImage, buildLoopbackMediaUrl } from '../src/ui/extensions/markdownImage.js';
import { RawMarkdownBlock, RawMarkdownInline } from '../src/ui/extensions/markdownPassthrough.js';
import {
  WysiwygCanvas,
  computeMappedCharOffset,
} from '../src/ui/components/WysiwygCanvas.js';
import { AdaptiveEditorTransport } from '../src/ui/transport.js';
import { I18nProvider } from '../src/ui/i18n.js';
import type { SelectionInfo } from '../src/shared/protocol.js';
import {
  isDangerousUncOrDevicePath,
  isPrivateOrBlockedIp,
  resolvePreviewMedia,
} from '../src/server/mediaResolver.js';
import { DocumentStore } from '../src/server/documentStore.js';
import { WsBridgeServer } from '../src/server/wsBridge.js';
import { runHookFromPayload } from '../src/hook/index.js';
import { chunkMarkdownContent } from '../src/chunker/index.js';

function roundtripThroughTipTap(md: string): { savedMd: string; plainText: string } {
  const hostEl = document.createElement('div');
  const editor = new Editor({
    element: hostEl,
    extensions: [
      StarterKit,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      MarkdownImage,
      RawMarkdownBlock,
      RawMarkdownInline,
    ],
    content: markdownBodyToHtml(md),
  });
  try {
    const plainText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n\n');
    const savedMd = htmlToMarkdownBody(editor.getHTML());
    return { savedMd, plainText };
  } finally {
    editor.destroy();
  }
}

describe('Opus 5.5 Adversarial Audit Regressions (P0 / P1 / P2)', () => {
  it('P0-1 / P0-2 / P0-3 / P0-4 / P0-5 / P1-5 / P1-6 / P1-7 / P2-7: roundtrips tricky containers, indented code, nested HTML, link URLs, escaped $, tables, and selection text losslessly', () => {
    // P0-1: Display math & comments/HTML inside blockquotes and lists
    const bqMath = '> 引用开始\n> $$\n> a+b\n> $$\n> 引用结束\n';
    expect(roundtripThroughTipTap(bqMath).savedMd).toBe(bqMath);

    const listInlineComment = '- a\n  <!-- c -->\n- b\n';
    const rtListInlineComment = roundtripThroughTipTap(listInlineComment).savedMd;
    expect(rtListInlineComment).toContain('<!-- c -->');
    expect(rtListInlineComment).toMatch(/^-\s+b$/m);
    expect(rtListInlineComment).not.toMatch(/^<!-- c -->$/m);

    const listMultiMath = '- item\n  $$\n  a+b\n  $$\n- next\n';
    expect(roundtripThroughTipTap(listMultiMath).savedMd).toBe(listMultiMath);

    // P0-2: 4-space indented code blocks (top-level & inside list) NEVER get raw capsule HTML injected!
    const indentedCode = '正文\n\n    $x$ <div>\n\n后文\n';
    const rtIndented = roundtripThroughTipTap(indentedCode).savedMd;
    expect(rtIndented).not.toContain('data-amark-raw');
    expect(rtIndented).toContain('$x$ <div>');

    // P0-3: Nested same-tag HTML containers (`<div><div>...</div>外层尾巴</div>`)
    const nestedDiv = '<div class="a">\n<div class="b">内层</div>\n外层尾巴\n</div>\n';
    expect(roundtripThroughTipTap(nestedDiv).savedMd).toBe(nestedDiv);

    // P0-4: Link & image URLs/titles/alts containing `[^1]` or `$` stay valid links/images (never broken `[x\]`!)
    const trickyLinks = [
      '[x](https://a.com/[^1])',
      '',
      '[a](https://a.com "$t$")',
      '',
      '![$x$](a.png)',
      '',
    ].join('\n');
    const rtLinks = roundtripThroughTipTap(trickyLinks).savedMd;
    expect(rtLinks).not.toContain('[x\\]');
    expect(rtLinks).toContain('[x](https://a.com/');
    expect(rtLinks).toContain('[a](https://a.com "$t$")');
    expect(rtLinks).toContain('![$x$](a.png)');

    // P0-5: Escaped dollar `\$100` and `\$x\$` survive consecutive saves without turning into math!
    const escapedDollars = '价格为 \\$100，且 \\$x\\$ 不是公式。\n';
    const save1 = roundtripThroughTipTap(escapedDollars).savedMd;
    const save2 = roundtripThroughTipTap(save1).savedMd;
    expect(save1).toBe(escapedDollars);
    expect(save2).toBe(escapedDollars);

    // P1-5: GFM table cells with Obsidian `![[a.png|300]]` and multi-cell `$5` currency
    const tableMd = [
      '| 图示 | 说明 |',
      '| --- | --- |',
      '| ![[a.png|300]] | 价格$5 |',
      '| 税费$1 | 公式 $a + b$ |',
      '',
    ].join('\n');
    const rtTable = roundtripThroughTipTap(tableMd).savedMd;
    expect(rtTable).toContain('![[a.png|300]]');
    expect(rtTable).not.toContain('![[a.png\\|300]]');
    expect(rtTable).toContain('价格$5');
    expect(rtTable).toContain('税费$1');

    // P1-6: Non-definition `[注意]: 说明` immediately following paragraph + adjacent footnotes `[^1]: a\n[^2]: b`
    const paraContinuation = '一段文字\n[注意]: 说明\n';
    expect(roundtripThroughTipTap(paraContinuation).savedMd).toContain('一段文字\n[注意]: 说明');

    const adjFootnotes = '正文[^1][^2]\n\n[^1]: 第一条\n[^2]: 第二条\n';
    expect(roundtripThroughTipTap(adjFootnotes).savedMd).toBe(adjFootnotes);

    // P1-7: `$` straddling `**` emphasis boundary (`**价格$5**，另一个$`) must NOT corrupt `**`!
    const straddleBold = '**价格$5**，另一个$符号。\n';
    expect(roundtripThroughTipTap(straddleBold).savedMd).toBe(straddleBold);

    // P2-7: `renderText` includes inline math & footnotes in `textBetween` so `replace_selection` matches!
    const withMathAndFn = '能量公式 $E=mc^2$ 详见文献[^1]。\n';
    const { plainText } = roundtripThroughTipTap(withMathAndFn);
    expect(plainText).toContain('$E=mc^2$');
    expect(plainText).toContain('[^1]');
  });

  it('P1-1 / P1-2 / P2-3 / P2-5: blocks hex IPv6-mapped/NAT64/Fake-IP SSRF, rejects UNC/device paths, separates read-only mediaToken, and avoids session growth', async () => {
    // P1-1: Hex IPv6-mapped, IPv4-compat, NAT64, 6to4, Teredo, and Clash Fake-IP
    expect(isPrivateOrBlockedIp('::ffff:7f00:1')).toBe(true);
    expect(isPrivateOrBlockedIp('[::ffff:7f00:1]')).toBe(true);
    expect(isPrivateOrBlockedIp('::7f00:1')).toBe(true);
    expect(isPrivateOrBlockedIp('64:ff9b::7f00:1')).toBe(true);
    expect(isPrivateOrBlockedIp('::ffff:a9fe:a9fe')).toBe(true);
    expect(isPrivateOrBlockedIp('::ffff:c0a8:101')).toBe(true);
    expect(isPrivateOrBlockedIp('2002:7f00:0001::1')).toBe(true);
    expect(isPrivateOrBlockedIp('198.18.0.12')).toBe(true);
    expect(isPrivateOrBlockedIp('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateOrBlockedIp('1.1.1.1')).toBe(false);

    // P1-2: Windows UNC, device namespaces, and `/net/` autofs
    expect(isDangerousUncOrDevicePath('//evil.example.com/share/a.png')).toBe(true);
    expect(isDangerousUncOrDevicePath('\\\\evil\\share\\a.png')).toBe(true);
    expect(isDangerousUncOrDevicePath('\\\\?\\C:\\Windows\\win.ini')).toBe(true);
    expect(isDangerousUncOrDevicePath('/net/evil-host/export/a.png')).toBe(true);
    expect(isDangerousUncOrDevicePath('images/2026-11-30/01.png')).toBe(false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-opus-sec-'));
    const wsDir = path.join(tmpDir, 'ws');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(path.join(wsDir, 'images'), { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64'
    );
    fs.writeFileSync(path.join(wsDir, 'images', 'ok.png'), tinyPng);
    const docFile = path.join(wsDir, 'doc.md');
    fs.writeFileSync(docFile, '# Doc\n\n![ok](images/ok.png)\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
    const bridge = new WsBridgeServer(store);
    const port = await bridge.start();

    try {
      const snap = store.openFile(docFile, { sessionId: 'sess_real' });

      // `file://evil/share/a.png` rejected with 404 before `fileURLToPath`
      const uncUrlRes = await resolvePreviewMedia(store, {
        sessionId: 'sess_real',
        docId: snap.docId,
        src: 'file://evil.example.com/share/a.png',
      });
      expect(uncUrlRes.ok).toBe(false);
      if (!uncUrlRes.ok) expect(uncUrlRes.status).toBe(404);

      // P2-3: Read-only `mediaToken` works for `/amark-media`, but is rejected on `/amark-health`!
      const mediaToken = bridge.getMediaToken();
      const wsToken = bridge.getToken();
      expect(mediaToken).not.toBe(wsToken);

      const mediaUrl = buildLoopbackMediaUrl('images/ok.png', {
        wsPort: port,
        mediaToken,
        sessionId: 'bogus_nonexistent_session_999',
        docId: snap.docId,
        filePath: snap.filePath,
      })!;
      const imgRes = await fetch(mediaUrl);
      expect(imgRes.status).toBe(200);

      const healthWithMediaTok = await fetch(
        `http://127.0.0.1:${port}/amark-health?token=${mediaToken}`
      );
      expect(healthWithMediaTok.status).toBe(403);
    } finally {
      await bridge.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1-3 & P2-8: prevents mid-turn (invocationNum > 1) and subagent directive theft, and keeps nested list code fences whole in chunker', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-opus-hook-'));
    const wsDir = path.join(tmpDir, 'ws');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    try {
      const docPath = path.join(wsDir, 'note.md');
      fs.writeFileSync(docPath, '# Title\n\nParagraph text.\n', 'utf8');
      const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
      const parentCid = 'conv_parent_main';
      const snap = store.openFile(docPath, { sessionId: parentCid });

      store.syncFromUi({
        sessionId: parentCid,
        docId: snap.docId,
        content: snap.content,
        expectedRevision: snap.revision,
        selection: {
          text: 'Paragraph text.',
          isEmpty: false,
          fromLine: 3,
          toLine: 3,
          mode: 'wysiwyg',
        },
        forceSelectionInject: true,
        pendingDirective: {
          id: 'dir_safe_001',
          kind: 'quick_translate',
          uiLocale: 'en',
          targetLang: 'en',
          createdAt: new Date().toISOString(),
        },
      });

      // 1. Subagent in same workspace MUST NOT steal `conv_parent_main`'s directive!
      const subOut = runHookFromPayload(
        {
          conversationId: 'conv_subagent_worker_1',
          invocationNum: 1,
          workspacePaths: [wsDir],
        },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      expect(subOut.injectSteps ?? []).toHaveLength(0);

      // 2. Mid-turn step (`invocationNum: 2`) on `conv_parent_main` MUST NOT steal the directive early!
      const midTurnOut = runHookFromPayload(
        {
          conversationId: parentCid,
          invocationNum: 2,
          workspacePaths: [wsDir],
        },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      const midMsg = midTurnOut.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
      expect(midMsg).not.toContain('Quick Translate Invisible Postscript');

      // 3. First step (`invocationNum: 1`) of `conv_parent_main`'s new turn claims it atomically!
      const turn1Out = runHookFromPayload(
        {
          conversationId: parentCid,
          invocationNum: 1,
          workspacePaths: [wsDir],
        },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      const turn1Msg = turn1Out.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
      expect(turn1Msg).toContain('Quick Translate Invisible Postscript');
      expect(turn1Msg).toContain('**[English]**');

      // 4. P2-8: Chunker recognizes trailing-space `---   ` frontmatter & never tears nested code fences inside lists!
      const listWithCode = [
        '---   ',
        'title: Chunker Test',
        '---  ',
        '',
        '- Step 1 intro ' + 'word '.repeat(50),
        '  ```python',
        '  def compute():',
        '      ' + 'x = 1 # comment word '.repeat(35),
        '      return x',
        '  ```',
        '- Step 2 outro ' + 'word '.repeat(50),
      ].join('\n');

      const chunked = chunkMarkdownContent(listWithCode, 80);
      expect(chunked.frontmatter).toContain('title: Chunker Test');
      for (const ch of chunked.chunks) {
        const fenceCount = (ch.match(/```/g) ?? []).length;
        expect(fenceCount % 2).toBe(0);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('clears zombie liveSelection on Agent edits, enforces 15m TTL on amark_read, and suppresses expired ghost deselection hooks', () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-zombie-sel-'));
    const wsDir = path.join(tmpDir, 'ws');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(wsDir, { recursive: true });
    const docPath = path.join(wsDir, 'setting.md');
    fs.writeFileSync(docPath, '# 核心设定\n\n小师妹慕千珑在止水剑院修行。\n\n后续门派伏笔。\n', 'utf8');

    vi.useFakeTimers();
    const t0 = new Date('2026-12-14T08:00:00.000Z');
    vi.setSystemTime(t0);

    const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
    try {
      const cid = 'conv_story_main';
      store.recordConversationWorkspace(cid, wsDir);
      const opened = store.openFile(docPath, { sessionId: cid });

      // 1. User selects text -> Turn 1 hook injects liveSelection, amark_read sees it
      store.syncFromUi({
        sessionId: cid,
        docId: opened.docId,
        selection: {
          text: '小师妹慕千珑在止水剑院修行。',
          isEmpty: false,
          fromLine: 3,
          toLine: 3,
          mode: 'wysiwyg',
        },
      });
      expect(store.getSnapshot(cid).selection?.text).toBe('小师妹慕千珑在止水剑院修行。');

      const turn1 = runHookFromPayload(
        { conversationId: cid, invocationNum: 1, workspacePaths: [wsDir] },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      expect(turn1.injectSteps?.[0]?.systemMessage?.systemMessage).toContain('小师妹慕千珑在止水剑院修行。');

      // 2. Agent applies edit via amark_edit -> liveSelection & injected track are cleared immediately
      const editRes = store.applyAgentEdit({
        sessionId: cid,
        action: 'replace_match',
        expectedRevision: opened.revision,
        search: '小师妹慕千珑在止水剑院修行。',
        replace: '小师妹慕千珑在观澜山止水剑院修行。',
        delivery: 'apply',
      });
      expect(editRes.ok).toBe(true);
      if (editRes.ok) {
        expect(editRes.snapshot.selection).toBeNull();
      }
      expect(store.getSnapshot(cid).selection).toBeNull();

      const focusAfterEdit = JSON.parse(
        fs.readFileSync(path.join(dataDir, 'focus', `${cid}.json`), 'utf8')
      );
      expect(focusAfterEdit.liveSelection).toBeNull();
      expect(focusAfterEdit.selectionUpdatedAt).toBeNull();

      // Next unrelated user turn must NOT get a ghost "用户已取消右侧编辑器中的实时文字框选" injection
      const turnAfterEdit = runHookFromPayload(
        { conversationId: cid, invocationNum: 1, workspacePaths: [wsDir] },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      expect(turnAfterEdit.injectSteps).toBeUndefined();

      // 3. Silent TTL expiration (> 15 min without touching Amark): amark_read returns null & hook stays 100% silent
      store.syncFromUi({
        sessionId: cid,
        docId: opened.docId,
        selection: {
          text: '后续门派伏笔。',
          isEmpty: false,
          fromLine: 5,
          toLine: 5,
          mode: 'wysiwyg',
        },
      });
      const turnWithSel = runHookFromPayload(
        { conversationId: cid, invocationNum: 1, workspacePaths: [wsDir] },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      expect(turnWithSel.injectSteps?.[0]?.systemMessage?.systemMessage).toContain('后续门派伏笔。');

      // Advance clock 20 minutes past selection without user touching Amark
      vi.setSystemTime(new Date(t0.getTime() + 20 * 60 * 1000));
      expect(store.getSnapshot(cid).selection).toBeNull();

      const turnExpired = runHookFromPayload(
        { conversationId: cid, invocationNum: 1, workspacePaths: [wsDir] },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      expect(turnExpired.injectSteps).toBeUndefined();

      const injectedAfterExpire = JSON.parse(
        fs.readFileSync(path.join(dataDir, 'focus', `${cid}.injected.json`), 'utf8')
      );
      expect(injectedAfterExpire.lastHash).toBeNull();

      // 4. Active user deselection within TTL (< 15 min) still notifies once cleanly
      store.syncFromUi({
        sessionId: cid,
        docId: opened.docId,
        selection: {
          text: '后续门派伏笔。',
          isEmpty: false,
          fromLine: 5,
          toLine: 5,
          mode: 'wysiwyg',
        },
      });
      runHookFromPayload(
        { conversationId: cid, invocationNum: 1, workspacePaths: [wsDir] },
        'pre-invocation',
        dataDir
      );
      vi.setSystemTime(new Date(Date.now() + 10 * 1000));
      store.syncFromUi({
        sessionId: cid,
        docId: opened.docId,
        selection: {
          text: '',
          isEmpty: true,
          fromLine: 1,
          toLine: 1,
          mode: 'wysiwyg',
        },
      });
      const turnActiveClear = runHookFromPayload(
        { conversationId: cid, invocationNum: 1, workspacePaths: [wsDir] },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      expect(turnActiveClear.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(
        '用户已取消右侧编辑器中的实时文字框选'
      );

      // Subsequent turn is completely quiet
      const turnAfterClear = runHookFromPayload(
        { conversationId: cid, invocationNum: 1, workspacePaths: [wsDir] },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
      expect(turnAfterClear.injectSteps).toBeUndefined();
    } finally {
      vi.useRealTimers();
      store.closeWatchers();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('notifies empty selection on external WysiwygCanvas update and suppresses spurious Turndown echo revisions', async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () =>
        ({
          length: 1,
          item: () => new DOMRect(0, 0, 10, 16),
          0: new DOMRect(0, 0, 10, 16),
          [Symbol.iterator]: function* () {
            yield new DOMRect(0, 0, 10, 16);
          },
        }) as unknown as DOMRectList;
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 16);
    }
    window.scrollBy = () => undefined;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const emittedSelections: SelectionInfo[] = [];
    const emittedBodies: string[] = [];

    const initialMd = '# 标题\n\n1. 第一条设定\n- 子项说明\n\n唤**「玉壶氤氲谱」**\n';
    const updatedMd = '# 标题\n\n1. 第一条设定（已扩充）\n- 子项说明\n\n唤**「玉壶氤氲谱」**\n';

    const renderCanvas = (md: string) =>
      act(() => {
        root.render(
          React.createElement(I18nProvider, {
            locale: 'zh-CN',
            children: React.createElement(WysiwygCanvas, {
              docId: 'doc_test_echo',
              fullMarkdown: md,
              bodyMarkdown: md,
              cjkVisualSpacing: false,
              onBodyChange: (next) => emittedBodies.push(next),
              onSelectionChange: (sel) => emittedSelections.push(sel),
              onPinSelection: () => undefined,
              onQuickAiAction: () => undefined,
              onRequestRefinedSelection: () => undefined,
            }),
          })
        );
      });

    try {
      renderCanvas(initialMd);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(emittedBodies).toHaveLength(0);

      const pmEl = container.querySelector('.ProseMirror') as HTMLElement | null;
      expect(pmEl).toBeTruthy();

      // 1. Focus `.ProseMirror`, select real DOM text, and trigger browser `selectionchange` -> ProseMirror syncs TextSelection
      const h1El = pmEl!.querySelector('h1');
      expect(h1El?.firstChild).toBeTruthy();
      act(() => {
        pmEl!.focus();
        const range = document.createRange();
        range.setStart(h1El!.firstChild!, 0);
        range.setEnd(h1El!.firstChild!, 2);
        const domSel = window.getSelection()!;
        domSel.removeAllRanges();
        domSel.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 180));
      });
      expect(emittedSelections.some((s) => !s.isEmpty && s.text.includes('标题'))).toBe(true);

      const selCountBeforeExternal = emittedSelections.length;

      // 2. External update (`amark_edit`) arrives -> MUST emit `{ isEmpty: true }` and clear lingering DOM selection!
      renderCanvas(updatedMd);
      const newSelections = emittedSelections.slice(selCountBeforeExternal);
      expect(newSelections.length).toBeGreaterThanOrEqual(1);
      expect(newSelections[newSelections.length - 1].isEmpty).toBe(true);
      expect(window.getSelection()?.isCollapsed ?? true).toBe(true);
      expect(emittedBodies).toHaveLength(0);

      // 3. Spurious DOM attribute/mutation noise inside `.ProseMirror` that does NOT change semantic Markdown
      //    must NOT trigger a Turndown re-serialization echo (`1\. ` / `唤\*\*「`)!
      await act(async () => {
        const liP = pmEl!.querySelector('ol li p, ol li');
        expect(liP).toBeTruthy();
        liP!.setAttribute('data-spurious-observer-ping', '1');
        await new Promise((r) => setTimeout(r, 40));
      });
      expect(emittedBodies).toHaveLength(0);

      // 4. Real user typing in WYSIWYG DOM immediately flows through ProseMirror DOMObserver -> onUpdate -> onBodyChange!
      await act(async () => {
        const lastP = Array.from(pmEl!.querySelectorAll('p')).pop()!;
        lastP.appendChild(document.createTextNode('新文字'));
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(emittedBodies.length).toBeGreaterThanOrEqual(1);
      expect(emittedBodies[emittedBodies.length - 1]).toContain('新文字');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('preserves originClientId across auto-save flushes and fast-forwards same-client consecutive syncs without self-conflict', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-autosave-echo-'));
    const wsDir = path.join(tmpDir, 'ws');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(wsDir, { recursive: true });
    const filePath = path.join(wsDir, 'chapter6.md');
    fs.writeFileSync(filePath, '# 第六章\n\n慕怀渊端坐主位。\n', 'utf8');

    const store = new DocumentStore({
      dataDir,
      workspaceDir: wsDir,
      autoSaveDelayMs: 40,
    });

    try {
      const sid = 'cid-writer-live';
      const opened = store.openFile(filePath, { sessionId: sid });
      expect(opened.revision).toBe('rev-1');

      const events: Array<{ rev: string; dirty: boolean; originClientId?: string }> = [];
      const unsub = store.subscribe((sessionId, snap, originClientId) => {
        if (sessionId === sid) {
          events.push({
            rev: snap.revision,
            dirty: snap.dirty,
            originClientId,
          });
        }
      });

      // 1. User types edit 1 (`rev-1` -> `rev-2`) with clientId `cli_self`
      const r1 = store.syncFromUi({
        sessionId: sid,
        clientId: 'cli_self',
        docId: opened.docId,
        expectedRevision: 'rev-1',
        content: '# 第六章\n\n但慕怀渊端坐主位。\n',
      });
      expect(r1.accepted).toBe(true);
      expect(r1.conflict).toBe(false);
      expect(r1.revision).toBe('rev-2');

      // 2. Same client sends rapid follow-up edit 2 on the SAME line before rev-2 ack arrived (`expectedRevision: 'rev-1'`)
      const r2 = store.syncFromUi({
        sessionId: sid,
        clientId: 'cli_self',
        docId: opened.docId,
        expectedRevision: 'rev-1',
        content: '# 第六章\n\n但师父慕怀渊端坐主位。\n',
      });
      expect(r2.accepted).toBe(true);
      expect(r2.conflict).toBe(false);
      expect(r2.revision).toBe('rev-3');

      // 3. Different client editing the same line from stale `rev-1` MUST still be caught as a genuine conflict!
      const rOther = store.syncFromUi({
        sessionId: sid,
        clientId: 'cli_other_tab',
        docId: opened.docId,
        expectedRevision: 'rev-1',
        content: '# 第六章\n\n掌院慕怀渊端坐主位。\n',
      });
      expect(rOther.accepted).toBe(false);
      expect(rOther.conflict).toBe(true);

      // 4. Wait for 40ms auto-save flush -> broadcast MUST preserve `originClientId: 'cli_self'`!
      await new Promise((r) => setTimeout(r, 90));
      unsub();

      const savedBroadcast = events.find((e) => e.rev === 'rev-3' && e.dirty === false);
      expect(savedBroadcast).toBeDefined();
      expect(savedBroadcast?.originClientId).toBe('cli_self');
    } finally {
      store.closeWatchers();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serializes WebSocket syncs in AdaptiveEditorTransport and marks self-authored revisions as self-echo even without originClientId', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-ws-transport-'));
    const wsDir = path.join(tmpDir, 'ws');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(wsDir, { recursive: true });
    const filePath = path.join(wsDir, 'novel.md');
    fs.writeFileSync(filePath, '# 第一节\n\n初始段落。\n', 'utf8');

    const store = new DocumentStore({
      dataDir,
      workspaceDir: wsDir,
      autoSaveDelayMs: 60,
    });
    const wsBridge = new WsBridgeServer(store);
    const wsPort = await wsBridge.start();

    const receivedSnaps: Array<{ content: string; rev: string; isSelfEcho: boolean }> = [];
    const fakeApp = {
      getHostCapabilities: () => ({}),
      callServerTool: async () => ({ isError: true, content: [] }),
    } as unknown as ConstructorParameters<typeof AdaptiveEditorTransport>[0];

    const sid = 'cid-ws-serial';
    const initial = store.openFile(filePath, { sessionId: sid });

    const transport = new AdaptiveEditorTransport(
      fakeApp,
      {
        wsPort,
        wsToken: wsBridge.getToken(),
        mediaToken: wsBridge.getMediaToken(),
        defaultSessionId: sid,
        supportsSelectionOnlySync: true,
      },
      sid,
      {
        onSnapshot: (snap, meta) => {
          receivedSnaps.push({
            content: snap.content,
            rev: snap.revision,
            isSelfEcho: Boolean(meta?.isSelfEcho),
          });
        },
        onTransportKind: () => undefined,
        onError: () => undefined,
      }
    );

    try {
      await transport.start();
      transport.scheduleSync({
        docId: initial.docId,
        expectedRevision: initial.revision,
        content: '# 第一节\n\n第一句输入。\n',
      });
      expect(transport.hasUnsentSyncFor(initial.docId)).toBe(true);
      await transport.flushPendingSync();
      expect(transport.hasUnsentSyncFor(initial.docId)).toBe(false);

      // Wait for auto-save broadcast -> must be recognized as `isSelfEcho: true`!
      await new Promise((r) => setTimeout(r, 110));
      const rev2Snaps = receivedSnaps.filter((s) => s.rev === 'rev-2');
      expect(rev2Snaps.length).toBeGreaterThanOrEqual(1);
      expect(rev2Snaps.every((s) => s.isSelfEcho)).toBe(true);
    } finally {
      transport.destroy();
      await wsBridge.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('silences per-letter IME preedit updates until compositionend and preserves mid-article cursor offset on external setContent', async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    expect(computeMappedCharOffset('第一段文字\n第二段文字', '第一段文字\n第二段扩充文字', 3)).toBe(3);
    expect(computeMappedCharOffset('标题\n正文段落内容', '新长标题\n正文段落内容', 5)).toBe(7);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const emittedBodies: string[] = [];

    const initialMd = '# 第六章\n\n第一段正在输入的正文。\n\n第二段中段文字。\n\n第三段末尾占位文字。\n';

    const renderCanvas = (md: string) =>
      act(() => {
        root.render(
          React.createElement(I18nProvider, {
            locale: 'zh-CN',
            children: React.createElement(WysiwygCanvas, {
              docId: 'doc_ime_cursor_guard',
              fullMarkdown: md,
              bodyMarkdown: md,
              cjkVisualSpacing: false,
              onBodyChange: (next) => emittedBodies.push(next),
              onSelectionChange: () => undefined,
              onPinSelection: () => undefined,
              onQuickAiAction: () => undefined,
              onRequestRefinedSelection: () => undefined,
            }),
          })
        );
      });

    try {
      renderCanvas(initialMd);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      const pmEl = container.querySelector('.ProseMirror') as HTMLElement;
      expect(pmEl).toBeTruthy();

      // 1. Start IME composition -> intermediate pinyin mutations MUST NOT emit `onBodyChange`!
      await act(async () => {
        const firstP = pmEl.querySelectorAll('p')[0]!;
        pmEl.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
        firstP.textContent = "第一段正在输入的正文。d'dan";
        await new Promise((r) => setTimeout(r, 40));
        expect(emittedBodies).toHaveLength(0);

        const refreshedFirstP = pmEl.querySelectorAll('p')[0]!;
        refreshedFirstP.textContent = '第一段正在输入的正文。但师父';
        pmEl.dispatchEvent(
          new CompositionEvent('compositionend', { bubbles: true, data: '但师父' })
        );
        await new Promise((r) => setTimeout(r, 70));
      });

      expect(emittedBodies).toHaveLength(1);
      expect(emittedBodies[0]).toContain('但师父');
      expect(emittedBodies[0]).not.toContain("d'dan");

      // 2. Place caret in paragraph 1, then apply a genuine external update to paragraph 3 ->
      //    caret MUST remain anchored inside paragraph 1 instead of jumping to document end!
      act(() => {
        pmEl.focus();
        const p1 = pmEl.querySelectorAll('p')[0]!;
        const range = document.createRange();
        range.setStart(p1.firstChild!, 3);
        range.setEnd(p1.firstChild!, 3);
        const domSel = window.getSelection()!;
        domSel.removeAllRanges();
        domSel.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      const externalUpdatedMd =
        '# 第六章\n\n第一段正在输入的正文。但师父\n\n第二段中段文字。\n\n第三段末尾已被外部AI扩写更新。\n';
      renderCanvas(externalUpdatedMd);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      const anchorNodeAfterExternal = window.getSelection()?.anchorNode;
      const newFirstP = pmEl.querySelectorAll('p')[0]!;
      if (anchorNodeAfterExternal && pmEl.contains(anchorNodeAfterExternal)) {
        expect(newFirstP.contains(anchorNodeAfterExternal)).toBe(true);
      }
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});
