import React, { useEffect, useRef } from 'react';
import {
  computeCanvasBounds,
  computeCanvasEdgeGeometries,
  isCanvasImageFilePath,
  renderCanvasTextMarkdownSafe,
  resolveCanvasColorRgb,
  sanitizeCanvasExternalUrl,
  type CanvasBounds,
  type JsonCanvasFileNode,
  type JsonCanvasGroupNode,
  type JsonCanvasLinkNode,
  type JsonCanvasNode,
  type JsonCanvasTextNode,
  type NormalizedJsonCanvas,
} from '../../shared/jsonCanvas.js';
import { formatMsg, getMessages } from '../../shared/i18n/index.js';
import { isInteractiveDiagramTextTarget } from '../utils/diagramSelectionAndSvg.js';
import {
  base64ToBlobUrl,
  buildLoopbackCanvasUrl,
  buildLoopbackMediaUrl,
  type MediaPreviewRuntimeContext,
} from '../extensions/markdownImage.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function applyCanvasColorAttrs(el: Element, color: string | undefined): void {
  if (!color) return;
  if (/^[1-6]$/.test(color)) {
    el.setAttribute('data-canvas-color', color);
    return;
  }
  const rgb = resolveCanvasColorRgb(color, false);
  if (rgb && el instanceof HTMLElement) {
    el.style.setProperty('--canvas-accent', color);
    el.style.setProperty('--canvas-accent-rgb', rgb);
  } else if (el instanceof SVGElement) {
    el.setAttribute('style', `--canvas-accent:${color};${rgb ? `--canvas-accent-rgb:${rgb};` : ''}`);
  }
}

function attachBoardImage(
  imgEl: HTMLImageElement,
  rawSrc: string,
  getMediaContext?: () => MediaPreviewRuntimeContext
): () => void {
  let destroyed = false;
  let activeBlobUrl: string | null = null;
  let triedRpc = false;

  const revoke = () => {
    if (activeBlobUrl) {
      URL.revokeObjectURL(activeBlobUrl);
      activeBlobUrl = null;
    }
  };

  const loadRpc = async () => {
    const ctx = getMediaContext?.();
    if (!ctx?.fetchViaRpc || destroyed) {
      imgEl.classList.add('is-broken');
      return;
    }
    try {
      const res = await ctx.fetchViaRpc({
        docId: ctx.docId,
        docPath: ctx.filePath,
        src: rawSrc,
      });
      if (destroyed) return;
      if (res.ok && res.base64 && res.mimeType) {
        revoke();
        activeBlobUrl = base64ToBlobUrl(res.base64, res.mimeType);
        imgEl.classList.remove('is-broken');
        imgEl.src = activeBlobUrl;
      } else {
        imgEl.classList.add('is-broken');
      }
    } catch {
      if (!destroyed) imgEl.classList.add('is-broken');
    }
  };

  const ctx = getMediaContext?.() ?? {};
  const loopback = buildLoopbackMediaUrl(rawSrc, ctx);
  if (loopback) {
    imgEl.src = loopback;
  } else {
    triedRpc = true;
    void loadRpc();
  }

  imgEl.addEventListener('error', () => {
    if (destroyed || triedRpc) {
      imgEl.classList.add('is-broken');
      return;
    }
    triedRpc = true;
    void loadRpc();
  });

  return () => {
    destroyed = true;
    revoke();
  };
}

function extractFileBasename(filePath: string): { name: string; dir: string } {
  const norm = String(filePath || '').replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return { name: norm || 'Untitled', dir: '' };
  return {
    name: norm.slice(idx + 1) || norm,
    dir: norm.slice(0, idx),
  };
}

function extractDomainLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

