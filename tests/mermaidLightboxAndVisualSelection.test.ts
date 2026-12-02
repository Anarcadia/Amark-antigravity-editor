// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markdownBodyToHtml } from '../src/shared/markdownCodec.js';
import type { SelectionInfo } from '../src/shared/protocol.js';
import { DocumentStore } from '../src/server/documentStore.js';
import { runHookFromPayload } from '../src/hook/index.js';
import { I18nProvider } from '../src/ui/i18n.js';
import { DiagramLightboxModal } from '../src/ui/components/DiagramLightboxModal.js';
import { SelectionBubbleBar } from '../src/ui/components/SelectionBubbleBar.js';
import { MarkdownCodeBlock } from '../src/ui/extensions/markdownCodeBlock.js';
import { __resetMermaidRuntimeForTests } from '../src/ui/utils/mermaidRuntime.js';
import {
  computeLightboxInitialView,
  extractVisualDomSelection,
  prepareLightboxSvg,
  resolveVisualBlockSelectionLines,
} from '../src/ui/utils/diagramSelectionAndSvg.js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('v0.5.0-beta.1: Mermaid Lightbox Blank-Screen Fix & Visual Diagram Text Selection Q&A', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).mermaid;
    __resetMermaidRuntimeForTests();
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = '';
  });

  it('fixes Mermaid Lightbox 0x0 Flex collapse by converting viewBox to explicit pixel width/height, stripping inline max-width, and rekeying duplicate IDs', () => {
    const rawMermaidSvg = [
      '<svg id="amark_mmd_1_abc" width="100%" xmlns="http://www.w3.org/2000/svg" class="flowchart" style="max-width: 248.5px; background-color: transparent;" viewBox="0 0 248.5 1240">',
      '<style>#amark_mmd_1_abc{font-family:sans-serif;}#amark_mmd_1_abc .node rect{fill:#eee;}</style>',
      '<defs><marker id="amark_mmd_1_abc_flowchart-v2-pointEnd"><path d="M 0 0 L 10 5 L 0 10 z"/></marker></defs>',
      '<g><path marker-end="url(#amark_mmd_1_abc_flowchart-v2-pointEnd)" d="M124,90L124,140"/>',
      '<foreignObject width="180" height="80"><div xmlns="http://www.w3.org/1999/xhtml"><span class="nodeLabel"><p>gluProject 投影</p></span></div></foreignObject>',
      '</g></svg>',
    ].join('');

    const prepared = prepareLightboxSvg(rawMermaidSvg, 'lb1');
    expect(prepared.naturalWidth).toBe(249);
    expect(prepared.naturalHeight).toBe(1240);
    expect(prepared.html).toContain('width="249"');
    expect(prepared.html).toContain('height="1240"');
    expect(prepared.html).toContain('width: 249px; height: 1240px; max-width: none; max-height: none; display: block;');
    expect(prepared.html).toContain('background-color: transparent');
    expect(prepared.html).not.toContain('width="100%"');
    expect(prepared.html).not.toContain('max-width: 248.5px');
    // Internal IDs and url(#...) references are cleanly re-scoped together
    expect(prepared.html).toContain('id="amark_mmd_1_abc_lb1"');
    expect(prepared.html).toContain('#amark_mmd_1_abc_lb1 .node rect');
    expect(prepared.html).toContain('id="amark_mmd_1_abc_lb1_flowchart-v2-pointEnd"');
    expect(prepared.html).toContain('url(#amark_mmd_1_abc_lb1_flowchart-v2-pointEnd)');

    // Tall vertical flowchart keeps readable ~100% scale and top-aligns offsetY so top node is visible!
    const initView = computeLightboxInitialView(249, 1240, 960, 640);
    expect(initView.scale).toBe(1);
    expect(initView.offsetY).toBeGreaterThan(250);

    // Wide horizontal diagram scales down cleanly to fit viewport
    const wideView = computeLightboxInitialView(1800, 600, 960, 640);
    expect(wideView.scale).toBeLessThan(0.6);
    expect(wideView.offsetY).toBe(0);
  });

  it('mounts DiagramLightboxModal with non-zero sized SVG, supports text selection + elevated Pin/Ask bubble, and preserves empty-space pan', async () => {
    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const root = createRoot(hostEl);

    const onSelectionChange = vi.fn();
    const onPinSelection = vi.fn();
    const onRequestNewChatAsk = vi.fn();
    const onClose = vi.fn();

    const mdDoc = [
      '# 整体渲染与交互管线',
      '',
      '正文里也提到了 gluProject 投影 这个词（第 3 行诱饵，不应被图表选区误命中）。',
      '',
      '```mermaid',
      'flowchart TD',
      '  A["📌 3D 锚点 anchor_pt[3]"] --> B["📐 gluProject 投影 转成 2D 屏幕坐标"]',
      '  B --> C{"视锥裁剪"}',
      '```',
      '',
    ].join('\n');

    const rawMermaidSvg = [
      '<svg id="amark_mmd_9_xyz" width="100%" style="max-width: 260px;" viewBox="0 0 260 960">',
      '<rect class="bg-rect" x="0" y="0" width="260" height="960" />',
      '<foreignObject width="200" height="70"><div xmlns="http://www.w3.org/1999/xhtml"><span class="nodeLabel"><p id="lb-target-label">gluProject 投影</p></span></div></foreignObject>',
      '</svg>',
    ].join('');

    await act(async () => {
      root.render(
        React.createElement(I18nProvider, {
          locale: 'zh-CN',
          children: React.createElement(DiagramLightboxModal, {
            payload: {
              title: 'Mermaid 图表',
              svgHtml: rawMermaidSvg,
              rawSource:
                'flowchart TD\n  A["📌 3D 锚点 anchor_pt[3]"] --> B["📐 gluProject 投影 转成 2D 屏幕坐标"]\n  B --> C{"视锥裁剪"}',
              visualSource: 'mermaid',
            },
            fullMarkdown: mdDoc,
            canPinSelection: true,
            onSelectionChange,
            onPinSelection,
            onRequestNewChatAsk,
            onClose,
          }),
        })
      );
    });

    const lbSvg = document.body.querySelector('.vmark-diagram-lightbox-canvas svg') as SVGElement | null;
    expect(lbSvg).not.toBeNull();
    expect(lbSvg?.getAttribute('width')).toBe('260');
    expect(lbSvg?.getAttribute('height')).toBe('960');
    expect(lbSvg?.getAttribute('id')).toMatch(/^amark_mmd_9_xyz_lb/);

    // 1. Dragging on non-text `<rect>` initiates pan (`is-dragging`)
    const rectEl = lbSvg!.querySelector('.bg-rect')!;
    act(() => {
      rectEl.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }));
    });
    const canvasWrap = document.body.querySelector('.vmark-diagram-lightbox-canvas')!;
    expect(canvasWrap.classList.contains('is-dragging')).toBe(true);
    act(() => {
      rectEl.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 130 }));
      rectEl.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 140, clientY: 130 }));
    });
    expect(canvasWrap.classList.contains('is-dragging')).toBe(false);

    // 2. PointerDown + native DOM selection on `<p id="lb-target-label">` does NOT hijack pointer for pan,
    //    commits `visualSource: 'mermaid'` selection at Line 7 (inside Mermaid fence, NOT Line 3 decoy!),
    //    and pops elevated read-only `SelectionBubbleBar`!
    const labelP = document.getElementById('lb-target-label')!;
    act(() => {
      labelP.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 120, clientY: 150 }));
    });
    expect(canvasWrap.classList.contains('is-dragging')).toBe(false);

    const range = document.createRange();
    range.selectNodeContents(labelP);
    const domSel = window.getSelection()!;
    domSel.removeAllRanges();
    domSel.addRange(range);

    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
      await new Promise((r) => window.requestAnimationFrame(() => r(undefined)));
    });

    expect(onSelectionChange).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'gluProject 投影',
        isEmpty: false,
        fromLine: 7,
        toLine: 7,
        visualSource: 'mermaid',
      })
    );

    const elevatedAnchor = document.body.querySelector('.vmark-floating-drawer-anchor.is-in-lightbox');
    expect(elevatedAnchor).not.toBeNull();
    expect(elevatedAnchor?.textContent).toContain('Mermaid 图表');
    // Read-only visual bubble hides destructive prose-rewrite actions (`去AI味`, `扩写`, `精翻`)
    expect(elevatedAnchor?.textContent).not.toContain('去AI味');
    expect(elevatedAnchor?.textContent).not.toContain('扩写');
    expect(elevatedAnchor?.textContent).not.toContain('精翻');

    // Clicking Pin and `+ 新对话提问` works directly inside Lightbox
    const pinBtn = elevatedAnchor!.querySelector('.vmark-btn-pin') as HTMLButtonElement;
    const askBtn = elevatedAnchor!.querySelector('.vmark-btn-new-chat-ask') as HTMLButtonElement;
    expect(pinBtn).not.toBeNull();
    expect(askBtn).not.toBeNull();

    act(() => {
      pinBtn.click();
    });
    expect(onPinSelection).toHaveBeenCalledTimes(1);

    act(() => {
      askBtn.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRequestNewChatAsk).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'gluProject 投影',
        visualSource: 'mermaid',
      })
    );

    act(() => {
      root.unmount();
    });
  });

  it('makes in-document .vmark-mermaid-stage focusable (tabIndex=-1), ignores text dblclick for Lightbox, extracts diagram lines, and injects Mermaid context in Hook', async () => {
    (window as unknown as Record<string, unknown>).mermaid = {
      initialize: vi.fn(),
      parse: vi.fn(async () => true),
      render: vi.fn(async (id: string) => ({
        svg: `<svg id="${id}" width="100%" viewBox="0 0 320 200"><foreignObject width="160" height="40"><div><span class="nodeLabel"><p class="mmd-node-p">anchor_pt[3]</p></span></div></foreignObject><rect class="empty-bg" width="20" height="20"/></svg>`,
      })),
    };

    const mdDoc = [
      '# 管线说明',
      '',
      '```mermaid',
      'flowchart TD',
      '  N1["📌 3D 锚点 anchor_pt[3]"] --> N2["投影"]',
      '```',
      '',
    ].join('\n');

    const onOpenLightbox = vi.fn();
    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);

    const editor = new Editor({
      element: hostEl,
      extensions: [
        StarterKit.configure({ blockquote: false, codeBlock: false }),
        MarkdownCodeBlock.configure({
          getRuntimeContext: () => ({
            locale: 'zh-CN',
            onOpenDiagramLightbox: onOpenLightbox,
          }),
        }),
      ],
      content: markdownBodyToHtml(mdDoc),
    });

    try {
      await vi.waitFor(() => {
        expect(hostEl.querySelector('.vmark-mermaid-stage svg')).not.toBeNull();
      });

      const stage = hostEl.querySelector('.vmark-mermaid-stage') as HTMLElement;
      expect(stage.tabIndex).toBe(-1);

      // Double-clicking on text label does NOT pop open Lightbox (allows word selection!)
      const nodeP = stage.querySelector('.mmd-node-p') as HTMLElement;
      nodeP.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(onOpenLightbox).not.toHaveBeenCalled();

      // Double-clicking on non-text background `<rect>` DOES open Lightbox
      const emptyRect = stage.querySelector('.empty-bg') as Element;
      emptyRect.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(onOpenLightbox).toHaveBeenCalledTimes(1);

      // Selecting text inside `.vmark-mermaid-stage` extracts accurate line 5 & `visualSource: 'mermaid'`
      const range = document.createRange();
      range.selectNodeContents(nodeP);
      const domSel = window.getSelection()!;
      domSel.removeAllRanges();
      domSel.addRange(range);

      const extracted = extractVisualDomSelection({
        scopeEl: hostEl,
        fullMarkdown: mdDoc,
      });
      expect(extracted).not.toBeNull();
      expect(extracted?.selInfo).toEqual<SelectionInfo>({
        text: 'anchor_pt[3]',
        isEmpty: false,
        fromLine: 5,
        toLine: 5,
        mode: 'wysiwyg',
        visualSource: 'mermaid',
      });

      // Multi-node cross-line selection that doesn't match a single source line falls back to Mermaid fence span (Lines 3-6)
      const fallbackLines = resolveVisualBlockSelectionLines(
        mdDoc,
        'flowchart TD\n  N1["📌 3D 锚点 anchor_pt[3]"] --> N2["投影"]',
        '跨节点不存在字面量匹配',
        0,
        'mermaid'
      );
      expect(fallbackLines).toEqual({ fromLine: 3, toLine: 6 });

      // Verify Read-Only SelectionBubbleBar hides prose-edit buttons outside Lightbox too
      const bubbleHost = document.createElement('div');
      document.body.appendChild(bubbleHost);
      const bubbleRoot = createRoot(bubbleHost);
      await act(async () => {
        bubbleRoot.render(
          React.createElement(I18nProvider, {
            locale: 'zh-CN',
            children: React.createElement(SelectionBubbleBar, {
              position: {
                anchorTop: 180,
                anchorBottom: 200,
                anchorLeft: 120,
                selKey: 1,
                sel: extracted!.selInfo,
              },
              justPinned: false,
              canPin: true,
              onPin: vi.fn(),
              onAiAction: vi.fn(),
              onRequestRefinedSelection: vi.fn(),
              onRequestNewChatAsk: vi.fn(),
            }),
          })
        );
      });
      expect(bubbleHost.textContent).toContain('Mermaid 图表');
      expect(bubbleHost.textContent).not.toContain('去AI味');
      act(() => {
        bubbleRoot.unmount();
      });

      // Verify DocumentStore + PreInvocation Hook injects explicit Mermaid diagram guidance
      const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-mmd-sel-'));
      const wsDir = path.join(tmpBase, 'ws');
      const dataDir = path.join(tmpBase, 'data');
      fs.mkdirSync(wsDir, { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      try {
        const docPath = path.join(wsDir, 'pipeline.md');
        fs.writeFileSync(docPath, mdDoc, 'utf8');
        const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
        const cid = 'conv_mermaid_qa_1';
        const snap = store.openFile(docPath, { sessionId: cid });

        store.syncFromUi({
          sessionId: cid,
          docId: snap.docId,
          expectedRevision: snap.revision,
          selection: extracted!.selInfo,
          nativeContextActive: false,
        });
        const afterPin = store.addPinnedQuote({
          sessionId: cid,
          selection: extracted!.selInfo,
          nativeContextActive: false,
        });
        expect(afterPin.pinnedQuotes[0]?.visualSource).toBe('mermaid');

        const hookRes = runHookFromPayload(
          {
            conversationId: cid,
            invocationNum: 1,
            workspacePaths: [wsDir],
          },
          'pre-invocation',
          dataDir
        ) as { systemMessage?: string; injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };

        const injectedMsg =
          hookRes.systemMessage ||
          hookRes.injectSteps?.map((s) => s.systemMessage?.systemMessage || '').join('\n') ||
          '';
        expect(injectedMsg).toContain('Mermaid 渲染图表节点文字');
        expect(injectedMsg).toContain('Mermaid 图表节点文字');
        expect(injectedMsg).toContain('anchor_pt[3]');
        expect(injectedMsg).toContain('replace_match');
      } finally {
        fs.rmSync(tmpBase, { recursive: true, force: true });
      }
    } finally {
      editor.destroy();
    }
  });
});
