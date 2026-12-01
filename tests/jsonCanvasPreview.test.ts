// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeCanvasBounds,
  computeCanvasEdgeGeometries,
  parseJsonCanvas,
  renderCanvasTextMarkdownSafe,
} from '../src/shared/jsonCanvas.js';
import {
  markdownBodyToHtml,
  htmlToMarkdownBody,
} from '../src/shared/markdownCodec.js';
import { parseObsidianEmbed } from '../src/ui/extensions/markdownPassthrough.js';
import {
  buildJsonCanvasBoardDom,
  mountJsonCanvasCard,
} from '../src/ui/components/JsonCanvasPreview.js';
import { DocumentStore } from '../src/server/documentStore.js';
import { WsBridgeServer } from '../src/server/wsBridge.js';
import { resolvePreviewCanvas } from '../src/server/mediaResolver.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('JSON Canvas Spec 1.0 parser, geometry & XSS-safe markdown', () => {
  it('parses all 4 node types, BOM, preset & hex colors, defaults toEnd=arrow, and computes 4-side cubic Bézier edges', () => {
    const sample = '\uFEFF' + JSON.stringify({
      nodes: [
        {
          id: 'grp1',
          type: 'group',
          x: -100,
          y: -80,
          width: 900,
          height: 500,
          label: '核心架构',
          color: '4',
        },
        {
          id: 'txt1',
          type: 'text',
          x: 0,
          y: 0,
          width: 300,
          height: 160,
          color: '#3b82f6',
          text: '# 标题\n- [x] 完成项\n- 普通项 `code` **粗体**',
        },
        {
          id: 'file1',
          type: 'file',
          x: 420,
          y: 0,
          width: 320,
          height: 200,
          file: 'attachments/arch.png',
          subpath: '#overview',
        },
        {
          id: 'lnk1',
          type: 'link',
          x: 420,
          y: 260,
          width: 320,
          height: 110,
          url: 'https://jsoncanvas.org/spec/1.0/',
          color: '6',
        },
      ],
      edges: [
        {
          id: 'e1',
          fromNode: 'txt1',
          fromSide: 'right',
          toNode: 'file1',
          toSide: 'left',
          label: '数据流',
          color: '2',
        },
        {
          id: 'e2',
          fromNode: 'file1',
          // Omit fromSide / toSide -> auto-infer bottom -> top
          fromEnd: 'arrow',
          toNode: 'lnk1',
          toEnd: 'arrow',
        },
        {
          id: 'e-dangling',
          fromNode: 'txt1',
          toNode: 'missing-node',
        },
      ],
    });

    const res = parseJsonCanvas(sample);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.canvas.nodes).toHaveLength(4);
    expect(res.canvas.edges).toHaveLength(2); // dangling edge stripped
    expect(res.canvas.edges[0].fromEnd).toBe('none');
    expect(res.canvas.edges[0].toEnd).toBe('arrow');

    const bounds = computeCanvasBounds(res.canvas.nodes);
    expect(bounds.width).toBeGreaterThanOrEqual(900);
    expect(bounds.height).toBeGreaterThanOrEqual(500);

    const geoms = computeCanvasEdgeGeometries(res.canvas.nodes, res.canvas.edges, bounds);
    expect(geoms).toHaveLength(2);
    expect(geoms[0].fromSide).toBe('right');
    expect(geoms[0].toSide).toBe('left');
    expect(geoms[0].pathD).toMatch(/^M [\d.-]+ [\d.-]+ C /);
    expect(geoms[0].toArrowPoints).toBeTruthy();
    expect(geoms[0].fromArrowPoints).toBeNull();

    // Auto-inferred vertical side + bidirectional arrows
    expect(geoms[1].fromSide).toBe('bottom');
    expect(geoms[1].toSide).toBe('top');
    expect(geoms[1].fromArrowPoints).toBeTruthy();
    expect(geoms[1].toArrowPoints).toBeTruthy();
  });

  it('rejects malformed JSON and escapes all HTML/script injections in text nodes', () => {
    const bad = parseJsonCanvas('{not valid json');
    expect(bad.ok).toBe(false);

    const rendered = renderCanvasTextMarkdownSafe(
      '# Hello <img src=x onerror=alert(1)>\n<script>evil()</script>\n**safe** `<span>lit</span>`'
    );
    expect(rendered).not.toContain('<script>');
    expect(rendered).not.toContain('<img');
    expect(rendered).toContain('&lt;script&gt;');
    expect(rendered).toContain('<strong>safe</strong>');
    expect(rendered).toContain('<code class="vmark-canvas-md-code">&lt;span&gt;lit&lt;/span&gt;</code>');
  });
});