function createGroupNodeEl(
  node: JsonCanvasGroupNode,
  bounds: CanvasBounds,
  getMediaContext: (() => MediaPreviewRuntimeContext) | undefined,
  cleanups: Array<() => void>
): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'vmark-canvas-node is-group';
  el.style.left = `${node.x - bounds.minX}px`;
  el.style.top = `${node.y - bounds.minY}px`;
  el.style.width = `${node.width}px`;
  el.style.height = `${node.height}px`;
  applyCanvasColorAttrs(el, node.color);

  if (node.label) {
    const labelEl = document.createElement('div');
    labelEl.className = 'vmark-canvas-group-label';
    labelEl.textContent = node.label;
    el.appendChild(labelEl);
  }

  const bgSrc = node.resolvedBackgroundSrc || node.background;
  if (bgSrc && isCanvasImageFilePath(bgSrc)) {
    const bgImg = document.createElement('img');
    bgImg.className = `vmark-canvas-group-bg is-${node.backgroundStyle || 'cover'}`;
    bgImg.alt = node.label || '';
    bgImg.loading = 'lazy';
    bgImg.decoding = 'async';
    el.appendChild(bgImg);
    cleanups.push(attachBoardImage(bgImg, bgSrc, getMediaContext));
  }

  return el;
}

function createTextNodeEl(node: JsonCanvasTextNode, bounds: CanvasBounds): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'vmark-canvas-node is-text';
  el.style.left = `${node.x - bounds.minX}px`;
  el.style.top = `${node.y - bounds.minY}px`;
  el.style.width = `${node.width}px`;
  el.style.height = `${node.height}px`;
  applyCanvasColorAttrs(el, node.color);

  const body = document.createElement('div');
  body.className = 'vmark-canvas-text-body';
  body.innerHTML = renderCanvasTextMarkdownSafe(node.text);
  el.appendChild(body);
  return el;
}

function createFileNodeEl(
  node: JsonCanvasFileNode,
  bounds: CanvasBounds,
  getMediaContext: (() => MediaPreviewRuntimeContext) | undefined,
  cleanups: Array<() => void>
): HTMLDivElement {
  const el = document.createElement('div');
  const isImg = isCanvasImageFilePath(node.file);
  el.className = `vmark-canvas-node is-file${isImg ? ' is-file-image' : ''}`;
  el.style.left = `${node.x - bounds.minX}px`;
  el.style.top = `${node.y - bounds.minY}px`;
  el.style.width = `${node.width}px`;
  el.style.height = `${node.height}px`;
  applyCanvasColorAttrs(el, node.color);

  const { name, dir } = extractFileBasename(node.file);

  if (isImg) {
    const imgWrap = document.createElement('div');
    imgWrap.className = 'vmark-canvas-file-img-wrap';
    const img = document.createElement('img');
    img.className = 'vmark-canvas-file-img';
    img.alt = name;
    img.loading = 'lazy';
    img.decoding = 'async';
    imgWrap.appendChild(img);
    el.appendChild(imgWrap);

    const caption = document.createElement('div');
    caption.className = 'vmark-canvas-file-caption';
    caption.textContent = name;
    el.appendChild(caption);

    cleanups.push(attachBoardImage(img, node.resolvedMediaSrc || node.file, getMediaContext));
  } else {
    const header = document.createElement('div');
    header.className = 'vmark-canvas-file-head';
    header.textContent = '📄';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'vmark-canvas-file-name';
    nameSpan.textContent = name;
    header.appendChild(nameSpan);
    el.appendChild(header);

    if (dir) {
      const dirEl = document.createElement('div');
      dirEl.className = 'vmark-canvas-file-dir';
      dirEl.textContent = dir;
      el.appendChild(dirEl);
    }

    if (node.subpath) {
      const subEl = document.createElement('div');
      subEl.className = 'vmark-canvas-file-subpath';
      subEl.textContent = node.subpath;
      el.appendChild(subEl);
    }
  }

  return el;
}

function createLinkNodeEl(node: JsonCanvasLinkNode, bounds: CanvasBounds): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'vmark-canvas-node is-link';
  el.style.left = `${node.x - bounds.minX}px`;
  el.style.top = `${node.y - bounds.minY}px`;
  el.style.width = `${node.width}px`;
  el.style.height = `${node.height}px`;
  applyCanvasColorAttrs(el, node.color);

  const safeUrl = sanitizeCanvasExternalUrl(node.url);
  const head = document.createElement('div');
  head.className = 'vmark-canvas-link-head';
  head.textContent = `🔗 ${safeUrl ? extractDomainLabel(safeUrl) : 'Link'}`;
  el.appendChild(head);

  const urlEl = document.createElement('div');
  urlEl.className = 'vmark-canvas-link-url';
  urlEl.textContent = safeUrl || node.url || '';
  el.appendChild(urlEl);

  return el;
}

