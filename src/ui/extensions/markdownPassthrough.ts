import { Node } from '@tiptap/core';
import {
  decodeUtf8Base64,
  type RawPassthroughKind,
} from '../../shared/markdownPassthrough.js';
import {
  buildLoopbackMediaUrl,
  type MediaPreviewRuntimeContext,
} from './markdownImage.js';

export interface PassthroughExtensionOptions {
  getMediaContext?: () => MediaPreviewRuntimeContext;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)(?:[?#].*)?$/i;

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

function parseObsidianEmbed(raw: string): {
  target: string;
  widthPx: number | null;
  isImage: boolean;
} {
  const inner = raw.replace(/^!\[\[/, '').replace(/\]\]$/, '').trim();
  const pipeIdx = inner.indexOf('|');
  const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
  const sizeSpec = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : '';
  const widthMatch = /^(\d{2,4})(?:x\d+)?$/.exec(sizeSpec);
  const widthPx = widthMatch ? Number(widthMatch[1]) : null;
  return {
    target,
    widthPx,
    isImage: IMAGE_EXT_RE.test(target),
  };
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
    const res = await ctx.fetchViaRpc({
      docId: ctx.docId,
      docPath: ctx.filePath,
      src: rawSrc,
    });
    if (destroyed) return;
    if (res.ok && res.base64 && res.mimeType) {
      revoke();
      const bin = atob(res.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      activeBlobUrl = URL.createObjectURL(new Blob([bytes], { type: res.mimeType }));
      imgEl.classList.remove('is-broken');
      imgEl.src = activeBlobUrl;
    } else {
      imgEl.classList.add('is-broken');
      imgEl.title = `${rawSrc} (${res.error || 'Image unavailable'})`;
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
    if (destroyed || triedRpc) {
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

export const RawMarkdownBlock = Node.create<PassthroughExtensionOptions>({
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

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.contentEditable = 'false';
      let cleanupImg: (() => void) | null = null;

      const renderBlock = (b64: string, kind: RawPassthroughKind) => {
        cleanupImg?.();
        cleanupImg = null;
        dom.innerHTML = '';
        const raw = decodeUtf8Base64(b64);
        dom.className = `vmark-raw-block is-${kind}`;
        dom.title = '原样保护区块（保存时 100% 原字节写回；如需编辑内部源码请切至「源码」模式）';

        if (kind === 'html_block') {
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
                  : 'HTML 原样块';

        const code = document.createElement('pre');
        code.className = 'vmark-raw-pre';
        code.textContent =
          kind === 'math_block'
            ? raw.replace(/^\$\$\s*|\s*\$\$$/g, '').trim() || raw
            : raw;

        dom.appendChild(badge);
        dom.appendChild(code);
      };

      renderBlock(
        String(node.attrs.rawBase64 ?? ''),
        String(node.attrs.rawKind ?? 'html_block') as RawPassthroughKind
      );

      return {
        dom,
        update: (updated) => {
          if (updated.type !== node.type) return false;
          renderBlock(
            String(updated.attrs.rawBase64 ?? ''),
            String(updated.attrs.rawKind ?? 'html_block') as RawPassthroughKind
          );
          return true;
        },
        destroy: () => {
          cleanupImg?.();
          cleanupImg = null;
        },
      };
    };
  },
});

export const RawMarkdownInline = Node.create<PassthroughExtensionOptions>({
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

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span');
      dom.contentEditable = 'false';
      let cleanupImg: (() => void) | null = null;

      const renderInline = (b64: string, kind: RawPassthroughKind) => {
        cleanupImg?.();
        cleanupImg = null;
        dom.innerHTML = '';
        const raw = decodeUtf8Base64(b64);
        dom.className = `vmark-raw-inline is-${kind}`;
        dom.title = raw;

        if (kind === 'obsidian_embed') {
          const parsed = parseObsidianEmbed(raw);
          if (parsed.isImage && parsed.target) {
            const img = document.createElement('img');
            img.className = 'vmark-inline-img';
            img.loading = 'lazy';
            img.decoding = 'async';
            img.alt = parsed.target;
            if (parsed.widthPx) {
              img.style.maxWidth = `${parsed.widthPx}px`;
            }
            dom.appendChild(img);
            cleanupImg = attachMediaImageElement(
              img,
              parsed.target,
              this.options.getMediaContext
            );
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

      renderInline(
        String(node.attrs.rawBase64 ?? ''),
        String(node.attrs.rawKind ?? 'html_inline') as RawPassthroughKind
      );

      return {
        dom,
        update: (updated) => {
          if (updated.type !== node.type) return false;
          renderInline(
            String(updated.attrs.rawBase64 ?? ''),
            String(updated.attrs.rawKind ?? 'html_inline') as RawPassthroughKind
          );
          return true;
        },
        destroy: () => {
          cleanupImg?.();
          cleanupImg = null;
        },
      };
    };
  },
});
