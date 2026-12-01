import { Node, mergeAttributes } from '@tiptap/core';
import type { NormalizedJsonCanvas } from '../../shared/jsonCanvas.js';
import type { LocaleId } from '../../shared/protocol.js';
import type { DiagramLightboxPayload } from '../components/DiagramLightboxModal.js';

export interface MediaPreviewRuntimeContext {
  wsPort?: number;
  mediaToken?: string;
  wsToken?: string;
  sessionId?: string;
  docId?: string;
  filePath?: string | null;
  locale?: LocaleId;
  fetchViaRpc?: (params: {
    docId?: string;
    docPath?: string | null;
    src: string;
  }) => Promise<{ ok: boolean; mimeType?: string; base64?: string; error?: string }>;
  fetchCanvasViaRpc?: (params: {
    docId?: string;
    docPath?: string | null;
    src: string;
  }) => Promise<{
    ok: boolean;
    displayPath?: string;
    rawJson?: string;
    canvas?: NormalizedJsonCanvas;
    error?: string;
  }>;
  onOpenDiagramLightbox?: (payload: DiagramLightboxPayload) => void;
}

export interface MarkdownImageOptions {
  getMediaContext?: () => MediaPreviewRuntimeContext;
}

export interface MarkdownImageStorage {
  refreshListeners: Set<() => void>;
}

export function buildLoopbackMediaUrl(
  rawSrc: string,
  ctx: MediaPreviewRuntimeContext
): string | null {
  const trimmed = String(rawSrc || '').trim();
  if (!trimmed) return null;
  if (/^(?:data:|blob:)/i.test(trimmed)) return trimmed;
  const authTok = ctx.mediaToken || ctx.wsToken;
  if (!ctx.wsPort || !authTok) return null;

  const qs = new URLSearchParams();
  qs.set('token', authTok);
  if (ctx.sessionId) qs.set('sessionId', ctx.sessionId);
  if (ctx.docId) qs.set('docId', ctx.docId);
  if (ctx.filePath && !ctx.filePath.startsWith('antigravity-file://')) {
    qs.set('docPath', ctx.filePath);
  }
  qs.set('src', trimmed);
  return `http://127.0.0.1:${ctx.wsPort}/amark-media?${qs.toString()}`;
}

export function buildLoopbackCanvasUrl(
  rawSrc: string,
  ctx: MediaPreviewRuntimeContext,
  cacheBust?: number
): string | null {
  const trimmed = String(rawSrc || '').trim();
  if (!trimmed) return null;
  const authTok = ctx.mediaToken || ctx.wsToken;
  if (!ctx.wsPort || !authTok) return null;

  const qs = new URLSearchParams();
  qs.set('token', authTok);
  if (ctx.sessionId) qs.set('sessionId', ctx.sessionId);
  if (ctx.docId) qs.set('docId', ctx.docId);
  if (ctx.filePath && !ctx.filePath.startsWith('antigravity-file://')) {
    qs.set('docPath', ctx.filePath);
  }
  qs.set('src', trimmed);
  if (cacheBust) {
    qs.set('_cb', String(cacheBust));
  }
  return `http://127.0.0.1:${ctx.wsPort}/amark-canvas?${qs.toString()}`;
}

export function base64ToBlobUrl(base64: string, mimeType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType });
  return URL.createObjectURL(blob);
}

export function parseObsidianMarkdownAlt(rawAlt: string): {
  displayAlt: string;
  widthPx: number | null;
  heightPx: number | null;
} {
  const unescaped = rawAlt.replace(/\\\|/g, '|');
  const pipeSizeMatch = /^([\s\S]*?)\|\s*(\d{1,4})(?:x(\d{1,4}))?\s*$/.exec(unescaped);
  if (pipeSizeMatch) {
    const widthPx = Number(pipeSizeMatch[2]) || null;
    const heightPx = pipeSizeMatch[3] ? Number(pipeSizeMatch[3]) || null : null;
    if (widthPx) {
      return {
        displayAlt: pipeSizeMatch[1].trim(),
        widthPx,
        heightPx,
      };
    }
  }
  const dimOnlyMatch = /^\s*(\d{2,4})x(\d{2,4})\s*$/.exec(unescaped);
  if (dimOnlyMatch) {
    const widthPx = Number(dimOnlyMatch[1]) || null;
    const heightPx = Number(dimOnlyMatch[2]) || null;
    if (widthPx && heightPx) {
      return { displayAlt: '', widthPx, heightPx };
    }
  }
  return { displayAlt: rawAlt, widthPx: null, heightPx: null };
}

/**
 * Lossless inline Markdown Image node (`![alt](src "title")`) for TipTap WYSIWYG.
 */