/**
 * Pure zero-library JSON Canvas 1.0 DOM + SVG board builder.
 * Layer 1: `group` containers -> Layer 2: SVG cubic Bézier `edges` + tangent arrowheads + pills -> Layer 3: `text`/`file`/`link` cards.
 */
export function buildJsonCanvasBoardDom(
  canvas: NormalizedJsonCanvas,
  getMediaContext?: () => MediaPreviewRuntimeContext
): { worldEl: HTMLDivElement; bounds: CanvasBounds; cleanup: () => void } {
  const bounds = computeCanvasBounds(canvas.nodes);
  const cleanups: Array<() => void> = [];

  const worldEl = document.createElement('div');
  worldEl.className = 'vmark-canvas-world';
  worldEl.style.width = `${bounds.width}px`;
  worldEl.style.height = `${bounds.height}px`;

  // Layer 1: Group nodes (preserving spec array order)
  const groupLayer = document.createElement('div');
  groupLayer.className = 'vmark-canvas-layer-groups';
  for (const node of canvas.nodes) {
    if (node.type === 'group') {
      groupLayer.appendChild(createGroupNodeEl(node, bounds, getMediaContext, cleanups));
    }
  }
  worldEl.appendChild(groupLayer);

  // Layer 2: SVG Edges + exact tangent arrowheads
  const geometries = computeCanvasEdgeGeometries(canvas.nodes, canvas.edges, bounds);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'vmark-canvas-edges-svg');
  svg.setAttribute('width', String(bounds.width));
  svg.setAttribute('height', String(bounds.height));
  svg.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);

  const edgeLabelsLayer = document.createElement('div');
  edgeLabelsLayer.className = 'vmark-canvas-layer-edge-labels';

  for (const geom of geometries) {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'vmark-canvas-edge-group');
    applyCanvasColorAttrs(g, geom.edge.color);

    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('class', 'vmark-canvas-edge-path');
    path.setAttribute('d', geom.pathD);
    path.setAttribute('fill', 'none');
    g.appendChild(path);

    if (geom.toArrowPoints) {
      const poly = document.createElementNS(SVG_NS, 'polygon');
      poly.setAttribute('class', 'vmark-canvas-edge-arrow');
      poly.setAttribute('points', geom.toArrowPoints);
      g.appendChild(poly);
    }

    if (geom.fromArrowPoints) {
      const poly = document.createElementNS(SVG_NS, 'polygon');
      poly.setAttribute('class', 'vmark-canvas-edge-arrow');
      poly.setAttribute('points', geom.fromArrowPoints);
      g.appendChild(poly);
    }

    svg.appendChild(g);

    if (geom.edge.label) {
      const pill = document.createElement('div');
      pill.className = 'vmark-canvas-edge-label';
      pill.style.left = `${geom.midX}px`;
      pill.style.top = `${geom.midY}px`;
      applyCanvasColorAttrs(pill, geom.edge.color);
      pill.textContent = geom.edge.label;
      edgeLabelsLayer.appendChild(pill);
    }
  }

  worldEl.appendChild(svg);

  // Layer 3: Non-group nodes (`text` / `file` / `link`) in spec array order
  const cardLayer = document.createElement('div');
  cardLayer.className = 'vmark-canvas-layer-nodes';
  for (const node of canvas.nodes) {
    if (node.type === 'group') continue;
    const nodeEl: HTMLDivElement =
      node.type === 'text'
        ? createTextNodeEl(node, bounds)
        : node.type === 'file'
          ? createFileNodeEl(node, bounds, getMediaContext, cleanups)
          : createLinkNodeEl(node as JsonCanvasLinkNode, bounds);
    cardLayer.appendChild(nodeEl);
  }
  worldEl.appendChild(cardLayer);
  // Place edge labels above card edges so text pills never get clipped behind neighboring borders
  worldEl.appendChild(edgeLabelsLayer);

  return {
    worldEl,
    bounds,
    cleanup: () => {
      for (const fn of cleanups) {
        try {
          fn();
        } catch {
          // ignore cleanup errors
        }
      }
      cleanups.length = 0;
    },
  };
}

