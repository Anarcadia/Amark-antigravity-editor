import { Node } from '@tiptap/core';
import {
  decodeUtf8Base64,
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

function extractFirstHtmlImgAttr(rawHtml: string): { src: string; alt: string } | null {
  const imgMatch = /<img\b([^>]*)>/i.exec(rawHtml);
  if (!imgMatch) return null;
  const attrs = imgMatch[1];
  const srcMatch = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
  const src = (srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? '').trim();
  if (!src) return null;
  const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const alt = altMatch?.[1] ?? altMatch?.[2] ?? '';
  return { src, alt };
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
      if (res.ok && res.base64 && res.mimeType) {
        revoke();
        activeBlobUrl = base64ToBlobUrl(res.base64, res.mimeType);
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
    if (
      destroyed ||
      triedRpc ||
      (/^https?:\/\//i.test(rawSrc) && Boolean(getMediaContext?.()?.wsPort))
    ) {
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
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.contentEditable = 'false';
      let currentNode = node;
      let cleanupImg: (() => void) | null = null;
      let lastRenderSig = '';

      const renderBlock = () => {
        const b64 = String(currentNode.attrs.rawBase64 ?? '');
        const kind = String(currentNode.attrs.rawKind ?? 'html_block') as RawPassthroughKind;
        const sig = `${b64}|${kind}|${contextKey(this.options.getMediaContext?.())}`;
        if (sig === lastRenderSig) return;
        lastRenderSig = sig;

        cleanupImg?.();
        cleanupImg = null;
        dom.innerHTML = '';
        const raw = decodeUtf8Base64(b64);
        dom.className = `vmark-raw-block is-${kind}`;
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
        stopEvent: (event) => {
          const target = event.target as HTMLElement | null;
          if (!target) return false;
          if (target.closest('.vmark-canvas-toolbar') || target.closest('.vmark-canvas-viewport')) {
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
    return ({ node }) => {
      const dom = document.createElement('span');
      dom.contentEditable = 'false';
      let currentNode = node;
      let cleanupImg: (() => void) | null = null;
      let lastRenderSig = '';

      const renderInline = () => {
        const b64 = String(currentNode.attrs.rawBase64 ?? '');
        const kind = String(currentNode.attrs.rawKind ?? 'html_inline') as RawPassthroughKind;
        const sig = `${b64}|${kind}|${contextKey(this.options.getMediaContext?.())}`;
        if (sig === lastRenderSig) return;
        lastRenderSig = sig;

        cleanupImg?.();
        cleanupImg = null;
        dom.innerHTML = '';
        const raw = decodeUtf8Base64(b64);
        dom.className = `vmark-raw-inline is-${kind}`;
        dom.title = raw;

        if (kind === 'escaped_char') {
          dom.textContent = raw.replace(/^\\/, '');
          return;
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

        dom.textContent = raw;
      };

      renderInline();
      this.storage.refreshListeners.add(renderInline);

      return {
        dom,
        stopEvent: (event) => {
          const target = event.target as HTMLElement | null;
          if (!target) return false;
          if (target.closest('.vmark-canvas-toolbar') || target.closest('.vmark-canvas-viewport')) {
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
