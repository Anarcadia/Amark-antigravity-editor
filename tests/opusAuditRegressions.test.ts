// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { describe, expect, it } from 'vitest';
import { htmlToMarkdownBody, markdownBodyToHtml } from '../src/shared/markdownCodec.js';
import { MarkdownImage, buildLoopbackMediaUrl } from '../src/ui/extensions/markdownImage.js';
import { RawMarkdownBlock, RawMarkdownInline } from '../src/ui/extensions/markdownPassthrough.js';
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
});