export interface JsonCanvasLightboxData {
  canvas: NormalizedJsonCanvas;
  displayPath: string;
  getMediaContext?: () => MediaPreviewRuntimeContext;
}

interface JsonCanvasSurfaceProps {
  data: JsonCanvasLightboxData;
}

/**
 * React wrapper mounted inside `DiagramLightboxModal` for interactive zoom/pan viewing.
 */
export const JsonCanvasSurface: React.FC<JsonCanvasSurfaceProps> = ({ data }) => {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.innerHTML = '';
    const { worldEl, bounds, cleanup } = buildJsonCanvasBoardDom(data.canvas, data.getMediaContext);

    // Pre-fit large boards into a sensible 100% baseline frame so users see the whole canvas on open
    const maxBaselineW = Math.max(480, Math.min(980, (window.innerWidth || 1000) - 120));
    const maxBaselineH = Math.max(320, Math.min(680, (window.innerHeight || 760) - 140));
    const fitScale = Math.min(maxBaselineW / bounds.width, maxBaselineH / bounds.height, 1);

    const frame = document.createElement('div');
    frame.className = 'vmark-canvas-lightbox-frame';
    frame.style.width = `${Math.ceil(bounds.width * fitScale)}px`;
    frame.style.height = `${Math.ceil(bounds.height * fitScale)}px`;

    const scaler = document.createElement('div');
    scaler.className = 'vmark-canvas-scaler';
    scaler.style.width = `${bounds.width}px`;
    scaler.style.height = `${bounds.height}px`;
    scaler.style.transform = `scale(${fitScale})`;
    scaler.appendChild(worldEl);
    frame.appendChild(scaler);
    host.appendChild(frame);

    return () => {
      cleanup();
      host.innerHTML = '';
    };
  }, [data]);

  return <div ref={hostRef} className="vmark-canvas-lightbox-surface" />;
};

export interface MountJsonCanvasCardOptions {
  target: string;
  alt: string;
  rawEmbed: string;
  widthPx: number | null;
  heightPx: number | null;
  getMediaContext?: () => MediaPreviewRuntimeContext;
}

async function fetchCanvasPayload(
  target: string,
  ctx: MediaPreviewRuntimeContext,
  cacheBust?: number
): Promise<{
  ok: boolean;
  displayPath?: string;
  rawJson?: string;
  canvas?: NormalizedJsonCanvas;
  error?: string;
}> {
  const loopbackUrl = buildLoopbackCanvasUrl(target, ctx, cacheBust);
  if (loopbackUrl && typeof fetch === 'function') {
    try {
      const resp = await fetch(loopbackUrl, { cache: cacheBust ? 'no-store' : 'default' });
      const data = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        displayPath?: string;
        rawJson?: string;
        canvas?: NormalizedJsonCanvas;
        error?: string;
      } | null;
      if (resp.ok && data?.ok && data.canvas) {
        return {
          ok: true,
          displayPath: data.displayPath || target,
          rawJson: data.rawJson || '',
          canvas: data.canvas,
        };
      }
      // On definitive 404/413/422 from our local bridge, return error directly without redundant RPC
      if (resp.status === 404 || resp.status === 413 || resp.status === 422) {
        return { ok: false, error: data?.error || `HTTP ${resp.status}` };
      }
    } catch {
      // Loopback blocked by sandbox — fall through to MCP RPC
    }
  }

  if (ctx.fetchCanvasViaRpc) {
    return ctx.fetchCanvasViaRpc({
      docId: ctx.docId,
      docPath: ctx.filePath,
      src: target,
    });
  }

  return { ok: false, error: 'Canvas bridge unavailable' };
}

/**
 * Mounts an embedded read-only Obsidian JSON Canvas card inside `RawMarkdownInline` NodeView.
 */