export const MarkdownImage = Node.create<MarkdownImageOptions, MarkdownImageStorage>({
  name: 'image',
  inline: true,
  group: 'inline',
  draggable: true,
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
      src: {
        default: null,
        parseHTML: (element) =>
          element.getAttribute('data-amark-raw-src') ?? element.getAttribute('src'),
        renderHTML: (attributes) => {
          if (!attributes.src) return {};
          return { src: attributes.src };
        },
      },
      alt: {
        default: '',
      },
      title: {
        default: null,
      },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes({ class: 'vmark-inline-img' }, HTMLAttributes)];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('img');
      dom.className = 'vmark-inline-img';
      dom.loading = 'lazy';
      dom.decoding = 'async';

      let currentNode = node;
      let destroyed = false;
      let activeBlobUrl: string | null = null;
      let lastAppliedKey = '';
      let triedRpcForKey = '';

      const revokeBlob = () => {
        if (activeBlobUrl) {
          URL.revokeObjectURL(activeBlobUrl);
          activeBlobUrl = null;
        }
      };

      const tryRpcFallback = async (rawSrc: string, keyAtStart: string) => {
        const ctx = this.options.getMediaContext?.();
        if (!ctx?.fetchViaRpc || destroyed) {
          dom.classList.add('is-broken');
          return;
        }
        try {
          const res = await ctx.fetchViaRpc({
            docId: ctx.docId,
            docPath: ctx.filePath,
            src: rawSrc,
          });
          if (destroyed || lastAppliedKey !== keyAtStart) return;

          if (res.ok && res.base64 && res.mimeType) {
            revokeBlob();
            activeBlobUrl = base64ToBlobUrl(res.base64, res.mimeType);
            dom.classList.remove('is-broken');
            delete dom.dataset.mediaError;
            dom.src = activeBlobUrl;
          } else {
            dom.classList.add('is-broken');
            const reason = res.error || 'Image unavailable';
            dom.dataset.mediaError = reason;
            if (!currentNode.attrs.title) {
              dom.title = `${rawSrc} (${reason})`;
            }
          }
        } catch (err) {
          if (!destroyed && lastAppliedKey === keyAtStart) {
            dom.classList.add('is-broken');
            dom.dataset.mediaError = err instanceof Error ? err.message : String(err);
          }
        }
      };

      const syncVisualAttributes = () => {
        if (destroyed) return;
        const rawSrc = String(currentNode.attrs.src ?? '').trim();
        const alt = String(currentNode.attrs.alt ?? '');
        const title = currentNode.attrs.title ? String(currentNode.attrs.title) : '';
        const parsedAlt = parseObsidianMarkdownAlt(alt);

        dom.alt = parsedAlt.displayAlt;
        if (parsedAlt.widthPx) {
          dom.style.maxWidth = `${parsedAlt.widthPx}px`;
          if (parsedAlt.heightPx) {
            dom.style.width = `${parsedAlt.widthPx}px`;
            dom.style.height = `${parsedAlt.heightPx}px`;
            dom.style.objectFit = 'contain';
          } else {
            dom.style.width = '';
            dom.style.height = '';
            dom.style.objectFit = '';
          }
        } else {
          dom.style.maxWidth = '';
          dom.style.width = '';
          dom.style.height = '';
          dom.style.objectFit = '';
        }
        if (title) {
          dom.title = title;
        } else if (!dom.classList.contains('is-broken')) {
          dom.removeAttribute('title');
        }
        dom.dataset.markdownSrc = rawSrc;

        if (!rawSrc) {
          dom.classList.add('is-broken');
          return;
        }

        const ctx = this.options.getMediaContext?.() ?? {};
        const tok = ctx.mediaToken || ctx.wsToken || '';
        const key = `${rawSrc}|${ctx.wsPort ?? 0}|${tok.slice(0, 8)}|${ctx.sessionId ?? ''}|${
          ctx.docId ?? ''
        }|${ctx.filePath ?? ''}`;
        if (key === lastAppliedKey) return;
        lastAppliedKey = key;
        triedRpcForKey = '';
        dom.classList.remove('is-broken');
        delete dom.dataset.mediaError;

        if (/^(?:data:|blob:)/i.test(rawSrc)) {
          revokeBlob();
          dom.src = rawSrc;
          return;
        }

        const loopbackUrl = buildLoopbackMediaUrl(rawSrc, ctx);
        if (loopbackUrl) {
          revokeBlob();
          dom.src = loopbackUrl;
        } else {
          triedRpcForKey = key;
          void tryRpcFallback(rawSrc, key);
        }
      };

      dom.addEventListener('error', () => {
        if (destroyed) return;
        const rawSrc = String(currentNode.attrs.src ?? '').trim();
        if (!rawSrc || /^(?:data:|blob:)/i.test(rawSrc)) {
          dom.classList.add('is-broken');
          return;
        }
        // For remote `https://` URLs that already failed over loopback HTTP, avoid waiting a second 12s timeout via RPC
        if (/^https?:\/\//i.test(rawSrc) && Boolean(this.options.getMediaContext?.()?.wsPort)) {
          dom.classList.add('is-broken');
          return;
        }
        if (triedRpcForKey !== lastAppliedKey) {
          triedRpcForKey = lastAppliedKey;
          void tryRpcFallback(rawSrc, lastAppliedKey);
        } else {
          dom.classList.add('is-broken');
        }
      });

      dom.addEventListener('load', () => {
        if (!destroyed) {
          dom.classList.remove('is-broken');
          delete dom.dataset.mediaError;
        }
      });

      syncVisualAttributes();
      this.storage.refreshListeners.add(syncVisualAttributes);

      return {
        dom,
        update: (updatedNode) => {
          if (updatedNode.type !== currentNode.type) return false;
          currentNode = updatedNode;
          syncVisualAttributes();
          return true;
        },
        destroy: () => {
          destroyed = true;
          this.storage.refreshListeners.delete(syncVisualAttributes);
          revokeBlob();
        },
      };
    };
  },
});