describe('Obsidian .canvas embed parsing & 100% lossless Markdown roundtrip', () => {
  it('recognizes .canvas embeds with optional alias and WxH dimensions', () => {
    const p1 = parseObsidianEmbed('![[architecture.canvas]]');
    expect(p1.isCanvas).toBe(true);
    expect(p1.isImage).toBe(false);
    expect(p1.target).toBe('architecture.canvas');

    const p2 = parseObsidianEmbed('![[boards/system.canvas|系统白板|640x420]]');
    expect(p2.isCanvas).toBe(true);
    expect(p2.target).toBe('boards/system.canvas');
    expect(p2.alt).toBe('系统白板');
    expect(p2.widthPx).toBe(640);
    expect(p2.heightPx).toBe(420);
  });

  it('preserves ![[xxx.canvas]] byte-for-byte across WYSIWYG HTML roundtrip (standalone & inside Callout)', () => {
    const src = [
      '# 架构白板',
      '',
      '![[architecture.canvas]]',
      '',
      '> [!info] 内嵌白板',
      '> ![[boards/flow.canvas|业务流|600x380]]',
      '',
    ].join('\n');

    const html = markdownBodyToHtml(src);
    expect(html).toContain('data-amark-raw-inline=');
    expect(html).toContain('data-amark-raw-kind="obsidian_embed"');

    const roundtripped = htmlToMarkdownBody(html);
    expect(roundtripped.trim()).toBe(src.trim());
  });
});