export function mountJsonCanvasCard(
  container: HTMLElement,
  options: MountJsonCanvasCardOptions
): () => void {
  let destroyed = false;
  let boardCleanup: (() => void) | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let currentBounds: CanvasBounds | null = null;
  let currentScaler: HTMLDivElement | null = null;
  let currentViewport: HTMLDivElement | null = null;
  let loadedData: { canvas: NormalizedJsonCanvas; displayPath: string; rawJson: string } | null = null;
  let requestSeq = 0;

  const getMsgs = () => getMessages(options.getMediaContext?.()?.locale ?? 'zh-CN');

  const card = document.createElement('div');
  card.className = 'vmark-canvas-card';
  card.dataset.canvasTarget = options.target;
  card.dataset.canvasEmbed = `![[${options.target}]]`;
  if (options.widthPx) {
    card.style.maxWidth = `${Math.max(240, options.widthPx)}px`;
  }

  const toolbar = document.createElement('div');
  toolbar.className = 'vmark-canvas-toolbar';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'vmark-canvas-title-wrap';

  const badge = document.createElement('span');
  badge.className = 'vmark-canvas-badge';
  badge.textContent = getMsgs().diagram.canvasBadge;

  const titleText = document.createElement('span');
  titleText.className = 'vmark-canvas-title';
  const displayLabel =
    options.alt && options.alt !== options.target
      ? options.alt
      : extractFileBasename(options.target).name;
  titleText.textContent = displayLabel;
  titleText.title = options.target;

  const statsEl = document.createElement('span');
  statsEl.className = 'vmark-canvas-stats';

  titleWrap.appendChild(badge);
  titleWrap.appendChild(titleText);
  titleWrap.appendChild(statsEl);

  const actions = document.createElement('div');
  actions.className = 'vmark-mermaid-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'vmark-mermaid-btn';
  refreshBtn.textContent = `↻ ${getMsgs().diagram.canvasRefreshBtn}`;

  const zoomBtn = document.createElement('button');
  zoomBtn.type = 'button';
  zoomBtn.className = 'vmark-mermaid-btn';
  zoomBtn.textContent = `🔍 ${getMsgs().diagram.zoomBtn}`;
  zoomBtn.disabled = true;

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'vmark-mermaid-btn';
  copyBtn.textContent = getMsgs().diagram.copyBtn;
  copyBtn.disabled = true;

  actions.appendChild(refreshBtn);
  actions.appendChild(zoomBtn);
  actions.appendChild(copyBtn);

  toolbar.appendChild(titleWrap);
  toolbar.appendChild(actions);

  const stage = document.createElement('div');
  stage.className = 'vmark-canvas-stage';
  stage.contentEditable = 'false';
  stage.tabIndex = -1;

  card.appendChild(toolbar);
  card.appendChild(stage);
  container.appendChild(card);

  const applyResponsiveScale = () => {
    if (!currentBounds || !currentScaler || !currentViewport) return;
    const availW = Math.max(220, (stage.clientWidth || 480) - 16);
    const maxH = options.heightPx
      ? Math.max(140, Math.min(720, options.heightPx))
      : Math.min(440, Math.max(220, Math.round(availW * 0.66)));
    const scale = Math.min(availW / currentBounds.width, maxH / currentBounds.height, 1);
    const scaledW = Math.ceil(currentBounds.width * scale);
    const scaledH = Math.max(110, Math.ceil(currentBounds.height * scale));
    currentViewport.style.width = `${scaledW}px`;
    currentViewport.style.height = `${scaledH}px`;
    currentScaler.style.transform = `scale(${scale})`;
  };

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (!destroyed) applyResponsiveScale();
    });
    resizeObserver.observe(stage);
  }

  const openLightbox = () => {
    if (!loadedData) return;
    const ctx = options.getMediaContext?.();
    if (!ctx?.onOpenDiagramLightbox) return;
    const msgs = getMsgs();
    ctx.onOpenDiagramLightbox({
      title: `${displayLabel} — ${msgs.diagram.canvasLightboxTitle}`,
      rawSource: loadedData.rawJson,
      sourceEmbed: `![[${options.target}]]`,
      visualSource: 'canvas',
      canvasData: {
        canvas: loadedData.canvas,
        displayPath: loadedData.displayPath,
        getMediaContext: options.getMediaContext,
      },
    });
  };

  zoomBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openLightbox();
  });

  copyBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!loadedData) return;
    try {
      void navigator.clipboard?.writeText(loadedData.rawJson);
      const msgs = getMsgs();
      copyBtn.textContent = msgs.diagram.copiedBtn;
      window.setTimeout(() => {
        if (!destroyed) copyBtn.textContent = getMsgs().diagram.copyBtn;
      }, 1400);
    } catch {
      // clipboard optional
    }
  });

  const loadBoard = async (cacheBust?: number) => {
    const mySeq = ++requestSeq;
    const msgs = getMsgs();
    badge.textContent = msgs.diagram.canvasBadge;
    refreshBtn.textContent = `↻ ${msgs.diagram.canvasRefreshBtn}`;
    zoomBtn.textContent = `🔍 ${msgs.diagram.zoomBtn}`;
    copyBtn.textContent = msgs.diagram.copyBtn;

    boardCleanup?.();
    boardCleanup = null;
    currentBounds = null;
    currentScaler = null;
    currentViewport = null;
    loadedData = null;
    zoomBtn.disabled = true;
    copyBtn.disabled = true;
    statsEl.textContent = '';

    stage.innerHTML = '';
    const loadingEl = document.createElement('div');
    loadingEl.className = 'vmark-mermaid-loading';
    loadingEl.textContent = msgs.diagram.canvasLoadingHint;
    stage.appendChild(loadingEl);

    const ctx = options.getMediaContext?.() ?? {};
    const res = await fetchCanvasPayload(options.target, ctx, cacheBust);
    if (destroyed || mySeq !== requestSeq) return;

    stage.innerHTML = '';
    if (!res.ok || !res.canvas) {
      const errEl = document.createElement('div');
      errEl.className = 'vmark-canvas-error';
      errEl.textContent = `${msgs.diagram.canvasErrorPrefix}${res.error || options.target}`;
      stage.appendChild(errEl);
      return;
    }

    const canvas = res.canvas;
    const displayPath = res.displayPath || options.target;
    loadedData = { canvas, displayPath, rawJson: res.rawJson || '' };
    titleText.title = displayPath;

    let statsText = formatMsg(msgs.diagram.canvasStats, {
      nodes: canvas.nodes.length,
      edges: canvas.edges.length,
    });
    if (canvas.truncatedNodes > 0 || canvas.truncatedEdges > 0) {
      statsText += formatMsg(msgs.diagram.canvasTruncatedHint, {
        shown: canvas.nodes.length,
      });
    }
    statsEl.textContent = statsText;
    zoomBtn.disabled = false;
    copyBtn.disabled = !loadedData.rawJson;

    if (canvas.nodes.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'vmark-mermaid-loading';
      emptyEl.textContent = msgs.diagram.canvasEmptyHint;
      stage.appendChild(emptyEl);
      return;
    }

    const { worldEl, bounds, cleanup } = buildJsonCanvasBoardDom(canvas, options.getMediaContext);
    boardCleanup = cleanup;
    currentBounds = bounds;

    const viewport = document.createElement('div');
    viewport.className = 'vmark-canvas-viewport';
    viewport.title = msgs.diagram.canvasLightboxTitle;
    viewport.addEventListener('dblclick', (e) => {
      if (isInteractiveDiagramTextTarget(e.target)) return;
      if (typeof window !== 'undefined' && window.getSelection?.()?.toString().trim()) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      openLightbox();
    });

    const scaler = document.createElement('div');
    scaler.className = 'vmark-canvas-scaler';
    scaler.style.width = `${bounds.width}px`;
    scaler.style.height = `${bounds.height}px`;
    scaler.appendChild(worldEl);
    viewport.appendChild(scaler);
    stage.appendChild(viewport);

    currentViewport = viewport;
    currentScaler = scaler;
    applyResponsiveScale();
  };

  refreshBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void loadBoard(Date.now());
  });

  void loadBoard();

  return () => {
    destroyed = true;
    requestSeq += 1;
    resizeObserver?.disconnect();
    resizeObserver = null;
    boardCleanup?.();
    boardCleanup = null;
  };
}
