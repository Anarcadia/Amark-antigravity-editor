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
import {
  isPrivateOrBlockedIp,
  isTunFakeIpAddress,
  resolvePreviewMedia,
} from '../src/server/mediaResolver.js';
import {
  MarkdownImage,
  buildLoopbackMediaUrl,
  parseObsidianMarkdownAlt,
} from '../src/ui/extensions/markdownImage.js';
import {
  RawMarkdownBlock,
  RawMarkdownInline,
  parseObsidianEmbed,
} from '../src/ui/extensions/markdownPassthrough.js';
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

  it('resolves Obsidian shortest-path ![[bare.jpg]] in singular attachment/, vault root, custom .obsidian/app.json attachmentFolderPath, and CRLF host-mounted files while keeping strict sandbox', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-obsidian-media-'));
    const codeWsRoot = path.join(tmpDir, 'CodeWorkspace');
    const vaultRoot = path.join(tmpDir, 'ObsidianVault');
    const dotObsidian = path.join(vaultRoot, '.obsidian');
    const vaultAttachmentDir = path.join(vaultRoot, 'attachment'); // singular `attachment`!
    const customAttachDir = path.join(vaultRoot, '99-Assets', 'CustomBox');
    const deepArchiveDir = path.join(vaultRoot, '01-Archive', '2026-12');
    const noteSubDir = path.join(vaultRoot, 'Projects', 'Facade', 'Logs');
    const localNoteAttachDir = path.join(noteSubDir, 'attachment');
    const outsideVaultSecretDir = path.join(tmpDir, 'OutsideVault');
    const dataDir = path.join(tmpDir, 'data');

    for (const d of [
      codeWsRoot,
      dotObsidian,
      vaultAttachmentDir,
      customAttachDir,
      deepArchiveDir,
      localNoteAttachDir,
      outsideVaultSecretDir,
      dataDir,
    ]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // Configure `.obsidian/app.json` custom attachmentFolderPath
    fs.writeFileSync(
      path.join(dotObsidian, 'app.json'),
      JSON.stringify({ attachmentFolderPath: '99-Assets/CustomBox' }),
      'utf8'
    );

    const vaultAttachImg = path.join(vaultAttachmentDir, '立面逐层噪声曲线_昼间效果.jpg');
    const localAttachImg = path.join(localNoteAttachDir, '局部节点详图.png');
    const customCfgImg = path.join(customAttachDir, 'custom_cfg_plot.png');
    const deepNestedImg = path.join(deepArchiveDir, 'deep_shortest_path.png');
    const outsideImg = path.join(outsideVaultSecretDir, 'secret_outside.png');

    for (const f of [vaultAttachImg, localAttachImg, customCfgImg, deepNestedImg, outsideImg]) {
      fs.writeFileSync(f, TINY_PNG);
    }

    const notePath = path.join(noteSubDir, '升级说明.md');
    // Write with Windows CRLF `\r\n` to also verify CRLF-on-disk vs LF-from-host matching!
    const crlfNoteContent = [
      '# 功能亮点',
      '',
      '![[立面逐层噪声曲线_昼间效果.jpg]]',
      '',
      '![[局部节点详图.png]]',
      '',
    ].join('\r\n');
    fs.writeFileSync(notePath, crlfNoteContent, 'utf8');

    // Open external Obsidian note while active workspace is an unrelated `CodeWorkspace`!
    const store = new DocumentStore({ dataDir, workspaceDir: codeWsRoot });
    const sid = 'sess_obsidian_vault';
    const snap = store.openFile(notePath, {
      sessionId: sid,
      allowOutsideWorkspace: true,
    });

    try {
      // 1. Bare filename in Vault-level singular `attachment/` resolves cleanly even 3 levels deep & outside `CodeWorkspace`!
      const resVaultAttach = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: snap.docId,
        src: '立面逐层噪声曲线_昼间效果.jpg',
      });
      expect(resVaultAttach.ok).toBe(true);
      if (resVaultAttach.ok) {
        expect(resVaultAttach.mimeType).toBe('image/jpeg');
        expect(resVaultAttach.buffer.equals(TINY_PNG)).toBe(true);
      }

      // 2. Leading-slash Obsidian vault-absolute syntax `![[/attachment/立面逐层噪声曲线_昼间效果.jpg]]` also resolves!
      const resVaultLeadingSlash = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: snap.docId,
        src: '/attachment/立面逐层噪声曲线_昼间效果.jpg',
      });
      expect(resVaultLeadingSlash.ok).toBe(true);

      // 3. Bare filename in note-sibling singular `attachment/` resolves!
      const resLocalAttach = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: snap.docId,
        src: '局部节点详图.png',
      });
      expect(resLocalAttach.ok).toBe(true);

      // 4. Bare filename in `.obsidian/app.json` -> `attachmentFolderPath` (`99-Assets/CustomBox`) resolves!
      const resCustomCfg = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: snap.docId,
        src: 'custom_cfg_plot.png',
      });
      expect(resCustomCfg.ok).toBe(true);

      // 5. Bare filename in arbitrary nested Vault folder resolves via bounded shortest-path search!
      const resDeep = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: snap.docId,
        src: 'deep_shortest_path.png',
      });
      expect(resDeep.ok).toBe(true);

      // 6. Security check: image outside the Obsidian Vault & workspace is STILL strictly rejected with 404!
      const resOutside = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: snap.docId,
        src: '../../../../OutsideVault/secret_outside.png',
      });
      expect(resOutside.ok).toBe(false);
      if (!resOutside.ok) {
        expect(resOutside.status).toBe(404);
      }
      const resOutsideBare = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: snap.docId,
        src: 'secret_outside.png',
      });
      expect(resOutsideBare.ok).toBe(false);

      // 7. Windows CRLF `.md` file opened via `antigravity-file://` (host delivering LF-normalized text)
      //    matches local disk path instead of falling back to `filePath: null`, so relative images still work!
      const vaultStore = new DocumentStore({ dataDir, workspaceDir: vaultRoot });
      const lfFromHost = crlfNoteContent.replace(/\r\n/g, '\n');
      const mountedSnap = vaultStore.mountVirtualHostFile({
        sessionId: 'sess_win_crlf_viewer',
        resourceUri: 'antigravity-file://win-uuid/升级说明.md',
        name: '升级说明.md',
        content: lfFromHost,
      });
      expect(mountedSnap.filePath).not.toBeNull();
      const resMountedImg = await resolvePreviewMedia(vaultStore, {
        sessionId: 'sess_win_crlf_viewer',
        docId: mountedSnap.docId,
        src: '立面逐层噪声曲线_昼间效果.jpg',
      });
      expect(resMountedImg.ok).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports Obsidian WxH embeds, escaped table pipes ![[img\\|300]], and Markdown ![Alt|360](src) sizing with lossless roundtrip', () => {
    expect(parseObsidianEmbed('![[立面逐层噪声曲线_昼间效果.jpg]]')).toEqual({
      target: '立面逐层噪声曲线_昼间效果.jpg',
      alt: '立面逐层噪声曲线_昼间效果.jpg',
      widthPx: null,
      heightPx: null,
      isImage: true,
      isCanvas: false,
    });
    expect(parseObsidianEmbed('![[chart.png|640x480]]')).toEqual({
      target: 'chart.png',
      alt: 'chart.png',
      widthPx: 640,
      heightPx: 480,
      isImage: true,
      isCanvas: false,
    });
    expect(parseObsidianEmbed('![[chart.png\\|320]]')).toEqual({
      target: 'chart.png',
      alt: 'chart.png',
      widthPx: 320,
      heightPx: null,
      isImage: true,
      isCanvas: false,
    });
    expect(parseObsidianMarkdownAlt('架构示意图|360')).toEqual({
      displayAlt: '架构示意图',
      widthPx: 360,
      heightPx: null,
    });

    const mdWithObsidianSizing = [
      '# 视觉尺寸测试',
      '',
      '![架构示意图|360](attachment/arch.png)',
      '',
      '![[立面逐层噪声曲线_昼间效果.jpg|640x480]]',
      '',
    ].join('\n');

    const hostEl = document.createElement('div');
    const editor = new Editor({
      element: hostEl,
      extensions: [
        StarterKit,
        MarkdownImage.configure({
          getMediaContext: () => ({
            wsPort: 54321,
            wsToken: 'tok_abc',
            filePath: '/Users/test/Vault/note.md',
          }),
        }),
        RawMarkdownBlock,
        RawMarkdownInline.configure({
          getMediaContext: () => ({
            wsPort: 54321,
            wsToken: 'tok_abc',
            filePath: '/Users/test/Vault/note.md',
          }),
        }),
      ],
      content: markdownBodyToHtml(mdWithObsidianSizing),
    });

    try {
      const imgs = hostEl.querySelectorAll('img.vmark-inline-img');
      expect(imgs.length).toBe(2);
      const mdImg = imgs[0] as HTMLImageElement;
      const wikiImg = imgs[1] as HTMLImageElement;

      expect(mdImg.alt).toBe('架构示意图');
      expect(mdImg.style.maxWidth).toBe('360px');

      expect(wikiImg.style.width).toBe('640px');
      expect(wikiImg.style.height).toBe('480px');

      // Lossless Markdown serialization keeps exact original `![架构示意图|360](...)` and `![[...|640x480]]`!
      expect(htmlToMarkdownBody(editor.getHTML())).toBe(mdWithObsidianSizing);
    } finally {
      editor.destroy();
    }
  });

  it('resolves antigravity-file:// docs inside unregistered sibling workspaces (e.g. Writing/... alongside Root) so relative local images render cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-sibling-host-'));
    const wsRoot = path.join(tmpDir, 'Root');
    const siblingArticleDir = path.join(
      tmpDir,
      'Writing',
      '作品集',
      '公众号归档',
      '忒修斯的船板',
      '2026-11-24-wechat-补丁演示'
    );
    const siblingImgDir = path.join(siblingArticleDir, 'images');
    const dataDir = path.join(tmpDir, 'data');

    fs.mkdirSync(wsRoot, { recursive: true });
    fs.mkdirSync(siblingImgDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    const img1Path = path.join(siblingImgDir, 'img-01-默认莫兰迪：实机全景！.jpg');
    const img9Path = path.join(siblingImgDir, 'img-09.png');
    fs.writeFileSync(img1Path, TINY_PNG);
    fs.writeFileSync(img9Path, TINY_PNG);

    const articleName = '2026-11-24-wechat-补丁演示.md';
    const articlePath = path.join(siblingArticleDir, articleName);
    const articleContent = [
      '# 补丁演示',
      '',
      '![全景](images/img-01-默认莫兰迪：实机全景！.jpg)',
      '',
      '![统计](images/img-09.png)',
      '',
    ].join('\n');
    fs.writeFileSync(articlePath, articleContent, 'utf8');

    // Active session workspace is `Root`, and `Writing` is NOT registered in `projects.json` or `recentFiles`!
    const store = new DocumentStore({
      dataDir,
      workspaceDir: wsRoot,
      env: { HOME: tmpDir, USERPROFILE: tmpDir },
    });
    const sid = 'sess_sibling_viewer';
    try {
      const mountedSnap = store.mountVirtualHostFile({
        sessionId: sid,
        resourceUri: `antigravity-file://opaque-uuid-123/${encodeURIComponent(articleName)}`,
        name: articleName,
        content: articleContent,
      });

      // Must resolve to real local disk path instead of falling back to virtual `antigravity-file://` (`filePath: null`)!
      expect(mountedSnap.filePath).toBe(articlePath);
      expect(mountedSnap.docId.startsWith('doc_')).toBe(true);

      // Both UTF-8 CJK relative path & ASCII relative path resolve via `/amark-media` context!
      const resCjk = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: mountedSnap.docId,
        src: 'images/img-01-默认莫兰迪：实机全景！.jpg',
      });
      expect(resCjk.ok).toBe(true);
      if (resCjk.ok) {
        expect(resCjk.mimeType).toBe('image/jpeg');
        expect(resCjk.buffer.equals(TINY_PNG)).toBe(true);
      }

      const resAscii = await resolvePreviewMedia(store, {
        sessionId: sid,
        docId: mountedSnap.docId,
        src: 'images/img-09.png',
      });
      expect(resAscii.ok).toBe(true);
      if (resAscii.ok) {
        expect(resAscii.mimeType).toBe('image/png');
        expect(resAscii.buffer.equals(TINY_PNG)).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves raw UTF-8 Chinese image paths without percent-encoding and recovers CJK-punctuation-flanked bold spans on WYSIWYG roundtrip', () => {
    const originalBody = [
      '# 排版与图片保真测试',
      '',
      '![实机切片](images/img-03-实机局部切片：三层字体职责与混排细节！.jpg)',
      '',
      '![保留百分号空格](images/2026-11-29/01%20插图.png)',
      '',
      '![尖括号空格](<images/my photo 01.png>)',
      '',
      '除了挑字体和调字重，补丁在浅色纸面模式下还加入了一层非常克制的**「活字微润墨」效果**。',
      '',
      '另外，**「重点」**是必须保留加粗，而手动转义的\\*\\*「非粗体」\\*\\*不应误改。',
      '',
    ].join('\n');

    const html = markdownBodyToHtml(originalBody);
    expect(html).toContain('<strong>「活字微润墨」效果</strong>');
    expect(html).toContain('<strong>「重点」</strong>');
    expect(html).not.toContain('<strong>「非粗体」</strong>');

    const hostEl = document.createElement('div');
    const editor = new Editor({
      element: hostEl,
      extensions: [
        StarterKit,
        MarkdownImage.configure({
          getMediaContext: () => ({
            wsPort: 54321,
            wsToken: 'tok_utf8',
            filePath: '/Users/test/Writing/article.md',
          }),
        }),
      ],
      content: html,
    });

    try {
      const imgs = hostEl.querySelectorAll('img.vmark-inline-img');
      expect(imgs.length).toBe(3);
      expect((imgs[0] as HTMLImageElement).dataset.markdownSrc).toBe(
        'images/img-03-实机局部切片：三层字体职责与混排细节！.jpg'
      );
      expect((imgs[1] as HTMLImageElement).dataset.markdownSrc).toBe(
        'images/2026-11-29/01%20插图.png'
      );

      const savedMd = htmlToMarkdownBody(editor.getHTML());
      expect(savedMd).toContain(
        '![实机切片](images/img-03-实机局部切片：三层字体职责与混排细节！.jpg)'
      );
      expect(savedMd).not.toContain('%E5%AE%9E%E6%9C%BA');
      expect(savedMd).toContain('![保留百分号空格](images/2026-11-29/01%20插图.png)');
      expect(savedMd).toContain('![尖括号空格](<images/my photo 01.png>)');
      expect(savedMd).toContain('非常克制的**「活字微润墨」效果**。');
      expect(savedMd).toContain('**「重点」**是必须保留加粗');
      expect(savedMd).toContain('\\*\\*「非粗体」\\*\\*');
    } finally {
      editor.destroy();
    }
  });

  it('renders all images & captions inside multi-column HTML <table> galleries losslessly, recognizes TUN Fake-IPs safely, and streams >1MB images in <512KB RPC chunks', async () => {
    // 1. TUN Fake-IP classifier keeps raw private IP check intact while recognizing IPv4 & SIIT IPv6 Fake-IPs
    expect(isPrivateOrBlockedIp('198.18.4.3')).toBe(true);
    expect(isTunFakeIpAddress('198.18.4.3')).toBe(true);
    expect(isTunFakeIpAddress('198.19.255.10')).toBe(true);
    expect(isTunFakeIpAddress('::ffff:0:c612:403')).toBe(true);
    expect(isTunFakeIpAddress('::ffff:198.18.4.3')).toBe(true);
    expect(isTunFakeIpAddress('127.0.0.1')).toBe(false);
    expect(isTunFakeIpAddress('192.168.1.1')).toBe(false);
    expect(isTunFakeIpAddress('10.0.0.1')).toBe(false);

    // 2. HTML `<table width="100%">` 2-column theme gallery with 4 images & indented `<p>` descriptions
    const readmeGalleryMd = [
      '# Theme Gallery',
      '',
      '<table width="100%">',
      '  <tr>',
      '    <td width="50%" valign="top">',
      '      <a href="assets/meadow.png"><img src="assets/meadow.png" width="100%" alt="Meadow" /></a>',
      '      <p><b><code>🌱</code> 草墨石砚</b> — 清爽现代风<br/>细腻描述一。</p>',
      '    </td>',
      '    <td width="50%" valign="top">',
      '      <a href="assets/forest.png"><img src="assets/forest.png" width="100%" alt="Forest" /></a>',
      '      <p><b><code>🌲</code> 幽林深色</b> — 草木夜间风<br/>细腻描述二。</p>',
      '    </td>',
      '  </tr>',
      '  <tr>',
      '    <td width="50%" valign="top">',
      '      <a href="assets/morandi.png"><img src="assets/morandi.png" width="100%" alt="Morandi" /></a>',
      '      <p><b><code>MO</code> 莫兰迪色</b> — 古典矿物风。</p>',
      '    </td>',
      '    <td width="50%" valign="top">',
      '      <a href="assets/dark.png"><img src="assets/dark.png" width="100%" alt="Dark" /><script>window.__xss = 1;</script></a>',
      '      <p><b><code>🌙</code> 深色模式</b> — 审阅对比风。</p>',
      '    </td>',
      '  </tr>',
      '</table>',
      '',
    ].join('\n');

    const hostEl = document.createElement('div');
    const editor = new Editor({
      element: hostEl,
      extensions: [
        StarterKit,
        MarkdownImage,
        RawMarkdownBlock.configure({
          getMediaContext: () => ({
            wsPort: 55111,
            mediaToken: 'tok_gallery',
            filePath: '/tmp/theme/README.md',
          }),
        }),
        RawMarkdownInline,
      ],
      content: markdownBodyToHtml(readmeGalleryMd),
    });

    try {
      const previewImgs = hostEl.querySelectorAll('.vmark-html-preview img.vmark-inline-img');
      expect(previewImgs.length).toBe(4);
      expect(hostEl.querySelector('.vmark-html-preview script')).toBeNull();
      expect(hostEl.querySelector('.vmark-html-preview')?.textContent).toContain('草墨石砚');
      expect(hostEl.querySelector('.vmark-html-preview')?.textContent).toContain('幽林深色');

      // Saving back to Markdown is 100% byte-for-byte lossless with ZERO `data-amark-raw-inline` leak!
      const savedGalleryMd = htmlToMarkdownBody(editor.getHTML());
      expect(savedGalleryMd.trim()).toBe(readmeGalleryMd.trim());
      expect(savedGalleryMd).not.toContain('data-amark-raw-inline');
    } finally {
      editor.destroy();
    }

    // 3. Multi-MB (`1.3 MB` > `512 KB`) PNG streams cleanly in `< 512 KB` chunks over `amark_app_read_media` RPC!
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-chunk-media-'));
    const wsDir = path.join(tmpDir, 'ws');
    const assetsDir = path.join(wsDir, 'assets');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    // Construct a 1.3 MB buffer starting with valid PNG magic bytes
    const largePng = Buffer.alloc(1300 * 1024, 0x42);
    TINY_PNG.copy(largePng, 0);
    fs.writeFileSync(path.join(assetsDir, 'huge-preview.png'), largePng);
    const readmePath = path.join(wsDir, 'README.md');
    fs.writeFileSync(readmePath, '# Demo\n\n![](assets/huge-preview.png)\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
    const snap = store.openFile(readmePath, { sessionId: 'sess_chunk_img' });
    const mcpServer = createAmarkMcpServer({
      store,
      resolveHtml: () => '<html></html>',
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const c0 = await client.callTool({
        name: 'amark_app_read_media',
        arguments: {
          sessionId: 'sess_chunk_img',
          docId: snap.docId,
          src: 'assets/huge-preview.png',
          chunkIndex: 0,
        },
      });
      const sc0 = c0.structuredContent as {
        ok: boolean;
        mimeType: string;
        base64: string;
        chunkIndex: number;
        totalChunks: number;
        totalBytes: number;
      };
      expect(sc0.ok).toBe(true);
      expect(sc0.totalChunks).toBe(3);
      expect(sc0.totalBytes).toBe(largePng.byteLength);
      // Every single chunk's JSON response stays strictly under Antigravity's 1 MiB IPC limit!
      expect(sc0.base64.length).toBeLessThan(750 * 1024);

      const parts: Buffer[] = [Buffer.from(sc0.base64, 'base64')];
      for (let idx = 1; idx < sc0.totalChunks; idx += 1) {
        const ci = await client.callTool({
          name: 'amark_app_read_media',
          arguments: {
            sessionId: 'sess_chunk_img',
            docId: snap.docId,
            src: 'assets/huge-preview.png',
            chunkIndex: idx,
          },
        });
        const sci = ci.structuredContent as { ok: boolean; base64: string };
        expect(sci.ok).toBe(true);
        parts.push(Buffer.from(sci.base64, 'base64'));
      }
      expect(Buffer.concat(parts).equals(largePng)).toBe(true);
    } finally {
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
