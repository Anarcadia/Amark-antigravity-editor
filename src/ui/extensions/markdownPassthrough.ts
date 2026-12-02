import { Node, type Editor } from '@tiptap/core';
import {
  decodeUtf8Base64,
  encodeUtf8Base64,
  type RawPassthroughKind,
} from '../../shared/markdownPassthrough.js';
import {
  base64ToBlobUrl,
  buildLoopbackMediaUrl,
  type MediaPreviewRuntimeContext,
} from './markdownImage.js';
import { mountJsonCanvasCard } from '../components/JsonCanvasPreview.js';

export interface PassthroughExtensionOptions {
  getMediaContext?: () => MediaPreviewRuntimeContext;
}

export interface PassthroughStorage {
  refreshListeners: Set<() => void>;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)(?:[?#].*)?$/i;
const CANVAS_EXT_RE = /\.canvas(?:[?#].*)?$/i;

function extractStandaloneSvgDataUri(rawHtml: string): string | null {
  const trimmed = rawHtml.trim();
  if (!/^<svg\b[\s\S]*<\/svg>$/i.test(trimmed)) return null;
  const withXmlns = /\bxmlns\s*=/i.test(trimmed)
    ? trimmed
    : trimmed.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withXmlns)}`;
}

function extractFirstHtmlImgAttr(rawHtml: string): {
  src: string;
  alt: string;
  width?: string;
  height?: string;
} | null {
  const imgMatch = /<img\b([^>]*)>/i.exec(rawHtml);
  if (!imgMatch) return null;
  const attrs = imgMatch[1];
  const srcMatch = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
  const src = (srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? '').trim();
  if (!src) return null;
  const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const alt = altMatch?.[1] ?? altMatch?.[2] ?? '';
  const widthMatch = /\bwidth\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s/>]+))/i.exec(attrs);
  const heightMatch = /\bheight\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s/>]+))/i.exec(attrs);
  const width = (widthMatch?.[1] ?? widthMatch?.[2] ?? widthMatch?.[3] ?? '').trim() || undefined;
  const height =
    (heightMatch?.[1] ?? heightMatch?.[2] ?? heightMatch?.[3] ?? '').trim() || undefined;
  return { src, alt, width, height };
}

const SAFE_HTML_PREVIEW_TAGS = new Set([
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'colgroup',
  'col',
  'div',
  'p',
  'span',
  'center',
  'figure',
  'figcaption',
  'details',
  'summary',
  'picture',
  'a',
  'img',
  'br',
  'hr',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'code',
  'pre',
  'kbd',
  'mark',
  'sup',
  'sub',
  'small',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);

const FORBIDDEN_HTML_PREVIEW_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'meta',
  'link',
  'base',
  'svg',
  'math',
]);

function applySafeSizeAttr(el: HTMLElement, prop: 'width' | 'height', rawVal: string | null): void {
  if (!rawVal) return;
  const v = rawVal.trim();
  if (/^\d{1,4}%$/.test(v)) {
    el.style[prop] = v;
  } else if (/^\d{1,4}(?:px)?$/i.test(v)) {
    const num = parseInt(v, 10);
    if (num > 0) {
      if (el.tagName === 'IMG' && prop === 'width') {
        el.style.maxWidth = `${num}px`;
        el.style.width = '100%';
      } else {
        el.style[prop] = `${num}px`;
      }
    }
  }
}

/**
 * Renders rich HTML containers (`<table width="100%">`, `<div align="center">`, `<figure>`,
 * `<details>`, `<p align="center">`) via a strict whitelist DOM sanitizer and wires ALL internal
 * `<img>` elements through Amark's authenticated media pipeline (`attachMediaImageElement`).
 * Returns a cleanup callback when rendered, or `null` if the HTML block is non-previewable (e.g. `<iframe>`).
 */
function renderSafeRichHtmlBlock(
  hostDom: HTMLElement,
  rawHtml: string,
  getMediaContext?: () => MediaPreviewRuntimeContext
): (() => void) | null {
  if (typeof DOMParser === 'undefined' || typeof document === 'undefined') return null;
  const trimmed = rawHtml.trim();
  if (!trimmed || /^<(?:iframe|video|audio|script|style|object|embed)\b/i.test(trimmed)) {
    return null;
  }

  let parsed: Document;
  try {
    parsed = new DOMParser().parseFromString(trimmed, 'text/html');
  } catch {
    return null;
  }

  const cleanups: Array<() => void> = [];
  let visibleContentCount = 0;

  const sanitizeNode = (srcNode: globalThis.Node): globalThis.Node | null => {
    if (srcNode.nodeType === 3) {
      const txt = srcNode.textContent ?? '';
      if (txt.trim()) visibleContentCount += 1;
      return document.createTextNode(txt);
    }
    if (srcNode.nodeType !== 1) return null;

    const srcEl = srcNode as Element;
    const tag = srcEl.tagName.toLowerCase();
    if (FORBIDDEN_HTML_PREVIEW_TAGS.has(tag)) return null;

    if (!SAFE_HTML_PREVIEW_TAGS.has(tag)) {
      const frag = document.createDocumentFragment();
      srcEl.childNodes.forEach((ch) => {
        const cleanCh = sanitizeNode(ch);
        if (cleanCh) frag.appendChild(cleanCh);
      });
      return frag;
    }

    if (tag === 'img') {
      const rawSrc = (srcEl.getAttribute('src') ?? '').trim();
      if (!rawSrc) return null;
      const img = document.createElement('img');
      img.className = 'vmark-inline-img';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = srcEl.getAttribute('alt') ?? '';
      const title = srcEl.getAttribute('title');
      if (title) img.title = title;
      applySafeSizeAttr(img, 'width', srcEl.getAttribute('width'));
      applySafeSizeAttr(img, 'height', srcEl.getAttribute('height'));
      visibleContentCount += 1;
      cleanups.push(attachMediaImageElement(img, rawSrc, getMediaContext));
      return img;
    }

    const outEl = document.createElement(tag);
    if (tag === 'a') {
      const rawHref = (srcEl.getAttribute('href') ?? '').trim();
      if (rawHref && !/^\s*(?:javascript|vbscript|data):/i.test(rawHref)) {
        outEl.setAttribute('href', rawHref);
      }
      outEl.addEventListener('click', (e) => {
        e.preventDefault();
      });
    } else if (tag === 'details') {
      if (srcEl.hasAttribute('open')) outEl.setAttribute('open', '');
    }

    const align = srcEl.getAttribute('align')?.toLowerCase();
    if (align === 'left' || align === 'center' || align === 'right') {
      outEl.style.textAlign = align;
    }
    const valign = srcEl.getAttribute('valign')?.toLowerCase();
    if ((tag === 'td' || tag === 'th' || tag === 'tr') && (valign === 'top' || valign === 'middle' || valign === 'bottom')) {
      outEl.style.verticalAlign = valign;
    }
    if (tag === 'td' || tag === 'th') {
      const colspan = parseInt(srcEl.getAttribute('colspan') ?? '', 10);
      const rowspan = parseInt(srcEl.getAttribute('rowspan') ?? '', 10);
      if (colspan > 1 && colspan <= 24) outEl.setAttribute('colspan', String(colspan));
      if (rowspan > 1 && rowspan <= 48) outEl.setAttribute('rowspan', String(rowspan));
    }
    if (tag === 'table' || tag === 'td' || tag === 'th' || tag === 'div' || tag === 'p') {
      applySafeSizeAttr(outEl, 'width', srcEl.getAttribute('width'));
    }

    srcEl.childNodes.forEach((ch) => {
      const cleanCh = sanitizeNode(ch);
      if (cleanCh) outEl.appendChild(cleanCh);
    });
    return outEl;
  };

  const wrapper = document.createElement('div');
  wrapper.className = 'vmark-html-preview';
  parsed.body.childNodes.forEach((ch) => {
    const cleanCh = sanitizeNode(ch);
    if (cleanCh) wrapper.appendChild(cleanCh);
  });

  if (visibleContentCount === 0) {
    cleanups.forEach((fn) => fn());
    return null;
  }

  hostDom.appendChild(wrapper);
  return () => {
    for (const fn of cleanups) {
      fn();
    }
  };
}

export function parseObsidianEmbed(raw: string): {
  target: string;
  alt: string;
  widthPx: number | null;
  heightPx: number | null;
  isImage: boolean;
  isCanvas: boolean;
} {
  const inner = raw
    .replace(/^!\[\[/, '')
    .replace(/\]\]$/, '')
    .replace(/\\\|/g, '|')
    .trim();
  const parts = inner.split('|').map((s) => s.trim());
  const target = parts[0] ?? '';
  let alt = target;
  let widthPx: number | null = null;
  let heightPx: number | null = null;

  if (parts.length >= 2) {
    const lastPart = parts[parts.length - 1];
    const sizeMatch = /^(\d{1,4})(?:x(\d{1,4}))?$/.exec(lastPart);
    if (sizeMatch) {
      widthPx = Number(sizeMatch[1]) || null;
      heightPx = sizeMatch[2] ? Number(sizeMatch[2]) || null : null;
      alt = parts.length > 2 ? parts.slice(1, -1).join('|').trim() || target : target;
    } else {
      alt = parts.slice(1).join('|').trim() || target;
    }
  }

  return {
    target,
    alt,
    widthPx,
    heightPx,
    isImage: IMAGE_EXT_RE.test(target),
    isCanvas: CANVAS_EXT_RE.test(target),
  };
}

function contextKey(ctx?: MediaPreviewRuntimeContext): string {
  if (!ctx) return '';
  const tok = (ctx.mediaToken || ctx.wsToken || '').slice(0, 8);
  return `${ctx.wsPort ?? 0}|${tok}|${ctx.sessionId ?? ''}|${ctx.docId ?? ''}|${
    ctx.filePath ?? ''
  }|${ctx.locale ?? ''}`;
}

function attachMediaImageElement(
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

  const applyFallback = async () => {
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
      if (res.ok && res.mimeType && (res.blobUrl || res.base64)) {
        revoke();
        activeBlobUrl = res.blobUrl ?? base64ToBlobUrl(res.base64!, res.mimeType);
        imgEl.classList.remove('is-broken');
        imgEl.src = activeBlobUrl;
      } else {
        imgEl.classList.add('is-broken');
        imgEl.title = `${rawSrc} (${res.error || 'Image unavailable'})`;
      }
    } catch (err) {
      if (!destroyed) {
        imgEl.classList.add('is-broken');
        imgEl.title = `${rawSrc} (${err instanceof Error ? err.message : String(err)})`;
      }
    }
  };

  const ctx = getMediaContext?.() ?? {};
  if (/^(?:data:|blob:)/i.test(rawSrc)) {
    imgEl.src = rawSrc;
  } else {
    const loopback = buildLoopbackMediaUrl(rawSrc, ctx);
    if (loopback) {
      imgEl.src = loopback;
    } else {
      triedRpc = true;
      void applyFallback();
    }
  }

  imgEl.addEventListener('error', () => {
    if (destroyed || triedRpc || /^(?:data:|blob:)/i.test(rawSrc)) {
      imgEl.classList.add('is-broken');
      return;
    }
    triedRpc = true;
    void applyFallback();
  });

  return () => {
    destroyed = true;
    revoke();
  };
}

export interface ParsedFootnoteEntry {
  id: string;
  normalizedId: string;
  bodyLines: string[];
  plainSummary: string;
}

interface FootnoteUiStrings {
  badgeTitle: string;
  editBtn: string;
  doneBtn: string;
  cancelBtn: string;
  jumpBackTitle: string;
  jumpToDefHint: string;
  missingDefHint: string;
  dblClickEditHint: string;
  emptyBodyPlaceholder: string;
  inlineFootnotePrefix: string;
}

function getFootnoteUiStrings(locale?: string): FootnoteUiStrings {
  if (locale === 'en') {
    return {
      badgeTitle: 'Footnotes',
      editBtn: 'Edit',
      doneBtn: 'Done',
      cancelBtn: 'Cancel',
      jumpBackTitle: 'Jump back to reference in text',
      jumpToDefHint: 'Click to jump to footnote at bottom',
      missingDefHint: 'No matching footnote definition found',
      dblClickEditHint: 'Double-click to edit footnote Markdown',
      emptyBodyPlaceholder: '(Empty footnote)',
      inlineFootnotePrefix: 'Inline footnote',
    };
  }
  if (locale === 'ja') {
    return {
      badgeTitle: '脚注',
      editBtn: '編集',
      doneBtn: '完了',
      cancelBtn: 'キャンセル',
      jumpBackTitle: '本文の参照位置へ戻る',
      jumpToDefHint: 'クリックして文末の脚注へ移動',
      missingDefHint: '対応する脚注定義が見つかりません',
      dblClickEditHint: 'ダブルクリックで脚注ソースを編集',
      emptyBodyPlaceholder: '（空の脚注）',
      inlineFootnotePrefix: 'インライン脚注',
    };
  }
  return {
    badgeTitle: '脚注',
    editBtn: '编辑',
    doneBtn: '完成',
    cancelBtn: '取消',
    jumpBackTitle: '返回正文引用位置',
    jumpToDefHint: '点击跳转至文末对应脚注',
    missingDefHint: '未找到对应的文末脚注定义',
    dblClickEditHint: '双击可直接编辑脚注源码',
    emptyBodyPlaceholder: '（空脚注）',
    inlineFootnotePrefix: '行内脚注',
  };
}

export function parseFootnoteDefinitions(raw: string): ParsedFootnoteEntry[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const entries: Array<{ id: string; normalizedId: string; bodyLines: string[] }> = [];
  let current: { id: string; normalizedId: string; bodyLines: string[] } | null = null;

  const defStartRe = /^[ \t]{0,3}\[\^([^\]\r\n]+)\]:[ \t]*(.*)$/;
  for (const line of lines) {
    const m = defStartRe.exec(line);
    if (m) {
      const id = m[1].trim();
      const firstBody = m[2] ?? '';
      current = {
        id,
        normalizedId: id.toLowerCase(),
        bodyLines: firstBody.length > 0 ? [firstBody] : [],
      };
      entries.push(current);
    } else if (current) {
      current.bodyLines.push(line.replace(/^(?: {1,4}|\t)/, ''));
    }
  }

  return entries.map((entry) => {
    const rawJoined = entry.bodyLines.join('\n').trim();
    const plain = rawJoined
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => alt || '[image]')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)')
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    const plainSummary = plain.length > 280 ? `${plain.slice(0, 278)}…` : plain;
    return {
      ...entry,
      plainSummary,
    };
  });
}

function appendInlineFootnoteRuns(parent: HTMLElement, text: string): void {
  const tokenRe =
    /`([^`\n]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]|\*\*([^*\n]+)\*\*|==([^=\n]+)==|(https?:\/\/[^\s<>()]+)/g;
  let cursor = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > cursor) {
      parent.appendChild(document.createTextNode(text.slice(cursor, m.index)));
    }
    if (m[1] !== undefined) {
      const codeEl = document.createElement('code');
      codeEl.className = 'vmark-footnote-code';
      codeEl.textContent = m[1];
      parent.appendChild(codeEl);
      cursor = m.index + m[0].length;
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const a = document.createElement('a');
      a.className = 'vmark-footnote-link';
      a.href = m[3];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = m[2];
      a.title = m[3];
      parent.appendChild(a);
      cursor = m.index + m[0].length;
    } else if (m[4] !== undefined) {
      const span = document.createElement('span');
      span.className = 'vmark-footnote-wikilink';
      span.textContent = m[5] ? m[5].trim() : m[4].trim();
      span.title = `[[${m[4]}${m[5] ? `|${m[5]}` : ''}]]`;
      parent.appendChild(span);
      cursor = m.index + m[0].length;
    } else if (m[6] !== undefined) {
      const strong = document.createElement('strong');
      strong.textContent = m[6];
      parent.appendChild(strong);
      cursor = m.index + m[0].length;
    } else if (m[7] !== undefined) {
      const mark = document.createElement('mark');
      mark.className = 'vmark-footnote-mark';
      mark.textContent = m[7];
      parent.appendChild(mark);
      cursor = m.index + m[0].length;
    } else if (m[8] !== undefined) {
      const rawUrl = m[8];
      const trimmedUrl = rawUrl.replace(/[.,;:!?)\]】》”’。，；：！？]+$/, '');
      const trailing = rawUrl.slice(trimmedUrl.length);
      const a = document.createElement('a');
      a.className = 'vmark-footnote-link';
      a.href = trimmedUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = trimmedUrl;
      parent.appendChild(a);
      if (trailing) {
        parent.appendChild(document.createTextNode(trailing));
      }
      cursor = m.index + m[0].length;
    }
  }

  if (cursor < text.length) {
    parent.appendChild(document.createTextNode(text.slice(cursor)));
  }
}

function appendFormattedFootnoteBody(
  container: HTMLElement,
  bodyLines: string[],
  emptyPlaceholder: string
): void {
  // Trim leading/trailing blank lines
  let start = 0;
  let end = bodyLines.length;
  while (start < end && !bodyLines[start].trim()) start += 1;
  while (end > start && !bodyLines[end - 1].trim()) end -= 1;

  if (start >= end) {
    const emptyEl = document.createElement('span');
    emptyEl.className = 'vmark-footnote-empty';
    emptyEl.textContent = emptyPlaceholder;
    container.appendChild(emptyEl);
    return;
  }

  const paragraphs: string[][] = [];
  let curPara: string[] = [];
  for (let i = start; i < end; i += 1) {
    const line = bodyLines[i];
    if (!line.trim()) {
      if (curPara.length > 0) {
        paragraphs.push(curPara);
        curPara = [];
      }
    } else {
      curPara.push(line);
    }
  }
  if (curPara.length > 0) {
    paragraphs.push(curPara);
  }

  paragraphs.forEach((paraLines) => {
    const p = document.createElement('p');
    p.className = 'vmark-footnote-para';
    paraLines.forEach((line, idx) => {
      if (idx > 0) {
        p.appendChild(document.createElement('br'));
      }
      appendInlineFootnoteRuns(p, line);
    });
    container.appendChild(p);
  });
}

function findFootnoteSummaryInEditor(editor: Editor | undefined, normalizedId: string): string | null {
  if (!editor?.state?.doc || !normalizedId) return null;
  let found: string | null = null;
  editor.state.doc.descendants((n) => {
    if (found !== null) return false;
    if (
      (n.type.name === 'amarkRawBlock' || n.type.name === 'amarkRawInline') &&
      n.attrs?.rawKind === 'footnote_def'
    ) {
      const raw = decodeUtf8Base64(String(n.attrs.rawBase64 ?? ''));
      const entries = parseFootnoteDefinitions(raw);
      const match = entries.find((e) => e.normalizedId === normalizedId);
      if (match) {
        found = match.plainSummary;
        return false;
      }
    }
    return true;
  });
  return found;
}

function flashAndScrollToFootnoteAttr(
  originEl: HTMLElement,
  attrName: 'data-amark-fn-def-id' | 'data-amark-fn-ref-id',
  normalizedId: string
): boolean {
  const scopeRoot =
    (originEl.closest('.ProseMirror') as HTMLElement | null) ??
    (originEl.ownerDocument?.body as HTMLElement | null);
  if (!scopeRoot || !normalizedId) return false;

  const candidates = Array.from(scopeRoot.querySelectorAll(`[${attrName}]`)) as HTMLElement[];
  const target = candidates.find((el) => el.getAttribute(attrName) === normalizedId);
  if (!target) return false;

  target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  target.classList.remove('is-fn-flash');
  // Force reflow so consecutive clicks re-trigger highlight animation
  void target.offsetWidth;
  target.classList.add('is-fn-flash');
  setTimeout(() => {
    target.classList.remove('is-fn-flash');
  }, 1500);
  return true;
}

export const RawMarkdownBlock = Node.create<PassthroughExtensionOptions, PassthroughStorage>({
  name: 'amarkRawBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addOptions() {
    return {
      getMediaContext: undefined,
    };
  },

  addStorage() {
    return {
      refreshListeners: new Set<() => void>(),
    };
  },

  addAttributes() {
    return {
      rawBase64: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-amark-raw-block') ?? '',
      },
      rawKind: {
        default: 'html_block',
        parseHTML: (el) => el.getAttribute('data-amark-raw-kind') ?? 'html_block',
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-amark-raw-block]' }];
  },

  renderHTML({ node }) {
    return [
      'div',
      {
        'data-amark-raw-block': String(node.attrs.rawBase64 ?? ''),
        'data-amark-raw-kind': String(node.attrs.rawKind ?? 'html_block'),
      },
      '✦',
    ];
  },

  renderText({ node }) {
    return decodeUtf8Base64(String(node.attrs.rawBase64 ?? ''));
  },

  onBeforeCreate() {
    const spec = this.type?.spec as { leafText?: (n: { attrs?: Record<string, unknown> }) => string } | undefined;
    if (spec) {
      spec.leafText = (n) => decodeUtf8Base64(String(n.attrs?.rawBase64 ?? ''));
    }
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('div');
      dom.contentEditable = 'false';
      let currentNode = node;
      let cleanupImg: (() => void) | null = null;
      let lastRenderSig = '';
      let isEditingFootnote = false;

      const commitRawMarkdown = (nextRawInput: string) => {
        const cleaned = nextRawInput.replace(/\r\n/g, '\n').replace(/\n+$/, '');
        isEditingFootnote = false;
        lastRenderSig = '';
        if (!cleaned.trim()) {
          renderBlock();
          return;
        }
        const nextB64 = encodeUtf8Base64(cleaned);
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if (typeof pos === 'number' && editor?.view && nextB64 !== currentNode.attrs.rawBase64) {
          const tr = editor.state.tr.setNodeMarkup(pos, undefined, {
            ...currentNode.attrs,
            rawBase64: nextB64,
          });
          editor.view.dispatch(tr);
        } else {
          renderBlock();
        }
      };

      const enterFootnoteEditMode = () => {
        if (isEditingFootnote) return;
        isEditingFootnote = true;
        lastRenderSig = '';
        renderBlock();
      };

      const renderBlock = () => {
        const b64 = String(currentNode.attrs.rawBase64 ?? '');
        const kind = String(currentNode.attrs.rawKind ?? 'html_block') as RawPassthroughKind;
        const ctx = this.options.getMediaContext?.();
        const sig = `${b64}|${kind}|${isEditingFootnote ? 'edit' : 'view'}|${contextKey(ctx)}`;
        if (sig === lastRenderSig) return;
        lastRenderSig = sig;

        cleanupImg?.();
        cleanupImg = null;
        dom.innerHTML = '';
        const raw = decodeUtf8Base64(b64);
        dom.className = `vmark-raw-block is-${kind}${isEditingFootnote ? ' is-editing' : ''}`;

        if (kind === 'footnote_def') {
          const ui = getFootnoteUiStrings(ctx?.locale);
          if (isEditingFootnote) {
            dom.title = '';
            const wrap = document.createElement('div');
            wrap.className = 'vmark-footnote-editor-wrap';

            const textarea = document.createElement('textarea');
            textarea.className = 'vmark-footnote-editor';
            textarea.value = raw;
            textarea.rows = Math.min(12, Math.max(2, raw.split('\n').length));
            textarea.spellcheck = false;

            const actions = document.createElement('div');
            actions.className = 'vmark-footnote-actions';

            const hint = document.createElement('span');
            hint.className = 'vmark-footnote-shortcut-hint';
            hint.textContent = 'Ctrl/⌘ + Enter';

            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'vmark-footnote-btn is-secondary';
            cancelBtn.textContent = ui.cancelBtn;
            cancelBtn.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              isEditingFootnote = false;
              lastRenderSig = '';
              renderBlock();
            });

            const doneBtn = document.createElement('button');
            doneBtn.type = 'button';
            doneBtn.className = 'vmark-footnote-btn is-primary';
            doneBtn.textContent = ui.doneBtn;
            doneBtn.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              commitRawMarkdown(textarea.value);
            });

            textarea.addEventListener('keydown', (e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                e.preventDefault();
                isEditingFootnote = false;
                lastRenderSig = '';
                renderBlock();
              } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                commitRawMarkdown(textarea.value);
              }
            });

            actions.appendChild(hint);
            actions.appendChild(cancelBtn);
            actions.appendChild(doneBtn);
            wrap.appendChild(textarea);
            wrap.appendChild(actions);
            dom.appendChild(wrap);

            queueMicrotask(() => {
              if (textarea.isConnected) {
                textarea.focus();
                textarea.setSelectionRange(textarea.value.length, textarea.value.length);
              }
            });
            return;
          }

          const entries = parseFootnoteDefinitions(raw);
          if (entries.length > 0) {
            dom.title = ui.dblClickEditHint;

            const header = document.createElement('div');
            header.className = 'vmark-footnote-header';

            const badge = document.createElement('span');
            badge.className = 'vmark-raw-badge is-footnote-badge';
            badge.textContent =
              entries.length > 1 ? `${ui.badgeTitle} · ${entries.length}` : ui.badgeTitle;

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'vmark-footnote-edit-btn';
            editBtn.textContent = ui.editBtn;
            editBtn.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              enterFootnoteEditMode();
            });

            header.appendChild(badge);
            header.appendChild(editBtn);
            dom.appendChild(header);

            const list = document.createElement('div');
            list.className = 'vmark-footnote-list';

            entries.forEach((entry) => {
              const item = document.createElement('div');
              item.className = 'vmark-footnote-item';
              item.setAttribute('data-amark-fn-def-id', entry.normalizedId);

              const idCol = document.createElement('div');
              idCol.className = 'vmark-footnote-id-col';

              const idBadge = document.createElement('span');
              idBadge.className = 'vmark-footnote-id';
              idBadge.textContent = `[${entry.id}]`;

              const backBtn = document.createElement('button');
              backBtn.type = 'button';
              backBtn.className = 'vmark-footnote-backref';
              backBtn.textContent = '↩';
              backBtn.title = ui.jumpBackTitle;
              backBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                flashAndScrollToFootnoteAttr(dom, 'data-amark-fn-ref-id', entry.normalizedId);
              });

              idCol.appendChild(idBadge);
              idCol.appendChild(backBtn);

              const contentCol = document.createElement('div');
              contentCol.className = 'vmark-footnote-content';
              appendFormattedFootnoteBody(contentCol, entry.bodyLines, ui.emptyBodyPlaceholder);

              item.addEventListener('dblclick', (e) => {
                const t = e.target as HTMLElement | null;
                if (t?.closest('a, button')) return;
                e.preventDefault();
                e.stopPropagation();
                enterFootnoteEditMode();
              });

              item.appendChild(idCol);
              item.appendChild(contentCol);
              list.appendChild(item);
            });

            dom.appendChild(list);
            return;
          }
        }

        dom.title = '原样保护区块（保存时 100% 原字节写回；如需编辑内部源码请切至「源码」模式）';

        if (kind === 'html_block') {
          const svgDataUri = extractStandaloneSvgDataUri(raw);
          if (svgDataUri) {
            const img = document.createElement('img');
            img.className = 'vmark-inline-img';
            img.loading = 'lazy';
            img.decoding = 'async';
            img.alt = 'SVG Diagram';
            img.src = svgDataUri;
            dom.appendChild(img);
            return;
          }
          const richCleanup = renderSafeRichHtmlBlock(dom, raw, this.options.getMediaContext);
          if (richCleanup) {
            cleanupImg = richCleanup;
            return;
          }
          const imgInfo = extractFirstHtmlImgAttr(raw);
          if (imgInfo) {
            const img = document.createElement('img');
            img.className = 'vmark-inline-img';
            img.loading = 'lazy';
            img.decoding = 'async';
            img.alt = imgInfo.alt;
            dom.appendChild(img);
            cleanupImg = attachMediaImageElement(img, imgInfo.src, this.options.getMediaContext);
            return;
          }
        }

        const badge = document.createElement('span');
        badge.className = 'vmark-raw-badge';
        badge.textContent =
          kind === 'math_block'
            ? '∑ 公式块'
            : kind === 'footnote_def'
              ? '脚注定义'
              : kind === 'ref_def'
                ? '引用链接定义'
                : kind === 'html_comment'
                  ? '注释'
                  : '原样块';

        const code = document.createElement('pre');
        code.className = 'vmark-raw-pre';
        code.textContent =
          kind === 'math_block' ? raw.replace(/^\$\$\s*|\s*\$\$$/g, '').trim() || raw : raw;

        dom.appendChild(badge);
        dom.appendChild(code);
      };

      renderBlock();
      this.storage.refreshListeners.add(renderBlock);

      return {
        dom,
        ignoreMutation: () => true,
        stopEvent: (event) => {
          if (isEditingFootnote) return true;
          const target = event.target as HTMLElement | null;
          if (!target) return false;
          if (
            target.closest(
              '.vmark-canvas-toolbar, .vmark-canvas-viewport, .vmark-footnote-edit-btn, .vmark-footnote-backref, .vmark-footnote-link, .vmark-footnote-editor-wrap'
            )
          ) {
            return true;
          }
          return false;
        },
        update: (updated) => {
          if (updated.type !== currentNode.type) return false;
          currentNode = updated;
          renderBlock();
          return true;
        },
        destroy: () => {
          this.storage.refreshListeners.delete(renderBlock);
          cleanupImg?.();
          cleanupImg = null;
        },
      };
    };
  },
});

export const RawMarkdownInline = Node.create<PassthroughExtensionOptions, PassthroughStorage>({
  name: 'amarkRawInline',
  inline: true,
  group: 'inline',
  atom: true,
  selectable: true,

  addOptions() {
    return {
      getMediaContext: undefined,
    };
  },

  addStorage() {
    return {
      refreshListeners: new Set<() => void>(),
    };
  },

  addAttributes() {
    return {
      rawBase64: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-amark-raw-inline') ?? '',
      },
      rawKind: {
        default: 'html_inline',
        parseHTML: (el) => el.getAttribute('data-amark-raw-kind') ?? 'html_inline',
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-amark-raw-inline]' }];
  },

  renderHTML({ node }) {
    return [
      'span',
      {
        'data-amark-raw-inline': String(node.attrs.rawBase64 ?? ''),
        'data-amark-raw-kind': String(node.attrs.rawKind ?? 'html_inline'),
      },
      '✦',
    ];
  },

  renderText({ node }) {
    return decodeUtf8Base64(String(node.attrs.rawBase64 ?? ''));
  },

  onBeforeCreate() {
    const spec = this.type?.spec as { leafText?: (n: { attrs?: Record<string, unknown> }) => string } | undefined;
    if (spec) {
      spec.leafText = (n) => decodeUtf8Base64(String(n.attrs?.rawBase64 ?? ''));
    }
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('span');
      dom.contentEditable = 'false';
      let currentNode = node;
      let cleanupImg: (() => void) | null = null;
      let lastRenderSig = '';
      let isEditingInlineFn = false;

      const commitInlineRaw = (nextRaw: string) => {
        isEditingInlineFn = false;
        lastRenderSig = '';
        if (!nextRaw.trim()) {
          renderInline();
          return;
        }
        const nextB64 = encodeUtf8Base64(nextRaw);
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if (typeof pos === 'number' && editor?.view && nextB64 !== currentNode.attrs.rawBase64) {
          const tr = editor.state.tr.setNodeMarkup(pos, undefined, {
            ...currentNode.attrs,
            rawBase64: nextB64,
          });
          editor.view.dispatch(tr);
        } else {
          renderInline();
        }
      };

      const renderInline = () => {
        const b64 = String(currentNode.attrs.rawBase64 ?? '');
        const kind = String(currentNode.attrs.rawKind ?? 'html_inline') as RawPassthroughKind;
        const ctx = this.options.getMediaContext?.();
        const sig = `${b64}|${kind}|${isEditingInlineFn ? 'edit' : 'view'}|${contextKey(ctx)}`;
        if (sig === lastRenderSig) return;
        lastRenderSig = sig;

        cleanupImg?.();
        cleanupImg = null;
        dom.innerHTML = '';
        dom.removeAttribute('data-amark-fn-ref-id');
        dom.removeAttribute('data-amark-fn-def-id');
        const raw = decodeUtf8Base64(b64);
        dom.className = `vmark-raw-inline is-${kind}${isEditingInlineFn ? ' is-editing' : ''}`;
        dom.title = raw;

        if (kind === 'escaped_char') {
          dom.textContent = raw.replace(/^\\/, '');
          return;
        }

        if (kind === 'footnote_ref') {
          const ui = getFootnoteUiStrings(ctx?.locale);
          const refId = raw.replace(/^\[\^/, '').replace(/\]$/, '').trim();
          const normalizedId = refId.toLowerCase();
          dom.setAttribute('data-amark-fn-ref-id', normalizedId);
          dom.textContent = `[${refId || raw}]`;

          const refreshRefTooltip = () => {
            const summary = findFootnoteSummaryInEditor(editor, normalizedId);
            if (summary !== null) {
              dom.title = summary
                ? `[^${refId}]: ${summary}\n(${ui.jumpToDefHint})`
                : `[^${refId}] (${ui.jumpToDefHint})`;
            } else {
              dom.title = `[^${refId}] (${ui.missingDefHint})`;
            }
          };
          refreshRefTooltip();
          dom.onmouseenter = refreshRefTooltip;
          dom.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            flashAndScrollToFootnoteAttr(dom, 'data-amark-fn-def-id', normalizedId);
          };
          return;
        }

        if (kind === 'footnote_inline') {
          const ui = getFootnoteUiStrings(ctx?.locale);
          const inner = raw.startsWith('^[') && raw.endsWith(']') ? raw.slice(2, -1) : raw;
          if (isEditingInlineFn) {
            dom.title = '';
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'vmark-footnote-inline-input';
            input.value = inner;
            input.size = Math.min(42, Math.max(12, inner.length + 2));
            input.addEventListener('keydown', (e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                e.preventDefault();
                isEditingInlineFn = false;
                lastRenderSig = '';
                renderInline();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const trimmedVal = input.value.trim();
                if (!trimmedVal) {
                  isEditingInlineFn = false;
                  lastRenderSig = '';
                  renderInline();
                  return;
                }
                const formatted =
                  trimmedVal.startsWith('^[') && trimmedVal.endsWith(']')
                    ? trimmedVal
                    : `^[${input.value}]`;
                commitInlineRaw(formatted);
              }
            });
            input.addEventListener('blur', () => {
              if (!isEditingInlineFn) return;
              const trimmedVal = input.value.trim();
              if (trimmedVal && input.value !== inner) {
                const formatted =
                  trimmedVal.startsWith('^[') && trimmedVal.endsWith(']')
                    ? trimmedVal
                    : `^[${input.value}]`;
                commitInlineRaw(formatted);
              } else {
                isEditingInlineFn = false;
                lastRenderSig = '';
                renderInline();
              }
            });
            dom.appendChild(input);
            queueMicrotask(() => {
              if (input.isConnected) {
                input.focus();
                input.select();
              }
            });
            return;
          }

          const compactInner = inner.replace(/\s+/g, ' ').trim();
          const preview =
            compactInner.length > 18 ? `${compactInner.slice(0, 16)}…` : compactInner || '⁺';
          dom.textContent = `^[${preview}]`;
          dom.title = `${ui.inlineFootnotePrefix}: ${compactInner || raw}\n(${ui.dblClickEditHint})`;
          dom.ondblclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            isEditingInlineFn = true;
            lastRenderSig = '';
            renderInline();
          };
          return;
        }

        if (kind === 'footnote_def') {
          // Single-line footnote definition inside a Callout/Blockquote/List container
          const ui = getFootnoteUiStrings(ctx?.locale);
          const entries = parseFootnoteDefinitions(raw);
          if (entries.length === 1) {
            const entry = entries[0];
            dom.setAttribute('data-amark-fn-def-id', entry.normalizedId);
            dom.title = ui.dblClickEditHint;
            const idBadge = document.createElement('span');
            idBadge.className = 'vmark-footnote-id';
            idBadge.textContent = `[${entry.id}]`;
            const bodySpan = document.createElement('span');
            bodySpan.className = 'vmark-footnote-inline-def-body';
            appendInlineFootnoteRuns(bodySpan, entry.bodyLines.join(' ').trim());
            dom.appendChild(idBadge);
            dom.appendChild(bodySpan);
            return;
          }
        }

        if (kind === 'obsidian_embed') {
          const parsed = parseObsidianEmbed(raw);
          if (parsed.isImage && parsed.target) {
            const img = document.createElement('img');
            img.className = 'vmark-inline-img';
            img.loading = 'lazy';
            img.decoding = 'async';
            img.alt = parsed.alt;
            if (parsed.widthPx) {
              img.style.maxWidth = `${parsed.widthPx}px`;
              if (parsed.heightPx) {
                img.style.width = `${parsed.widthPx}px`;
                img.style.height = `${parsed.heightPx}px`;
                img.style.objectFit = 'contain';
              }
            }
            dom.appendChild(img);
            cleanupImg = attachMediaImageElement(img, parsed.target, this.options.getMediaContext);
            return;
          }
          if (parsed.isCanvas && parsed.target) {
            dom.className = `vmark-raw-inline is-${kind} is-canvas-embed`;
            cleanupImg = mountJsonCanvasCard(dom, {
              target: parsed.target,
              alt: parsed.alt,
              rawEmbed: raw,
              widthPx: parsed.widthPx,
              heightPx: parsed.heightPx,
              getMediaContext: this.options.getMediaContext,
            });
            return;
          }
          dom.textContent = `📎 ${raw}`;
          return;
        }

        if (kind === 'math_inline') {
          dom.textContent = raw.slice(1, -1).trim() || raw;
          return;
        }

        if (kind === 'ref_link') {
          const m = /^\[([^\]]+)\]\s*\[([^\]]*)\]$/.exec(raw);
          dom.textContent = m ? m[1] : raw;
          return;
        }

        if (kind === 'html_inline') {
          const imgInfo = extractFirstHtmlImgAttr(raw);
          if (imgInfo) {
            dom.className = `vmark-raw-inline is-${kind} is-inline-img-wrap`;
            const img = document.createElement('img');
            img.className = 'vmark-inline-img is-inline-badge';
            img.loading = 'lazy';
            img.decoding = 'async';
            img.alt = imgInfo.alt;
            if (imgInfo.width) applySafeSizeAttr(img, 'width', imgInfo.width);
            if (imgInfo.height) applySafeSizeAttr(img, 'height', imgInfo.height);
            dom.appendChild(img);
            cleanupImg = attachMediaImageElement(img, imgInfo.src, this.options.getMediaContext);
            return;
          }
        }

        dom.textContent = raw;
      };

      renderInline();
      this.storage.refreshListeners.add(renderInline);

      return {
        dom,
        ignoreMutation: () => true,
        stopEvent: (event) => {
          if (isEditingInlineFn) return true;
          const target = event.target as HTMLElement | null;
          if (!target) return false;
          if (
            target.closest(
              '.vmark-canvas-toolbar, .vmark-canvas-viewport, .vmark-footnote-link, .vmark-footnote-inline-input'
            ) ||
            (event.type === 'click' && dom.classList.contains('is-footnote_ref')) ||
            (event.type === 'dblclick' && dom.classList.contains('is-footnote_inline'))
          ) {
            return true;
          }
          return false;
        },
        update: (updated) => {
          if (updated.type !== currentNode.type) return false;
          currentNode = updated;
          renderInline();
          return true;
        },
        destroy: () => {
          this.storage.refreshListeners.delete(renderInline);
          cleanupImg?.();
          cleanupImg = null;
        },
      };
    };
  },
});