describe('Backend sandboxed resolvePreviewCanvas (Vault shortest-path, security guards & image rewrite)', () => {
  it('resolves Obsidian shortest-path bare .canvas via Vault BFS, rewrites sibling images, and blocks traversal/non-canvas/UNC', () => {
    const vault = makeTempDir('amark-canvas-vault-');
    const outside = makeTempDir('amark-canvas-outside-');

    fs.mkdirSync(path.join(vault, '.obsidian'), { recursive: true });
    fs.mkdirSync(path.join(vault, 'notes'), { recursive: true });
    fs.mkdirSync(path.join(vault, 'boards', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(vault, 'boards', 'sub', 'diagram.png'), Buffer.from([137, 80, 78, 71]));

    const mdPath = path.join(vault, 'notes', 'index.md');
    fs.writeFileSync(mdPath, '![[roadmap.canvas]]\n', 'utf8');

    const canvasPath = path.join(vault, 'boards', 'sub', 'roadmap.canvas');
    fs.writeFileSync(
      canvasPath,
      JSON.stringify({
        nodes: [
          { id: 'n1', type: 'text', x: 0, y: 0, width: 260, height: 120, text: '起点' },
          { id: 'n2', type: 'file', x: 340, y: 0, width: 280, height: 180, file: 'diagram.png' },
        ],
        edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2', label: '参考图' }],
      }),
      'utf8'
    );

    const secretPath = path.join(vault, 'notes', 'secret.json');
    fs.writeFileSync(secretPath, '{"secret":true}', 'utf8');
    const outsideCanvas = path.join(outside, 'escape.canvas');
    fs.writeFileSync(outsideCanvas, '{"nodes":[],"edges":[]}', 'utf8');

    const dataDir = makeTempDir('amark-canvas-data-');
    const store = new DocumentStore({ dataDir, workspaceDir: vault });
    const snap = store.openFile(mdPath, { sessionId: 'sess-canvas' });

    // 1. Bare shortest-path lookup inside nested Vault directory
    const okBare = resolvePreviewCanvas(store, {
      sessionId: 'sess-canvas',
      docId: snap.docId,
      docPath: mdPath,
      src: 'roadmap.canvas',
    });
    expect(okBare.ok).toBe(true);
    if (okBare.ok) {
      expect(okBare.displayPath).toBe('boards/sub/roadmap.canvas');
      expect(okBare.canvas.nodes).toHaveLength(2);
      const fileNode = okBare.canvas.nodes[1];
      expect(fileNode.type).toBe('file');
      if (fileNode.type === 'file') {
        // Sibling image inside boards/sub is safely rewritten relative to vault/doc or preserved for /amark-media
        expect(fileNode.resolvedMediaSrc).toBeTruthy();
        expect(path.isAbsolute(fileNode.resolvedMediaSrc!)).toBe(false);
      }
    }

    // 2. Vault-absolute `/boards/sub/roadmap.canvas`
    const okVaultAbs = resolvePreviewCanvas(store, {
      sessionId: 'sess-canvas',
      docId: snap.docId,
      docPath: mdPath,
      src: '/boards/sub/roadmap.canvas',
    });
    expect(okVaultAbs.ok).toBe(true);

    // 3. Reject non-.canvas extension
    const nonCanvas = resolvePreviewCanvas(store, {
      sessionId: 'sess-canvas',
      docId: snap.docId,
      docPath: mdPath,
      src: 'secret.json',
    });
    expect(nonCanvas.ok).toBe(false);
    if (!nonCanvas.ok) expect(nonCanvas.status).toBe(404);

    // 4. Reject out-of-vault path traversal & absolute outside path
    const escaped = resolvePreviewCanvas(store, {
      sessionId: 'sess-canvas',
      docId: snap.docId,
      docPath: mdPath,
      src: outsideCanvas,
    });
    expect(escaped.ok).toBe(false);
    if (!escaped.ok) expect(escaped.status).toBe(404);

    // 5. Reject remote URL and UNC share
    const remote = resolvePreviewCanvas(store, {
      sessionId: 'sess-canvas',
      docId: snap.docId,
      docPath: mdPath,
      src: 'https://evil.example/a.canvas',
    });
    expect(remote.ok).toBe(false);

    const unc = resolvePreviewCanvas(store, {
      sessionId: 'sess-canvas',
      docId: snap.docId,
      docPath: mdPath,
      src: '\\\\10.0.0.1\\share\\a.canvas',
    });
    expect(unc.ok).toBe(false);
  });

  it('serves /amark-canvas over authenticated loopback HTTP with ETag 304 and rejects missing token', async () => {
    const vault = makeTempDir('amark-canvas-http-');
    const dataDir = makeTempDir('amark-canvas-http-data-');
    const mdPath = path.join(vault, 'doc.md');
    const canvasPath = path.join(vault, 'demo.canvas');
    fs.writeFileSync(mdPath, '![[demo.canvas]]\n', 'utf8');
    fs.writeFileSync(
      canvasPath,
      JSON.stringify({
        nodes: [{ id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 100, text: 'Hello Canvas' }],
        edges: [],
      }),
      'utf8'
    );

    const store = new DocumentStore({ dataDir, workspaceDir: vault });
    const snap = store.openFile(mdPath, { sessionId: 'sess-http' });
    const bridge = new WsBridgeServer(store);
    const port = await bridge.start();
    const mediaToken = bridge.getMediaToken();

    try {
      const unauth = await fetch(`http://127.0.0.1:${port}/amark-canvas?src=demo.canvas`);
      expect(unauth.status).toBe(403);

      const url = `http://127.0.0.1:${port}/amark-canvas?token=${encodeURIComponent(mediaToken)}&sessionId=sess-http&docId=${encodeURIComponent(snap.docId)}&src=demo.canvas`;
      const res1 = await fetch(url);
      expect(res1.status).toBe(200);
      const etag = res1.headers.get('etag');
      expect(etag).toBeTruthy();
      const body = (await res1.json()) as { ok: boolean; canvas: { nodes: unknown[] } };
      expect(body.ok).toBe(true);
      expect(body.canvas.nodes).toHaveLength(1);

      const res304 = await fetch(url, { headers: { 'If-None-Match': etag! } });
      expect(res304.status).toBe(304);
    } finally {
      await bridge.stop();
    }
  });
});

describe('JsonCanvasPreview DOM board & interactive card mounting', () => {
  it('renders groups, SVG edges + arrowheads + edge labels, text/file/link cards, and triggers Lightbox zoom', async () => {
    const parsed = parseJsonCanvas(
      JSON.stringify({
        nodes: [
          { id: 'g1', type: 'group', x: -20, y: -20, width: 620, height: 260, label: '阶段一', color: '4' },
          { id: 't1', type: 'text', x: 0, y: 20, width: 220, height: 120, text: '## 构思\n- 要点 A', color: '1' },
          { id: 'l1', type: 'link', x: 320, y: 20, width: 240, height: 120, url: 'https://obsidian.md', color: '5' },
        ],
        edges: [
          { id: 'e1', fromNode: 't1', fromSide: 'right', toNode: 'l1', toSide: 'left', label: '关联文档' },
        ],
      })
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const { worldEl, cleanup } = buildJsonCanvasBoardDom(parsed.canvas);
    expect(worldEl.querySelectorAll('.vmark-canvas-node.is-group')).toHaveLength(1);
    expect(worldEl.querySelectorAll('.vmark-canvas-node.is-text')).toHaveLength(1);
    expect(worldEl.querySelectorAll('.vmark-canvas-node.is-link')).toHaveLength(1);
    expect(worldEl.querySelectorAll('.vmark-canvas-edge-path')).toHaveLength(1);
    expect(worldEl.querySelectorAll('.vmark-canvas-edge-arrow')).toHaveLength(1);
    expect(worldEl.querySelector('.vmark-canvas-edge-label')?.textContent).toBe('关联文档');
    expect(worldEl.querySelector('.vmark-canvas-group-label')?.textContent).toBe('阶段一');
    cleanup();

    const host = document.createElement('div');
    const onOpenDiagramLightbox = vi.fn();
    const unmount = mountJsonCanvasCard(host, {
      target: 'boards/plan.canvas',
      alt: '项目白板',
      rawEmbed: '![[boards/plan.canvas|项目白板]]',
      widthPx: null,
      heightPx: null,
      getMediaContext: () => ({
        locale: 'zh-CN',
        fetchCanvasViaRpc: async () => ({
          ok: true,
          displayPath: 'boards/plan.canvas',
          rawJson: '{"nodes":[],"edges":[]}',
          canvas: parsed.canvas,
        }),
        onOpenDiagramLightbox,
      }),
    });

    await vi.waitFor(() => {
      expect(host.querySelector('.vmark-canvas-world')).toBeTruthy();
    });

    expect(host.querySelector('.vmark-canvas-stats')?.textContent).toContain('3 节点');
    const zoomBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('放大')
    );
    expect(zoomBtn).toBeTruthy();
    expect(zoomBtn?.disabled).toBe(false);
    zoomBtn?.click();
    expect(onOpenDiagramLightbox).toHaveBeenCalledTimes(1);
    expect(onOpenDiagramLightbox.mock.calls[0][0].canvasData?.canvas.nodes).toHaveLength(3);

    unmount();
  });
});
