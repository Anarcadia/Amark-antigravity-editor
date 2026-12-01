/**
 * Zero-dependency Obsidian JSON Canvas Spec 1.0 parser, sanitizer, and vector geometry engine.
 * Reference: https://jsoncanvas.org/spec/1.0/
 */

export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type CanvasEdgeEnd = 'none' | 'arrow';
export type CanvasBackgroundStyle = 'cover' | 'ratio' | 'repeat';

export interface JsonCanvasNodeBase {
  id: string;
  type: 'text' | 'file' | 'link' | 'group';
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

export interface JsonCanvasTextNode extends JsonCanvasNodeBase {
  type: 'text';
  text: string;
}

export interface JsonCanvasFileNode extends JsonCanvasNodeBase {
  type: 'file';
  file: string;
  subpath?: string;
  /** Optional server-rewritten media src relative to host document/vault for `/amark-media` */
  resolvedMediaSrc?: string;
}

export interface JsonCanvasLinkNode extends JsonCanvasNodeBase {
  type: 'link';
  url: string;
}

export interface JsonCanvasGroupNode extends JsonCanvasNodeBase {
  type: 'group';
  label?: string;
  background?: string;
  backgroundStyle?: CanvasBackgroundStyle;
  /** Optional server-rewritten media src relative to host document/vault for `/amark-media` */
  resolvedBackgroundSrc?: string;
}

export type JsonCanvasNode =
  | JsonCanvasTextNode
  | JsonCanvasFileNode
  | JsonCanvasLinkNode
  | JsonCanvasGroupNode;

export interface JsonCanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: CanvasSide;
  fromEnd: CanvasEdgeEnd;
  toNode: string;
  toSide?: CanvasSide;
  toEnd: CanvasEdgeEnd;
  color?: string;
  label?: string;
}

export interface NormalizedJsonCanvas {
  nodes: JsonCanvasNode[];
  edges: JsonCanvasEdge[];
  truncatedNodes: number;
  truncatedEdges: number;
}

export interface CanvasBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  padding: number;
}

export interface ComputedEdgeGeometry {
  edge: JsonCanvasEdge;
  fromSide: CanvasSide;
  toSide: CanvasSide;
  startX: number;
  startY: number;
  c1X: number;
  c1Y: number;
  c2X: number;
  c2Y: number;
  endX: number;
  endY: number;
  pathD: string;
  midX: number;
  midY: number;
  fromArrowPoints: string | null;
  toArrowPoints: string | null;
}

export const MAX_CANVAS_NODES = 600;
export const MAX_CANVAS_EDGES = 1200;

