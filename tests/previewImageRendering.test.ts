// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { describe, expect, it } from 'vitest';
import { DocumentStore } from '../src/server/documentStore.js';
import { WsBridgeServer } from '../src/server/wsBridge.js';
import { createAmarkMcpServer } from '../src/server/mcpServer.js';
import { isPrivateOrBlockedIp, resolvePreviewMedia } from '../src/server/mediaResolver.js';
import { MarkdownImage, buildLoopbackMediaUrl } from '../src/ui/extensions/markdownImage.js';
import { RawMarkdownBlock, RawMarkdownInline } from '../src/ui/extensions/markdownPassthrough.js';
import {
  assessWysiwygCompatibility,
  htmlToMarkdownBody,
  markdownBodyToHtml,
} from '../src/shared/markdownCodec.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

describe('WYSIWYG Preview Local & External Image Rendering + Lossless Roundtrip', () => {
  it('serves relative local images (including external-mounted Clippings docs, CJK/spaces, ETag 304, and SVG sandbox) while blocking path traversal & bad tokens', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-media-test-'));
    const wsRoot = path.join(tmpDir, 'Root');
    const clippingsDir = path.join(tmpDir, 'Clippings');
    const imgSubDir = path.join(clippingsDir, 'images', '2026-11-29', 'post-1');
    const secretOutsideDir = path.join(tmpDir, 'OutsideSecrets');
    const dataDir = path.join(tmpDir, 'data');

    fs.mkdirSync(wsRoot, { recursive: true });
    fs.mkdirSync(imgSubDir, { recursive: true });
    fs.mkdirSync(secretOutsideDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    const pngPath = path.join(imgSubDir, '01 插图.png');
    const svgPath = path.join(imgSubDir, 'diagram.svg');
    const outsidePngPath = path.join(secretOutsideDir, 'secret.png');
    const nonImgPath = path.join(clippingsDir, 'notes.md');

    fs.writeFileSync(pngPath, TINY_PNG);
    fs.writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>', 'utf8');
    fs.writeFileSync(outsidePngPath, TINY_PNG);

    const articlePath = path.join(clippingsDir, '测试剪藏文章.md');
    const mdSource = '# 剪藏标题\n\n![Image](images/2026-11-29/post-1/01%20插图.png)\n';
    fs.writeFileSync(articlePath, mdSource, 'utf8');
    fs.writeFileSync(nonImgPath, '# Non-image secret\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: wsRoot });
    const bridge = new WsBridgeServer(store);
    const port = await bridge.start();
    const token = bridge.getToken();

    try {
      // Open external Clippings document while primary workspace remains `Root`!
      const sid = 'session_clippings_img';
      const snap = store.openFile(articlePath, {
        sessionId: sid,
        allowOutsideWorkspace: true,
      });

      // 1. Bad token -> 403 Forbidden
      const badTokenRes = await fetch(
        `http://127.0.0.1:${port}/amark-media?token=wrong&sessionId=${sid}&docId=${snap.docId}&src=${encodeURIComponent(
          'images/2026-11-29/post-1/01%20插图.png'
        )}`
      );
      expect(badTokenRes.status).toBe(403);

      // 2. Valid token + URL-encoded CJK/space relative path inside external Clippings folder -> 200 image/png!
      const validUrl = buildLoopbackMediaUrl('images/2026-11-29/post-1/01%20插图.png', {
        wsPort: port,
        wsToken: token,
        sessionId: sid,
        docId: snap.docId,
        filePath: snap.filePath,
      })!;
      const okRes = await fetch(validUrl);
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('content-type')).toBe('image/png');
      expect(okRes.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
      const etag = okRes.headers.get('etag');
      expect(etag).toBeTruthy();
      const bodyBytes = Buffer.from(await okRes.arrayBuffer());
      expect(bodyBytes.equals(TINY_PNG)).toBe(true);

      // 3. ETag conditional request -> 304 Not Modified
      const cachedRes = await fetch(validUrl, {
        headers: { 'If-None-Match': etag! },
      });
      expect(cachedRes.status).toBe(304);

      // 4. SVG response includes strict script-blocking Content-Security-Policy header
      const svgUrl = buildLoopbackMediaUrl('images/2026-11-29/post-1/diagram.svg', {
        wsPort: port,
        wsToken: token,
        sessionId: sid,
        docId: snap.docId,
        filePath: snap.filePath,
      })!;
      const svgRes = await fetch(svgUrl);
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get('content-type')).toBe('image/svg+xml');
      expect(svgRes.headers.get('content-security-policy')).toContain("default-src 'none'");

      // 5. Path traversal outside authorized roots (`../OutsideSecrets/secret.png`) -> uniform 404 (no existence oracle, `P1-2`)!
      const traversalRes = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: snap.docId,
        src: '../OutsideSecrets/secret.png',
      });
      expect(traversalRes.ok).toBe(false);
      if (!traversalRes.ok) {
        expect(traversalRes.status).toBe(404);
      }

      // 6. Non-image extension (`notes.md`) -> rejected with uniform 404 before touching fs!
      const nonImgRes = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: snap.docId,
        src: 'notes.md',
      });
      expect(nonImgRes.ok).toBe(false);
      if (!nonImgRes.ok) {
        expect(nonImgRes.status).toBe(404);
      }

      // 7. SSRF guard blocks loopback & RFC1918 IPs
      expect(isPrivateOrBlockedIp('127.0.0.1')).toBe(true);
      expect(isPrivateOrBlockedIp('10.0.0.5')).toBe(true);
      expect(isPrivateOrBlockedIp('192.168.1.1')).toBe(true);
      expect(isPrivateOrBlockedIp('169.254.169.254')).toBe(true);
      expect(isPrivateOrBlockedIp('::1')).toBe(true);
      expect(isPrivateOrBlockedIp('8.8.8.8')).toBe(false);

      // 8. Verify MCP resource `ui://amark/app.html` exposes `resourceDomains` in `_meta.ui.csp`
      //    AND `amark_app_read_media` fallback returns base64 image!
      const mcpServer = createAmarkMcpServer({
        store,
        wsBridge: bridge,
        resolveHtml: () => '<!doctype html><html><head></head><body></body></html>',
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'test-client', version: '1.0.0' });
      await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

      const resRead = await client.readResource({ uri: 'ui://amark/app.html' });
      const uiMeta = (resRead.contents[0] as unknown as { _meta?: { ui?: { csp?: { resourceDomains?: string[] } } } })
        ?._meta?.ui?.csp;
      expect(uiMeta?.resourceDomains).toContain(`http://127.0.0.1:${port}`);

      const rpcMedia = await client.callTool({
        name: 'amark_app_read_media',
        arguments: {
          sessionId: sid,
          docId: snap.docId,
          src: 'images/2026-11-29/post-1/01%20插图.png',
        },
      });
      const sc = rpcMedia.structuredContent as { ok?: boolean; mimeType?: string; base64?: string };
      expect(sc.ok).toBe(true);
      expect(sc.mimeType).toBe('image/png');
      expect(Buffer.from(sc.base64!, 'base64').equals(TINY_PNG)).toBe(true);

      await client.close();
      await mcpServer.close();
    } finally {
      await bridge.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('renders loopback visual img.src in TipTap DOM while preserving 100% original relative Markdown src on serialization', () => {
    const originalBody =
      '# 会阴侧切科普\n\n前文段落。\n\n![Image](images/2026-11-29/x-2106325488105082910/01.png)\n\n后文段落。\n';

    const hostEl = document.createElement('div');
    const editor = new Editor({
      element: hostEl,
      extensions: [
        StarterKit,
        MarkdownImage.configure({
          getMediaContext: () => ({
            wsPort: 54321,
            wsToken: 'tok_secret_123',
            sessionId: 'sess_1',
            docId: 'doc_1',
            filePath: '/Users/test/Documents/Clippings/article.md',
          }),
        }),
      ],
      content: markdownBodyToHtml(originalBody),
    });

    try {
      // 1. Live DOM `<img>` inside editor gets the authenticated loopback `/amark-media` URL!
      const liveImg = hostEl.querySelector('img.vmark-inline-img') as HTMLImageElement | null;
      expect(liveImg).not.toBeNull();
      expect(liveImg!.src).toContain('http://127.0.0.1:54321/amark-media?');
      expect(liveImg!.src).toContain('tok_secret_123');
      expect(liveImg!.dataset.markdownSrc).toBe('images/2026-11-29/x-2106325488105082910/01.png');

      // 2. Serialization (`editor.getHTML()` -> `htmlToMarkdownBody()`) keeps the exact original relative path,
      //    NEVER leaking `http://127.0.0.1:54321/amark-media?...` into the saved Markdown file!
      const serializedMd = htmlToMarkdownBody(editor.getHTML());
      expect(serializedMd).toContain('![Image](images/2026-11-29/x-2106325488105082910/01.png)');
      expect(serializedMd).not.toContain('127.0.0.1');
      expect(serializedMd).not.toContain('amark-media');
    } finally {
      editor.destroy();
    }
  });

  it('preserves mixed-case bare URLs (http://Claude.md), math, footnotes, HTML comments/blocks, ref links, and Obsidian embeds byte-for-byte through TipTap Editor', () => {
    const complexArticle = [
      '# Agent是什么',
      '',
      '大家最常见的就是 http://Claude.md，依托文件的形式记忆上下文信息。',
      '',
      '行内公式 $x_1 * x_2 + \\alpha_i$ 与价格 $100 and $200 共存，外加脚注[^fn1]与引用[论文][ref-paper]。',
      '',
      '![[images/arch.png|480]]',
      '',
      '<!-- 内部批注：切勿丢失此注释 -->',
      '',
      '$$',
      '\\mathcal{L}(\\theta) = \\sum_{i=1}^N (y_i - f_\\theta(x_i))^2',
      '$$',
      '',
      '<details><summary>展开详细推导</summary>这里是折叠块内部文字</details>',
      '',
      '<a href="https://x.com/post/1"><img src="images/statement.png" width="1200" alt="Statement" /></a>',
      '',
      '[ref-paper]: https://arxiv.org/abs/2401.00001',
      '',
      '[^fn1]: 这是脚注的完整原文内容。',
      '',
    ].join('\n');

    expect(assessWysiwygCompatibility(complexArticle, 'zh-CN').safe).toBe(true);

    const hostEl = document.createElement('div');
    const editor = new Editor({
      element: hostEl,
      extensions: [
        StarterKit,
        MarkdownImage,
        RawMarkdownBlock.configure({
          getMediaContext: () => ({
            wsPort: 54321,
            wsToken: 'tok_abc',
            filePath: '/Users/test/Clippings/post.md',
          }),
        }),
        RawMarkdownInline.configure({
          getMediaContext: () => ({
            wsPort: 54321,
            wsToken: 'tok_abc',
            filePath: '/Users/test/Clippings/post.md',
          }),
        }),
      ],
      content: markdownBodyToHtml(complexArticle),
    });

    try {
      // Visual preview renders live `<img>` for both `![[images/arch.png|480]]` AND `<a ...><img .../></a>`!
      const imgs = hostEl.querySelectorAll('img.vmark-inline-img');
      expect(imgs.length).toBe(2);

      // Serialization back to Markdown is 100% byte-for-byte lossless!
      const savedMd = htmlToMarkdownBody(editor.getHTML());
      expect(savedMd).toBe(complexArticle);
    } finally {
      editor.destroy();
    }
  });
});
