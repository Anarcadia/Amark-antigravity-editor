import { computeMarkdownSelectionLines } from '../../shared/markdownCodec.js';
import type { SelectionInfo, VisualSelectionSource } from '../../shared/protocol.js';

export interface PreparedLightboxSvg {
  html: string;
  naturalWidth: number;
  naturalHeight: number;
}

export interface LightboxInitialView {
  scale: number;
  offsetX: number;
  offsetY: number;
}

const clampLightboxScale = (next: number): number =>
  Math.min(4, Math.max(0.25, Number(next.toFixed(2))));

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Re-scopes internal SVG `id` attributes and `#id` / `url(#id)` references on a Mermaid SVG
 * so multiple identical diagrams or a simultaneously open Lightbox clone never collide in `document`.
 */
export function rekeySvgInternalIds(svgHtml: string, suffix: string): string {
  const openTagMatch = /^<svg\b[^>]*>/i.exec(svgHtml.trim());
  if (!openTagMatch) return svgHtml;
  const idMatch = /\bid=(["'])([^"']+)\1/i.exec(openTagMatch[0]);
  if (!idMatch || !idMatch[2]) return svgHtml;

  const oldId = idMatch[2];
  const newId = `${oldId}_${suffix}`;
  const boundaryRe = new RegExp(`${escapeRegExp(oldId)}(?![A-Za-z0-9_-])`, 'g');
  // Also rewrite prefixed child IDs like `amark_mmd_1_abc_flowchart-v2-pointEnd`
  const prefixRe = new RegExp(escapeRegExp(oldId), 'g');
  void boundaryRe;
  return svgHtml.replace(prefixRe, newId);
}

/**
 * Normalizes a Mermaid or standalone `<svg>` for `DiagramLightboxModal`:
 * 1. Extracts natural `viewBox` dimensions (`vbWidth x vbHeight`) or numeric `width`/`height` attributes;
 * 2. Replaces percentage `width="100%"` / missing `height` and Mermaid's inline `max-width: ...px` cap
 *    with explicit pixel `width` & `height` so the SVG never collapses to `0x0` inside an unsized Flex item;
 * 3. Re-keys internal SVG IDs so `<marker>`, `<clipPath>`, and `#svgId` `<style>` rules never collide
 *    with the background `.vmark-mermaid-stage` DOM node.
 */
export function prepareLightboxSvg(svgHtml: string, instanceSuffix: string): PreparedLightboxSvg {
  const trimmed = (svgHtml || '').trim();
  if (!trimmed.toLowerCase().startsWith('<svg')) {
    return { html: svgHtml, naturalWidth: 760, naturalHeight: 520 };
  }

  const rekeyed = rekeySvgInternalIds(trimmed, instanceSuffix);
  const openTagMatch = /^<svg\b[^>]*>/i.exec(rekeyed);
  if (!openTagMatch) {
    return { html: rekeyed, naturalWidth: 760, naturalHeight: 520 };
  }

  const openTag = openTagMatch[0];
  let naturalWidth = 0;
  let naturalHeight = 0;

  const vbMatch = /\bviewBox=(["'])\s*([+-]?\d*\.?\d+)[\s,]+([+-]?\d*\.?\d+)[\s,]+([+-]?\d*\.?\d+)[\s,]+([+-]?\d*\.?\d+)\s*\1/i.exec(
    openTag
  );
  if (vbMatch) {
    naturalWidth = parseFloat(vbMatch[4]);
    naturalHeight = parseFloat(vbMatch[5]);
  }

  if (!(naturalWidth > 0) || !(naturalHeight > 0)) {
    const wMatch = /\bwidth=(["'])\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*\1/i.exec(openTag);
    const hMatch = /\bheight=(["'])\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*\1/i.exec(openTag);
    if (wMatch && !(naturalWidth > 0)) naturalWidth = parseFloat(wMatch[2]);
    if (hMatch && !(naturalHeight > 0)) naturalHeight = parseFloat(hMatch[2]);
  }

  if (!(naturalWidth > 0)) naturalWidth = 760;
  if (!(naturalHeight > 0)) naturalHeight = 520;

  const pxW = Math.max(40, Math.ceil(naturalWidth));
  const pxH = Math.max(40, Math.ceil(naturalHeight));

  // Preserve non-sizing inline styles (e.g. custom background) while overriding width/height/max-width
  let preservedStyles = '';
  const styleMatch = /\bstyle=(["'])([\s\S]*?)\1/i.exec(openTag);
  if (styleMatch && styleMatch[2]) {
    const kept = styleMatch[2]
      .split(';')
      .map((decl) => decl.trim())
      .filter((decl) => {
        if (!decl) return false;
        const prop = decl.split(':')[0]?.trim().toLowerCase() ?? '';
        return (
          prop !== 'width' &&
          prop !== 'height' &&
          prop !== 'max-width' &&
          prop !== 'max-height' &&
          prop !== 'min-width' &&
          prop !== 'min-height' &&
          prop !== 'display'
        );
      });
    if (kept.length > 0) {
      preservedStyles = `${kept.join('; ')}; `;
    }
  }

  const nextStyle = `${preservedStyles}width: ${pxW}px; height: ${pxH}px; max-width: none; max-height: none; display: block;`;

  let patchedOpenTag = openTag
    .replace(/\s+\bwidth=(["'])[^"']*\1/gi, '')
    .replace(/\s+\bheight=(["'])[^"']*\1/gi, '')
    .replace(/\s+\bstyle=(["'])[\s\S]*?\1/gi, '');

  patchedOpenTag = patchedOpenTag.replace(
    /^<svg\b/i,
    `<svg width="${pxW}" height="${pxH}" style="${nextStyle}"`
  );

  return {
    html: patchedOpenTag + rekeyed.slice(openTag.length),
    naturalWidth: pxW,
    naturalHeight: pxH,
  };
}

/**
 * Computes initial zoom scale and pan offset when opening a diagram in `DiagramLightboxModal`.
 * - Compact diagrams open at crisp `100%` centered;
 * - Wide diagrams scale down cleanly so the entire chart fits inside the viewport;
 * - Tall vertical pipelines (`flowchart TD` where height >> width) preserve a readable node width
 *   instead of shrinking into illegible micro-text, and align the top of the pipeline cleanly in view.
 */
export function computeLightboxInitialView(
  naturalWidth: number,
  naturalHeight: number,
  viewportWidth: number,
  viewportHeight: number
): LightboxInitialView {
  const vpW = viewportWidth > 80 ? viewportWidth : 920;
  const vpH = viewportHeight > 80 ? viewportHeight : 620;
  const availW = Math.max(180, vpW - 48);
  const availH = Math.max(160, vpH - 48);
  const natW = Math.max(1, naturalWidth);
  const natH = Math.max(1, naturalHeight);

  if (natW <= availW && natH <= availH) {
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }

  const fitBoth = Math.min(availW / natW, availH / natH);
  const fitWidth = availW / natW;
  const aspectHOverW = natH / natW;

  // Tall vertical diagram (e.g. top-down pipeline): keep text readable and show top node first
  if (natH > availH * 1.15 && aspectHOverW >= 1.55 && fitBoth < 0.78) {
    const readableScale = clampLightboxScale(Math.max(fitBoth, Math.min(1, fitWidth)));
    const scaledH = natH * readableScale;
    const offsetY =
      scaledH > vpH - 40 ? Math.round((scaledH - vpH) / 2 + 24) : 0;
    return {
      scale: readableScale,
      offsetX: 0,
      offsetY,
    };
  }

  return {
    scale: clampLightboxScale(Math.min(1, fitBoth)),
    offsetX: 0,
    offsetY: 0,
  };
}

const DIAGRAM_TEXT_LOCAL_NAMES = new Set([
  'text',
  'tspan',
  'textpath',
  'p',
  'span',
  'code',
  'strong',
  'b',
  'em',
  'i',
  'a',
]);

const DIAGRAM_TEXT_CLASSES = new Set([
  'nodeLabel',
  'edgeLabel',
  'cluster-label',
  'messageText',
  'noteText',
  'loopText',
  'labelText',
  'vmark-canvas-text-body',
  'vmark-canvas-edge-label',
  'vmark-canvas-group-label',
  'vmark-canvas-file-name',
  'vmark-canvas-file-dir',
  'vmark-canvas-file-caption',
  'vmark-canvas-file-subpath',
  'vmark-canvas-link-title',
  'vmark-canvas-link-url',
]);

const DIAGRAM_STAGE_BOUNDARY_CLASSES = new Set([
  'vmark-mermaid-stage',
  'vmark-canvas-stage',
  'vmark-diagram-lightbox-canvas',
]);

function hasAnyClass(el: Element, classSet: ReadonlySet<string>): boolean {
  const raw = el.getAttribute('class');
  if (!raw) return false;
  for (const tok of raw.split(/\s+/)) {
    if (tok && classSet.has(tok)) return true;
  }
  return false;
}

function getParentEl(node: Node | null | undefined): Element | null {
  if (!node) return null;
  if (node.parentElement) return node.parentElement;
  const pn = node.parentNode;
  return pn && pn.nodeType === 1 ? (pn as Element) : null;
}

function findAncestorWithClass(el: Element | null, className: string): Element | null {
  for (let cur = el; cur; cur = getParentEl(cur)) {
    const raw = cur.getAttribute('class');
    if (raw && raw.split(/\s+/).includes(className)) {
      return cur;
    }
  }
  return null;
}

/**
 * Returns true when an event target is an actual rendered text glyph/label inside a Mermaid SVG
 * or Obsidian JSON Canvas card (as opposed to empty diagram background, shapes, or toolbar chrome).
 * Uses a namespace-agnostic parent walk so `<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">`
 * works identically across Chromium, Safari/WebKit, Firefox, and JSDOM.
 */
export function isInteractiveDiagramTextTarget(target: EventTarget | null): boolean {
  if (!target || typeof Node === 'undefined') return false;
  const node = target as Node;
  const startEl =
    node.nodeType === 3
      ? getParentEl(node)
      : node.nodeType === 1
        ? (node as Element)
        : null;
  if (!startEl) return false;

  for (let cur: Element | null = startEl; cur; cur = getParentEl(cur)) {
    const tag = (cur.localName || cur.tagName || '').toLowerCase();
    if (tag === 'button') return false;
    const rawCls = cur.getAttribute('class') || '';
    if (rawCls.includes('vmark-mermaid-toolbar') || rawCls.includes('vmark-canvas-toolbar')) {
      return false;
    }
    if (hasAnyClass(cur, DIAGRAM_STAGE_BOUNDARY_CLASSES)) {
      break;
    }
    if (DIAGRAM_TEXT_LOCAL_NAMES.has(tag) || hasAnyClass(cur, DIAGRAM_TEXT_CLASSES)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves exact Markdown `fromLine`–`toLine` for text highlighted inside a visual diagram block:
 * 1. First anchors to the owning Mermaid fenced block or `![[xxx.canvas]]` embed in `fullMarkdown`;
 * 2. For Mermaid blocks, narrows to the specific source line(s) inside that fence if the selected
 *    label text appears verbatim on a line, otherwise returns the Mermaid fence's full line span
 *    so the Agent receives complete diagram context without false matches elsewhere in the manuscript.
 */
export function resolveVisualBlockSelectionLines(
  fullMarkdown: string,
  blockSource: string,
  selectedText: string,
  approxRatio = 0,
  visualSource: VisualSelectionSource = 'mermaid'
): { fromLine: number; toLine: number } {
  const normDoc = (fullMarkdown || '').replace(/\r\n/g, '\n');
  const docLines = normDoc.split('\n');
  const totalLines = Math.max(1, docLines.length);
  const trimmedBlock = (blockSource || '').replace(/\r\n/g, '\n').trim();
  const cleanSel = (selectedText || '').replace(/\r\n/g, '\n').trim();

  if (!trimmedBlock) {
    if (!cleanSel) return { fromLine: 1, toLine: 1 };
    return computeMarkdownSelectionLines(normDoc, cleanSel, approxRatio);
  }

  // Locate the owning block in `fullMarkdown`
  const blockRange = computeMarkdownSelectionLines(normDoc, trimmedBlock, approxRatio);
  let blockFrom = Math.max(1, Math.min(totalLines, blockRange.fromLine));
  let blockTo = Math.max(blockFrom, Math.min(totalLines, blockRange.toLine));

  // Include surrounding ```mermaid ... ``` fence lines if immediately adjacent
  if (visualSource === 'mermaid') {
    if (blockFrom > 1 && /^`{3,}\s*mermaid\b/i.test(docLines[blockFrom - 2]?.trim() ?? '')) {
      blockFrom -= 1;
    } else if (/^`{3,}\s*mermaid\b/i.test(docLines[blockFrom - 1]?.trim() ?? '') === false) {
      // Scan up to 2 lines above for opening fence when blank lines lead the code block
      for (let up = blockFrom - 2; up >= Math.max(0, blockFrom - 4); up--) {
        if (/^`{3,}\s*mermaid\b/i.test(docLines[up]?.trim() ?? '')) {
          blockFrom = up + 1;
          break;
        }
      }
    }
    if (blockTo < totalLines && /^`{3,}\s*$/.test(docLines[blockTo]?.trim() ?? '')) {
      blockTo += 1;
    }
  }

  if (!cleanSel || visualSource === 'canvas') {
    return { fromLine: blockFrom, toLine: blockTo };
  }

  // Check if selected label text maps unambiguously to specific line(s) inside this Mermaid block;
  // Wait: keeping the full Mermaid fence range or matching line? Wait — let's think!
  // If we return the full Mermaid fence range when multi-node or always?
  // Actually: if `fromLine`–`toLine` is the Mermaid fence range (when fence <= 80 lines) or narrowed
  // when huge: wait — in Hook `<SYSTEM_MESSAGE>`, the Agent sees `Lines fromLine-toLine` and calls
  // `amark_read` on `Lines fromLine-toLine` if needed! Returning the Mermaid fence range when `cleanSel`
  // doesn't span a verbatim multi-line block, OR returning exact matching line(s) inside `[blockFrom, blockTo]`?
  // Let's check: if a single node label has `<br/>` (e.g. `📌 3D 锚点\nanchor_pt[3]`), in Mermaid source
  // it's written on ONE line `A["📌 3D 锚点<br/>anchor_pt[3]"]`! So `cleanSel` contains `\n`, which won't
  // match verbatim, and returning `blockFrom..blockTo` gives the exact Mermaid code block lines!
  // And if `cleanSel` is on a single line inside `[blockFrom, blockTo]`, returning `blockFrom..blockTo`
  // for compact diagrams (<= 60 lines) vs exact line? Wait: users looking at `Lines X-Y` or Agent reading
  // the diagram ALWAYS benefits from knowing the Mermaid block's line span (or exact line if single-line).
  // Let's match exact line(s) inside `[blockFrom, blockTo]` ONLY if `blockTo - blockFrom > 60`; for normal
  // diagrams (`<= 60` lines), returning the Mermaid fence `blockFrom..blockTo` gives 100% complete diagram line bounds!
  // Wait — what if a test or user pins TWO different nodes from the same Mermaid diagram?
  // Look at `documentStore.ts` line 2708:
  // `duplicate = session.pinnedQuotes.some(q => q.fromLine === sel.fromLine && q.toLine === sel.toLine && q.text === cleanText)`
  // Even with the same `fromLine..toLine`, `q.text === cleanText` differs so both nodes can be pinned!
  // AND if `cleanSel` (single-line token) matches a specific line inside `[blockFrom, blockTo]`, narrowing to
  // that exact line (or matching lines for multi-line `cleanSel` parts) is even more precise! Let's check:
  const selParts = cleanSel
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (selParts.length > 0) {
    let matchedMin = Infinity;
    let matchedMax = -Infinity;
    for (let lineIdx = blockFrom - 1; lineIdx <= blockTo - 1; lineIdx++) {
      const lineStr = docLines[lineIdx] ?? '';
      if (selParts.some((part) => part.length >= 2 && lineStr.includes(part))) {
        matchedMin = Math.min(matchedMin, lineIdx + 1);
        matchedMax = Math.max(matchedMax, lineIdx + 1);
      }
    }
    if (matchedMin <= matchedMax) {
      return { fromLine: matchedMin, toLine: matchedMax };
    }
  }

  return { fromLine: blockFrom, toLine: blockTo };
}

export interface ExtractedVisualSelection {
  selInfo: SelectionInfo;
  anchorTop: number;
  anchorBottom: number;
  anchorLeft: number;
}

/**
 * Inspects native `window.getSelection()` to see if the user highlighted rendered text inside
 * a read-only Mermaid stage, Obsidian `.canvas` stage, or `DiagramLightboxModal`.
 * Ignores selections inside editable `.vmark-mermaid-source`.
 */
export function extractVisualDomSelection(options: {
  scopeEl: HTMLElement | null;
  fullMarkdown: string;
  fallbackBlockSource?: string;
  fallbackVisualSource?: VisualSelectionSource;
}): ExtractedVisualSelection | null {
  if (typeof window === 'undefined' || !options.scopeEl) return null;
  const domSel = window.getSelection?.();
  if (!domSel || domSel.isCollapsed || domSel.rangeCount === 0) return null;

  const range = domSel.getRangeAt(0);
  const rawText = (domSel.toString() || range.toString() || '').replace(/\r\n/g, '\n').trim();
  if (!rawText) return null;

  const anchorNode = domSel.anchorNode;
  const focusNode = domSel.focusNode;
  if (!anchorNode || !focusNode) return null;

  const anchorEl =
    anchorNode.nodeType === 3
      ? getParentEl(anchorNode)
      : anchorNode.nodeType === 1
        ? (anchorNode as Element)
        : null;
  const focusEl =
    focusNode.nodeType === 3
      ? getParentEl(focusNode)
      : focusNode.nodeType === 1
        ? (focusNode as Element)
        : null;
  if (!anchorEl || !focusEl) return null;

  if (!options.scopeEl.contains(anchorEl) && !options.scopeEl.contains(focusEl)) {
    return null;
  }

  // Never hijack editable Mermaid source `<pre class="vmark-mermaid-source">` selections (ProseMirror owns those)
  if (
    findAncestorWithClass(anchorEl, 'vmark-mermaid-source') ||
    findAncestorWithClass(focusEl, 'vmark-mermaid-source')
  ) {
    return null;
  }

  let visualSource: VisualSelectionSource | null = null;
  let blockSource = options.fallbackBlockSource ?? '';

  const mermaidStage =
    findAncestorWithClass(anchorEl, 'vmark-mermaid-stage') ??
    findAncestorWithClass(focusEl, 'vmark-mermaid-stage');
  const canvasStage =
    findAncestorWithClass(anchorEl, 'vmark-canvas-stage') ??
    findAncestorWithClass(focusEl, 'vmark-canvas-stage');
  const lightboxCanvas =
    findAncestorWithClass(anchorEl, 'vmark-diagram-lightbox-canvas') ??
    findAncestorWithClass(focusEl, 'vmark-diagram-lightbox-canvas');

  if (mermaidStage) {
    visualSource = 'mermaid';
    const card = findAncestorWithClass(mermaidStage, 'vmark-mermaid-card');
    const codeEl = card?.querySelector('.vmark-mermaid-source code');
    if (codeEl?.textContent) {
      blockSource = codeEl.textContent;
    }
  } else if (canvasStage) {
    visualSource = 'canvas';
    const card = findAncestorWithClass(canvasStage, 'vmark-canvas-card') as HTMLElement | null;
    const rawEmbed = card?.dataset.canvasEmbed || card?.dataset.canvasTarget || '';
    if (rawEmbed) {
      blockSource = rawEmbed;
    }
  } else if (lightboxCanvas) {
    visualSource = options.fallbackVisualSource ?? 'mermaid';
  } else {
    return null;
  }

  const rangeRect =
    typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null;
  const fallbackRect = anchorEl.getBoundingClientRect();
  const hasRangeBox =
    Boolean(rangeRect) &&
    ((rangeRect?.width ?? 0) > 0 ||
      (rangeRect?.height ?? 0) > 0 ||
      (rangeRect?.top ?? 0) !== 0 ||
      (rangeRect?.left ?? 0) !== 0);
  const rect = hasRangeBox && rangeRect ? rangeRect : fallbackRect;

  const { fromLine, toLine } = resolveVisualBlockSelectionLines(
    options.fullMarkdown,
    blockSource,
    rawText,
    0,
    visualSource
  );

  return {
    selInfo: {
      text: rawText,
      isEmpty: false,
      fromLine,
      toLine,
      mode: 'wysiwyg',
      visualSource,
    },
    anchorTop: rect.top,
    anchorBottom: rect.bottom || rect.top + 20,
    anchorLeft: rect.left,
  };
}