const VALID_SIDES = new Set<CanvasSide>(['top', 'right', 'bottom', 'left']);
const VALID_ENDS = new Set<CanvasEdgeEnd>(['none', 'arrow']);
const VALID_BG_STYLES = new Set<CanvasBackgroundStyle>(['cover', 'ratio', 'repeat']);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const PRESET_COLOR_RE = /^[1-6]$/;
const CANVAS_IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)(?:[?#].*)?$/i;

export const CANVAS_PRESET_COLORS: Readonly<
  Record<'1' | '2' | '3' | '4' | '5' | '6', { light: string; dark: string; rgbLight: string; rgbDark: string }>
> = {
  '1': { light: '#d64843', dark: '#ef6c68', rgbLight: '214, 72, 67', rgbDark: '239, 108, 104' }, // Red
  '2': { light: '#d97719', dark: '#f2994a', rgbLight: '217, 119, 25', rgbDark: '242, 153, 74' }, // Orange
  '3': { light: '#c99714', dark: '#e8bf4d', rgbLight: '201, 151, 20', rgbDark: '232, 191, 77' }, // Yellow
  '4': { light: '#388e5a', dark: '#6bc98e', rgbLight: '56, 142, 90', rgbDark: '107, 201, 142' }, // Green
  '5': { light: '#0097a7', dark: '#4dd0e1', rgbLight: '0, 151, 167', rgbDark: '77, 208, 225' }, // Cyan
  '6': { light: '#7c52d6', dark: '#a887f5', rgbLight: '124, 82, 214', rgbDark: '168, 135, 245' }, // Purple
};

export function isCanvasImageFilePath(filePath: string): boolean {
  return CANVAS_IMAGE_EXT_RE.test(String(filePath || '').trim());
}

export function sanitizeCanvasColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (PRESET_COLOR_RE.test(trimmed) || HEX_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

export function resolveCanvasColorStroke(color: string | undefined, isDark: boolean): string | null {
  if (!color) return null;
  if (PRESET_COLOR_RE.test(color)) {
    const preset = CANVAS_PRESET_COLORS[color as keyof typeof CANVAS_PRESET_COLORS];
    return isDark ? preset.dark : preset.light;
  }
  if (HEX_COLOR_RE.test(color)) {
    return color;
  }
  return null;
}

export function resolveCanvasColorRgb(color: string | undefined, isDark: boolean): string | null {
  if (!color) return null;
  if (PRESET_COLOR_RE.test(color)) {
    const preset = CANVAS_PRESET_COLORS[color as keyof typeof CANVAS_PRESET_COLORS];
    return isDark ? preset.rgbDark : preset.rgbLight;
  }
  if (HEX_COLOR_RE.test(color)) {
    const hex = color.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return `${r}, ${g}, ${b}`;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return `${r}, ${g}, ${b}`;
    }
  }
  return null;
}

export function sanitizeCanvasExternalUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

function asFiniteNumber(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function parseJsonCanvas(rawText: string): { ok: true; canvas: NormalizedJsonCanvas } | { ok: false; error: string } {
  const cleaned = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return {
      ok: true,
      canvas: { nodes: [], edges: [], truncatedNodes: 0, truncatedEdges: 0 },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON Canvas: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Invalid JSON Canvas: root must be a JSON object' };
  }

  const obj = parsed as { nodes?: unknown; edges?: unknown };
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const rawEdges = Array.isArray(obj.edges) ? obj.edges : [];

  const nodes: JsonCanvasNode[] = [];
  const nodeIds = new Set<string>();
  const truncatedNodes = Math.max(0, rawNodes.length - MAX_CANVAS_NODES);

  for (let i = 0; i < Math.min(rawNodes.length, MAX_CANVAS_NODES); i += 1) {
    const item = rawNodes[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `node-${i}`;
    if (nodeIds.has(id)) continue;

    const rawType = typeof item.type === 'string' ? item.type.trim() : '';
    if (rawType !== 'text' && rawType !== 'file' && rawType !== 'link' && rawType !== 'group') {
      continue;
    }

    const x = asFiniteNumber(item.x, 0);
    const y = asFiniteNumber(item.y, 0);
    const width = Math.max(40, Math.min(20000, asFiniteNumber(item.width, 260)));
    const height = Math.max(32, Math.min(20000, asFiniteNumber(item.height, 120)));
    const color = sanitizeCanvasColor(item.color);

    if (rawType === 'text') {
      nodes.push({
        id,
        type: 'text',
        x,
        y,
        width,
        height,
        ...(color ? { color } : {}),
        text: typeof item.text === 'string' ? item.text : '',
      });
      nodeIds.add(id);
    } else if (rawType === 'file') {
      const file = typeof item.file === 'string' ? item.file.trim() : '';
      const subpath = typeof item.subpath === 'string' && item.subpath.trim() ? item.subpath.trim() : undefined;
      const resolvedMediaSrc =
        typeof item.resolvedMediaSrc === 'string' && item.resolvedMediaSrc.trim()
          ? item.resolvedMediaSrc.trim()
          : undefined;
      nodes.push({
        id,
        type: 'file',
        x,
        y,
        width,
        height,
        ...(color ? { color } : {}),
        file,
        ...(subpath ? { subpath } : {}),
        ...(resolvedMediaSrc ? { resolvedMediaSrc } : {}),
      });
      nodeIds.add(id);
    } else if (rawType === 'link') {
      const url = typeof item.url === 'string' ? item.url.trim() : '';
      nodes.push({
        id,
        type: 'link',
        x,
        y,
        width,
        height,
        ...(color ? { color } : {}),
        url,
      });
      nodeIds.add(id);
    } else {
      const label = typeof item.label === 'string' ? item.label : undefined;
      const background = typeof item.background === 'string' && item.background.trim() ? item.background.trim() : undefined;
      const bgStyle =
        typeof item.backgroundStyle === 'string' &&
        VALID_BG_STYLES.has(item.backgroundStyle as CanvasBackgroundStyle)
          ? (item.backgroundStyle as CanvasBackgroundStyle)
          : undefined;
      const resolvedBackgroundSrc =
        typeof item.resolvedBackgroundSrc === 'string' && item.resolvedBackgroundSrc.trim()
          ? item.resolvedBackgroundSrc.trim()
          : undefined;
      nodes.push({
        id,
        type: 'group',
        x,
        y,
        width,
        height,
        ...(color ? { color } : {}),
        ...(label !== undefined ? { label } : {}),
        ...(background ? { background } : {}),
        ...(bgStyle ? { backgroundStyle: bgStyle } : {}),
        ...(resolvedBackgroundSrc ? { resolvedBackgroundSrc } : {}),
      });
      nodeIds.add(id);
    }
  }

  const edges: JsonCanvasEdge[] = [];
  const truncatedEdges = Math.max(0, rawEdges.length - MAX_CANVAS_EDGES);

  for (let i = 0; i < Math.min(rawEdges.length, MAX_CANVAS_EDGES); i += 1) {
    const item = rawEdges[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const fromNode = typeof item.fromNode === 'string' ? item.fromNode.trim() : '';
    const toNode = typeof item.toNode === 'string' ? item.toNode.trim() : '';
    if (!fromNode || !toNode || !nodeIds.has(fromNode) || !nodeIds.has(toNode)) continue;

    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `edge-${i}`;
    const fromSide =
      typeof item.fromSide === 'string' && VALID_SIDES.has(item.fromSide as CanvasSide)
        ? (item.fromSide as CanvasSide)
        : undefined;
    const toSide =
      typeof item.toSide === 'string' && VALID_SIDES.has(item.toSide as CanvasSide)
        ? (item.toSide as CanvasSide)
        : undefined;
    const fromEnd: CanvasEdgeEnd =
      typeof item.fromEnd === 'string' && VALID_ENDS.has(item.fromEnd as CanvasEdgeEnd)
        ? (item.fromEnd as CanvasEdgeEnd)
        : 'none';
    // Spec 1.0: `toEnd` defaults to `'arrow'` when omitted
    const toEnd: CanvasEdgeEnd =
      typeof item.toEnd === 'string' && VALID_ENDS.has(item.toEnd as CanvasEdgeEnd)
        ? (item.toEnd as CanvasEdgeEnd)
        : 'arrow';
    const color = sanitizeCanvasColor(item.color);
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : undefined;

    edges.push({
      id,
      fromNode,
      ...(fromSide ? { fromSide } : {}),
      fromEnd,
      toNode,
      ...(toSide ? { toSide } : {}),
      toEnd,
      ...(color ? { color } : {}),
      ...(label ? { label } : {}),
    });
  }

  return {
    ok: true,
    canvas: {
      nodes,
      edges,
      truncatedNodes,
      truncatedEdges,
    },
  };
}

export function computeCanvasBounds(nodes: readonly JsonCanvasNode[], padding = 48): CanvasBounds {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, maxX: 480, maxY: 260, width: 480, height: 260, padding };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    // Group nodes display their floating label slightly above `y`
    const topExtra = n.type === 'group' && n.label ? 30 : 0;
    if (n.x < minX) minX = n.x;
    if (n.y - topExtra < minY) minY = n.y - topExtra;
    if (n.x + n.width > maxX) maxX = n.x + n.width;
    if (n.y + n.height > maxY) maxY = n.y + n.height;
  }

  const contentW = Math.max(120, maxX - minX);
  const contentH = Math.max(80, maxY - minY);
  return {
    minX: minX - padding,
    minY: minY - padding,
    maxX: maxX + padding,
    maxY: maxY + padding,
    width: contentW + padding * 2,
    height: contentH + padding * 2,
    padding,
  };
}

function inferEdgeSides(from: JsonCanvasNode, to: JsonCanvasNode): { fromSide: CanvasSide; toSide: CanvasSide } {
  const fcx = from.x + from.width / 2;
  const fcy = from.y + from.height / 2;
  const tcx = to.x + to.width / 2;
  const tcy = to.y + to.height / 2;
  const dx = tcx - fcx;
  const dy = tcy - fcy;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? { fromSide: 'right', toSide: 'left' } : { fromSide: 'left', toSide: 'right' };
  }
  return dy >= 0 ? { fromSide: 'bottom', toSide: 'top' } : { fromSide: 'top', toSide: 'bottom' };
}

function getSideAnchor(node: JsonCanvasNode, side: CanvasSide, offsetX: number, offsetY: number): { x: number; y: number } {
  const x = node.x - offsetX;
  const y = node.y - offsetY;
  switch (side) {
    case 'top':
      return { x: x + node.width / 2, y };
    case 'right':
      return { x: x + node.width, y: y + node.height / 2 };
    case 'bottom':
      return { x: x + node.width / 2, y: y + node.height };
    case 'left':
      return { x, y: y + node.height / 2 };
  }
}

function sideNormal(side: CanvasSide): { nx: number; ny: number } {
  switch (side) {
    case 'top':
      return { nx: 0, ny: -1 };
    case 'right':
      return { nx: 1, ny: 0 };
    case 'bottom':
      return { nx: 0, ny: 1 };
    case 'left':
      return { nx: -1, ny: 0 };
  }
}

function buildArrowheadPolygon(tipX: number, tipY: number, dirX: number, dirY: number, size = 10): string {
  const len = Math.hypot(dirX, dirY) || 1;
  const ux = dirX / len;
  const uy = dirY / len;
  // Perpendicular vector
  const px = -uy;
  const py = ux;
  const backX = tipX - ux * size;
  const backY = tipY - uy * size;
  const halfW = size * 0.44;
  const p1x = (backX + px * halfW).toFixed(1);
  const p1y = (backY + py * halfW).toFixed(1);
  const p2x = (backX - px * halfW).toFixed(1);
  const p2y = (backY - py * halfW).toFixed(1);
  return `${tipX.toFixed(1)},${tipY.toFixed(1)} ${p1x},${p1y} ${p2x},${p2y}`;
}

export function computeCanvasEdgeGeometries(
  nodes: readonly JsonCanvasNode[],
  edges: readonly JsonCanvasEdge[],
  bounds: CanvasBounds
): ComputedEdgeGeometry[] {
  const nodeMap = new Map<string, JsonCanvasNode>();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
  }

  const out: ComputedEdgeGeometry[] = [];
  for (const edge of edges) {
    const fromNode = nodeMap.get(edge.fromNode);
    const toNode = nodeMap.get(edge.toNode);
    if (!fromNode || !toNode) continue;

    const inferred = inferEdgeSides(fromNode, toNode);
    const fromSide = edge.fromSide ?? inferred.fromSide;
    const toSide = edge.toSide ?? inferred.toSide;

    const start = getSideAnchor(fromNode, fromSide, bounds.minX, bounds.minY);
    const end = getSideAnchor(toNode, toSide, bounds.minX, bounds.minY);

    const dist = Math.hypot(end.x - start.x, end.y - start.y);
    const handleLen = Math.min(Math.max(dist * 0.36, 42), 180);

    const fn = sideNormal(fromSide);
    const tn = sideNormal(toSide);

    const c1X = start.x + fn.nx * handleLen;
    const c1Y = start.y + fn.ny * handleLen;
    const c2X = end.x + tn.nx * handleLen;
    const c2Y = end.y + tn.ny * handleLen;

    const pathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${c1X.toFixed(1)} ${c1Y.toFixed(1)}, ${c2X.toFixed(1)} ${c2Y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;

    // Exact cubic Bézier point at t = 0.5: 0.125*P0 + 0.375*P1 + 0.375*P2 + 0.125*P3
    const midX = 0.125 * start.x + 0.375 * c1X + 0.375 * c2X + 0.125 * end.x;
    const midY = 0.125 * start.y + 0.375 * c1Y + 0.375 * c2Y + 0.125 * end.y;

    // Arrowhead at `toEnd` points along the incoming tangent (end - c2), which opposes side normal
    const toArrowPoints =
      edge.toEnd === 'arrow'
        ? buildArrowheadPolygon(end.x, end.y, end.x - c2X || -tn.nx, end.y - c2Y || -tn.ny)
        : null;

    // Arrowhead at `fromEnd` points back into `fromNode` (start - c1)
    const fromArrowPoints =
      edge.fromEnd === 'arrow'
        ? buildArrowheadPolygon(start.x, start.y, start.x - c1X || -fn.nx, start.y - c1Y || -fn.ny)
        : null;

    out.push({
      edge,
      fromSide,
      toSide,
      startX: start.x,
      startY: start.y,
      c1X,
      c1Y,
      c2X,
      c2Y,
      endX: end.x,
      endY: end.y,
      pathD,
      midX,
      midY,
      fromArrowPoints,
      toArrowPoints,
    });
  }

  return out;
}

export function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdownSafe(escapedText: string): string {
  // Process inline code first so formatting syntax inside backticks stays literal
  const codeSpans: string[] = [];
  let s = escapedText.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code class="vmark-canvas-md-code">${code}</code>`);
    return `\uE000${idx}\uE001`;
  });

  // Obsidian wikilinks `[[target|alias]]` or `[[target]]`
  s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => {
    const label = (alias || target).trim();
    return `<span class="vmark-canvas-md-link">${label}</span>`;
  });

  // Standard markdown links `[label](url)`
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string) => {
    return `<span class="vmark-canvas-md-link">${label}</span>`;
  });

  // Bold, italic, strikethrough, highlight
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/==([^=]+)==/g, '<mark class="vmark-canvas-md-mark">$1</mark>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');

  return s.replace(/\uE000(\d+)\uE001/g, (_m, idxStr: string) => codeSpans[Number(idxStr)] ?? '');
}

/**
 * Lightweight, 100% XSS-safe Markdown-to-HTML renderer tailored for JSON Canvas `text` nodes.
 * Escapes all raw HTML first before applying structural Markdown patterns.
 */
export function renderCanvasTextMarkdownSafe(rawMarkdown: string): string {
  const lf = String(rawMarkdown || '').replace(/\r\n?/g, '\n');
  if (!lf.trim()) return '';

  const lines = lf.split('\n');
  const htmlBlocks: string[] = [];
  let inCodeFence = false;
  let codeBuf: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      if (inCodeFence) {
        htmlBlocks.push(`<pre class="vmark-canvas-md-pre">${escapeHtmlText(codeBuf.join('\n'))}</pre>`);
        codeBuf = [];
        inCodeFence = false;
      } else {
        inCodeFence = true;
      }
      continue;
    }

    if (inCodeFence) {
      codeBuf.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      htmlBlocks.push('<div class="vmark-canvas-md-gap"></div>');
      continue;
    }

    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      htmlBlocks.push('<hr class="vmark-canvas-md-hr" />');
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const body = renderInlineMarkdownSafe(escapeHtmlText(headingMatch[2]));
      htmlBlocks.push(`<div class="vmark-canvas-md-h vmark-canvas-md-h${level}">${body}</div>`);
      continue;
    }

    const taskMatch = /^[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(trimmed);
    if (taskMatch) {
      const checked = taskMatch[1].toLowerCase() === 'x';
      const body = renderInlineMarkdownSafe(escapeHtmlText(taskMatch[2]));
      htmlBlocks.push(
        `<div class="vmark-canvas-md-li is-task${checked ? ' is-checked' : ''}"><span class="vmark-canvas-md-check">${checked ? '☑' : '☐'}</span><span>${body}</span></div>`
      );
      continue;
    }

    const ulMatch = /^[-*+]\s+(.*)$/.exec(trimmed);
    if (ulMatch) {
      const body = renderInlineMarkdownSafe(escapeHtmlText(ulMatch[1]));
      htmlBlocks.push(`<div class="vmark-canvas-md-li"><span class="vmark-canvas-md-bullet">•</span><span>${body}</span></div>`);
      continue;
    }

    const olMatch = /^(\d+)\.\s+(.*)$/.exec(trimmed);
    if (olMatch) {
      const body = renderInlineMarkdownSafe(escapeHtmlText(olMatch[2]));
      htmlBlocks.push(`<div class="vmark-canvas-md-li"><span class="vmark-canvas-md-bullet">${olMatch[1]}.</span><span>${body}</span></div>`);
      continue;
    }

    const bqMatch = /^>\s?(.*)$/.exec(trimmed);
    if (bqMatch) {
      const body = renderInlineMarkdownSafe(escapeHtmlText(bqMatch[1]));
      htmlBlocks.push(`<div class="vmark-canvas-md-quote">${body}</div>`);
      continue;
    }

    htmlBlocks.push(`<div class="vmark-canvas-md-p">${renderInlineMarkdownSafe(escapeHtmlText(line))}</div>`);
  }

  if (inCodeFence && codeBuf.length > 0) {
    htmlBlocks.push(`<pre class="vmark-canvas-md-pre">${escapeHtmlText(codeBuf.join('\n'))}</pre>`);
  }

  return htmlBlocks.join('');
}
