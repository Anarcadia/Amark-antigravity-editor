import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { CJKLetterSpacing } from '../extensions/cjkLetterSpacing/plugin.js';
import { MarkdownImage, type MediaPreviewRuntimeContext } from '../extensions/markdownImage.js';
import { RawMarkdownBlock, RawMarkdownInline } from '../extensions/markdownPassthrough.js';
import { JapaneseRuby } from '../extensions/japaneseRuby.js';
import { ObsidianCalloutBlockquote } from '../extensions/obsidianCallout.js';
import {
  MarkdownCodeBlock,
  type MarkdownCodeBlockRuntimeContext,
} from '../extensions/markdownCodeBlock.js';
import type { MermaidVendorContext } from '../utils/mermaidRuntime.js';
import { extractVisualDomSelection } from '../utils/diagramSelectionAndSvg.js';
import { useI18n } from '../i18n.js';
import {
  DiagramLightboxModal,
  type DiagramLightboxPayload,
} from './DiagramLightboxModal.js';
import {
  computeMarkdownSelectionLines,
  htmlToMarkdownBody,
  markdownBodyToHtml,
} from '../../shared/markdownCodec.js';
import type {
  QuickAiActionKind,
  RefinedStyleId,
  SelectionInfo,
  TranslateTargetLang,
} from '../../shared/protocol.js';
import type { TocHeadingItem } from '../../shared/documentStatsAndToc.js';
import { SelectionBubbleBar, type SelectionBubblePosition } from './SelectionBubbleBar.js';

function extractCleanHeadingDomText(el: HTMLElement): string {
  if (!el.querySelector('rt, rp')) {
    return (el.textContent || '').replace(/\s+/g, ' ').trim();
  }
  const clone = el.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('rt, rp').forEach((n) => n.remove());
  return (clone.textContent || '').replace(/\s+/g, ' ').trim();
}

function getTopLevelHeadingNodes(pmRoot: HTMLElement): HTMLElement[] {
  return Array.from(
    pmRoot.querySelectorAll<HTMLElement>(
      ':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6'
    )
  ).filter((el) => extractCleanHeadingDomText(el).length > 0);
}

export function computeMappedCharOffset(
  oldText: string,
  newText: string,
  oldOffset: number
): number {
  const clampedOld = Math.max(0, Math.min(oldOffset, oldText.length));
  let prefixLen = 0;
  const maxPrefix = Math.min(oldText.length, newText.length);
  while (prefixLen < maxPrefix && oldText.charCodeAt(prefixLen) === newText.charCodeAt(prefixLen)) {
    prefixLen += 1;
  }
  if (clampedOld <= prefixLen) {
    return clampedOld;
  }

  let suffixLen = 0;
  const maxSuffix = Math.min(oldText.length - prefixLen, newText.length - prefixLen);
  while (
    suffixLen < maxSuffix &&
    oldText.charCodeAt(oldText.length - 1 - suffixLen) ===
      newText.charCodeAt(newText.length - 1 - suffixLen)
  ) {
    suffixLen += 1;
  }
  const distFromOldEnd = oldText.length - clampedOld;
  if (distFromOldEnd <= suffixLen) {
    return Math.max(prefixLen, newText.length - distFromOldEnd);
  }

  return Math.max(0, Math.min(clampedOld, newText.length));
}

function resolvePmPosForCharOffset(doc: ProseMirrorNode, targetCharOffset: number): number {
  const docSize = doc.content.size;
  if (docSize <= 0 || targetCharOffset <= 0) {
    return 0;
  }
  let lo = 0;
  let hi = docSize;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const len = doc.textBetween(0, mid, '\n', '\uFFFC').length;
    if (len < targetCharOffset) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return Math.max(0, Math.min(lo, docSize));
}

export interface TocJumpRequest {
  seq: number;
  docId: string;
  item?: TocHeadingItem;
  lineNumber?: number;
  lineSnippet?: string;
  totalLines?: number;
}

interface WysiwygCanvasProps {
  docId: string;
  filePath?: string | null;
  sessionId?: string;
  wsPort?: number;
  mediaToken?: string;
  wsToken?: string;
  fullMarkdown: string;
  bodyMarkdown: string;
  cjkVisualSpacing: boolean;
  tocItems?: ReadonlyArray<TocHeadingItem>;
  jumpRequest?: TocJumpRequest | null;
  onJumpHandled?: () => void;
  onActiveHeadingIndexChange?: (headingIndex: number) => void;
  onReadMediaFallback?: MediaPreviewRuntimeContext['fetchViaRpc'];
  onReadCanvasFallback?: MediaPreviewRuntimeContext['fetchCanvasViaRpc'];
  onReadVendorChunkFallback?: MermaidVendorContext['fetchVendorChunk'];
  onBodyChange: (nextBodyMarkdown: string) => void;
  onSelectionChange: (selection: SelectionInfo) => void;
  canPinSelection?: boolean;
  onPinSelection: (selection: SelectionInfo) => void;
  onQuickAiAction: (
    actionKind: QuickAiActionKind,
    promptPrefix: string,
    selection: SelectionInfo,
    forceNewConversation?: boolean
  ) => void;
  onRequestRefinedSelection: (
    targetLang: TranslateTargetLang,
    styleId: RefinedStyleId,
    selection: SelectionInfo,
    forceNewConversation?: boolean
  ) => void;
  onRequestNewChatAsk?: (selection: SelectionInfo) => void;
}

export const WysiwygCanvas: React.FC<WysiwygCanvasProps> = ({
  docId,
  filePath = null,
  sessionId,
  wsPort,
  mediaToken,
  wsToken,
  fullMarkdown,
  bodyMarkdown,
  cjkVisualSpacing,
  tocItems = [],
  jumpRequest = null,
  onJumpHandled,
  onActiveHeadingIndexChange,
  onReadMediaFallback,
  onReadCanvasFallback,
  onReadVendorChunkFallback,
  onBodyChange,
  onSelectionChange,
  canPinSelection = true,
  onPinSelection,
  onQuickAiAction,
  onRequestRefinedSelection,
  onRequestNewChatAsk,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const lastJumpSeqRef = useRef<number>(jumpRequest?.seq ?? 0);
  const flashTimerRef = useRef<number | null>(null);
  const lastActiveHeadingIdxRef = useRef<number>(-999);
  const tocItemsRef = useRef<ReadonlyArray<TocHeadingItem>>(tocItems);
  tocItemsRef.current = tocItems;
  const onJumpHandledRef = useRef(onJumpHandled);
  onJumpHandledRef.current = onJumpHandled;
  const onActiveHeadingRef = useRef(onActiveHeadingIndexChange);
  onActiveHeadingRef.current = onActiveHeadingIndexChange;
  const isApplyingExternal = useRef(false);
  const isComposingRef = useRef(false);
  const hasPendingCompositionEditRef = useRef(false);
  const compositionEndTimerRef = useRef<number | null>(null);
  const hasDeferredExternalRef = useRef(false);
  const latestBodyPropsRef = useRef({ docId, bodyMarkdown });
  latestBodyPropsRef.current = { docId, bodyMarkdown };
  const lastEmittedBody = useRef(bodyMarkdown);
  const lastDocId = useRef(docId);
  const lastExternalPmDocRef = useRef<ProseMirrorNode | null>(null);
  const externalBaselineBodyRef = useRef<string | null>(bodyMarkdown);
  const externalBaselineCanonicalRef = useRef<string | null>(null);
  const fullMarkdownRef = useRef(fullMarkdown);
  fullMarkdownRef.current = fullMarkdown;
  const cjkSpacingRef = useRef(cjkVisualSpacing);
  cjkSpacingRef.current = cjkVisualSpacing;
  const { locale } = useI18n();
  const [lightboxPayload, setLightboxPayload] = useState<DiagramLightboxPayload | null>(null);
  const mediaContextRef = useRef<MediaPreviewRuntimeContext>({
    wsPort,
    mediaToken,
    wsToken,
    sessionId,
    docId,
    filePath,
    locale,
    fetchViaRpc: onReadMediaFallback,
    fetchCanvasViaRpc: onReadCanvasFallback,
    onOpenDiagramLightbox: (payload) => setLightboxPayload(payload),
  });
  mediaContextRef.current = {
    wsPort,
    mediaToken,
    wsToken,
    sessionId,
    docId,
    filePath,
    locale,
    fetchViaRpc: onReadMediaFallback,
    fetchCanvasViaRpc: onReadCanvasFallback,
    onOpenDiagramLightbox: (payload) => setLightboxPayload(payload),
  };

  const codeBlockContextRef = useRef<MarkdownCodeBlockRuntimeContext>({
    wsPort,
    mediaToken,
    wsToken,
    locale,
    fetchVendorChunk: onReadVendorChunkFallback,
    onOpenDiagramLightbox: (payload) => setLightboxPayload(payload),
  });
  codeBlockContextRef.current = {
    wsPort,
    mediaToken,
    wsToken,
    locale,
    fetchVendorChunk: onReadVendorChunkFallback,
    onOpenDiagramLightbox: (payload) => setLightboxPayload(payload),
  };

  const [bubblePos, setBubblePos] = useState<SelectionBubblePosition | null>(null);
  const [justPinned, setJustPinned] = useState(false);

  const isPointerSelectingRef = useRef(false);
  const lastEmittedEmptyRef = useRef(true);
  const pendingSelRef = useRef<{ from: number; sel: SelectionInfo } | null>(null);
  const keyboardBubbleTimerRef = useRef<number | null>(null);
  const pointerCommitRafRef = useRef<number | null>(null);
  const selKeySeqRef = useRef(0);

  const clearKeyboardBubbleTimer = () => {
    if (keyboardBubbleTimerRef.current !== null) {
      window.clearTimeout(keyboardBubbleTimerRef.current);
      keyboardBubbleTimerRef.current = null;
    }
  };

  const clearCompositionEndTimer = () => {
    if (compositionEndTimerRef.current !== null) {
      window.clearTimeout(compositionEndTimerRef.current);
      compositionEndTimerRef.current = null;
    }
  };

  const getStageRect = () => {
    const stageEl = wrapRef.current?.closest('.vmark-editor-stage') as HTMLElement | null;
    return stageEl?.getBoundingClientRect();
  };

  const commitBubblePosition = (
    edView: { coordsAtPos: (pos: number) => { top: number; bottom: number; left: number } },
    from: number,
    sel: SelectionInfo
  ) => {
    try {
      const coords = edView.coordsAtPos(from);
      const stageRect = getStageRect();
      const outOfView = stageRect
        ? coords.bottom < stageRect.top + 8 || coords.top > stageRect.bottom - 8
        : coords.bottom < 0 || coords.top > window.innerHeight;
      selKeySeqRef.current += 1;
      setBubblePos({
        anchorTop: coords.top,
        anchorBottom: coords.bottom,
        anchorLeft: coords.left,
        selKey: selKeySeqRef.current,
        preferCollapsed: false,
        outOfView,
        sel,
      });
    } catch {
      setBubblePos(null);
    }
  };

  const buildWysiwygSelectionInfo = (edState: {
    selection: { from: number; to: number; empty: boolean };
    doc: {
      textBetween: (f: number, t: number, sep: string) => string;
      content: { size: number };
    };
  }): { from: number; selInfo: SelectionInfo } | null => {
    const { from, to, empty } = edState.selection;
    if (empty || from === to) return null;
    const sliceText = edState.doc.textBetween(from, to, '\n').trim();
    if (!sliceText) return null;
    const docSize = Math.max(1, edState.doc.content.size);
    const approxRatio = from / docSize;
    const { fromLine, toLine } = computeMarkdownSelectionLines(
      fullMarkdownRef.current,
      sliceText,
      approxRatio
    );
    return {
      from,
      selInfo: {
        text: sliceText,
        isEmpty: false,
        fromLine,
        toLine,
        mode: 'wysiwyg',
      },
    };
  };

  const clearScopedDomSelection = () => {
    if (typeof window === 'undefined' || !wrapRef.current) return;
    const domSel = window.getSelection?.();
    if (
      domSel &&
      !domSel.isCollapsed &&
      domSel.anchorNode &&
      wrapRef.current.contains(domSel.anchorNode)
    ) {
      try {
        domSel.removeAllRanges();
      } catch {
        // ignore DOM range errors in synthetic environments
      }
    }
  };

  const emitEmptyWysiwygSelectionIfNeeded = () => {
    if (!lastEmittedEmptyRef.current) {
      lastEmittedEmptyRef.current = true;
      onSelectionChangeRef.current({
        text: '',
        isEmpty: true,
        fromLine: 1,
        toLine: 1,
        mode: 'wysiwyg',
      });
    }
  };

  const onBodyChangeRef = useRef(onBodyChange);
  onBodyChangeRef.current = onBodyChange;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;

  const emitLocalBodyIfChanged = (ed: Editor) => {
    if (isApplyingExternal.current || ed.isDestroyed) return;
    if (lastExternalPmDocRef.current && ed.state.doc.eq(lastExternalPmDocRef.current)) {
      return;
    }
    const md = htmlToMarkdownBody(ed.getHTML());
    if (externalBaselineBodyRef.current !== null) {
      if (externalBaselineCanonicalRef.current === null) {
        externalBaselineCanonicalRef.current = htmlToMarkdownBody(
          markdownBodyToHtml(externalBaselineBodyRef.current)
        );
      }
      if (md === externalBaselineCanonicalRef.current) {
        lastExternalPmDocRef.current = ed.state.doc;
        return;
      }
    }
    lastExternalPmDocRef.current = null;
    externalBaselineBodyRef.current = null;
    externalBaselineCanonicalRef.current = null;
    if (md === lastEmittedBody.current) {
      return;
    }
    lastEmittedBody.current = md;
    onBodyChangeRef.current(md);
  };

  const applyExternalMarkdownToEditor = (
    ed: Editor,
    nextDocId: string,
    nextBodyMarkdown: string,
    docSwitched: boolean
  ) => {
    const stageEl = wrapRef.current?.closest('.vmark-editor-stage') as HTMLElement | null;
    const prevScrollTop = !docSwitched && stageEl ? stageEl.scrollTop : null;
    let prevFullText = '';
    let prevCaretOffset = 0;
    if (!docSwitched) {
      const oldDoc = ed.state.doc;
      const oldHead = Math.max(0, Math.min(ed.state.selection.head, oldDoc.content.size));
      prevFullText = oldDoc.textBetween(0, oldDoc.content.size, '\n', '\uFFFC');
      prevCaretOffset = oldDoc.textBetween(0, oldHead, '\n', '\uFFFC').length;
    }

    hasDeferredExternalRef.current = false;
    hasPendingCompositionEditRef.current = false;
    lastDocId.current = nextDocId;
    lastEmittedBody.current = nextBodyMarkdown;
    isApplyingExternal.current = true;
    try {
      const html = markdownBodyToHtml(nextBodyMarkdown);
      ed.commands.setContent(html, { emitUpdate: false });
      if (!docSwitched && ed.state.doc.content.size > 0) {
        const newDoc = ed.state.doc;
        const newFullText = newDoc.textBetween(0, newDoc.content.size, '\n', '\uFFFC');
        const targetCharOffset = computeMappedCharOffset(
          prevFullText,
          newFullText,
          prevCaretOffset
        );
        const mappedPos = resolvePmPosForCharOffset(newDoc, targetCharOffset);
        const bias = targetCharOffset > 0 ? -1 : 1;
        const nextSel = TextSelection.near(newDoc.resolve(mappedPos), bias);
        ed.view.dispatch(
          ed.state.tr
            .setSelection(nextSel)
            .setMeta('addToHistory', false)
            .setMeta('preventUpdate', true)
        );
      }
      lastExternalPmDocRef.current = ed.state.doc;
      externalBaselineBodyRef.current = nextBodyMarkdown;
      externalBaselineCanonicalRef.current = null;
    } finally {
      isApplyingExternal.current = false;
    }

    if (stageEl && prevScrollTop !== null) {
      stageEl.scrollTop = prevScrollTop;
    }
    clearKeyboardBubbleTimer();
    pendingSelRef.current = null;
    setBubblePos(null);
    clearScopedDomSelection();
    emitEmptyWysiwygSelectionIfNeeded();
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        blockquote: false,
        codeBlock: false,
      }),
      ObsidianCalloutBlockquote,
      MarkdownCodeBlock.configure({
        getRuntimeContext: () => codeBlockContextRef.current,
      }),
      MarkdownImage.configure({
        getMediaContext: () => mediaContextRef.current,
      }),
      RawMarkdownBlock.configure({
        getMediaContext: () => mediaContextRef.current,
      }),
      RawMarkdownInline.configure({
        getMediaContext: () => mediaContextRef.current,
      }),
      JapaneseRuby,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      CJKLetterSpacing.configure({ isEnabled: () => cjkSpacingRef.current }),
    ],
    content: markdownBodyToHtml(bodyMarkdown),
    shouldRerenderOnTransaction: false,
    editorProps: {
      handleDOMEvents: {
        compositionstart: () => {
          isComposingRef.current = true;
          clearCompositionEndTimer();
          return false;
        },
        compositionend: (view) => {
          isComposingRef.current = false;
          clearCompositionEndTimer();
          // Wait 28ms so ProseMirror's own `scheduleComposeEnd(view, 20)` finishes flushing DOM mutations first!
          compositionEndTimerRef.current = window.setTimeout(() => {
            compositionEndTimerRef.current = null;
            if (view.isDestroyed || isComposingRef.current || view.composing || !editor) {
              return;
            }
            if (hasDeferredExternalRef.current) {
              hasDeferredExternalRef.current = false;
              const latest = latestBodyPropsRef.current;
              const docSwitched = lastDocId.current !== latest.docId;
              const normLatest = latest.bodyMarkdown.replace(/\r\n/g, '\n');
              const normEmitted = lastEmittedBody.current.replace(/\r\n/g, '\n');
              if (docSwitched || normLatest !== normEmitted) {
                applyExternalMarkdownToEditor(
                  editor,
                  latest.docId,
                  latest.bodyMarkdown,
                  docSwitched
                );
                return;
              }
            }
            if (hasPendingCompositionEditRef.current) {
              hasPendingCompositionEditRef.current = false;
              emitLocalBodyIfChanged(editor);
            }
          }, 28);
          return false;
        },
        blur: (view) => {
          if (isComposingRef.current) {
            isComposingRef.current = false;
            clearCompositionEndTimer();
            compositionEndTimerRef.current = window.setTimeout(() => {
              compositionEndTimerRef.current = null;
              if (view.isDestroyed || isComposingRef.current || view.composing || !editor) {
                return;
              }
              if (hasPendingCompositionEditRef.current && !hasDeferredExternalRef.current) {
                hasPendingCompositionEditRef.current = false;
                emitLocalBodyIfChanged(editor);
              }
            }, 28);
          }
          return false;
        },
      },
    },
    onCreate: ({ editor: ed }) => {
      lastExternalPmDocRef.current = ed.state.doc;
      externalBaselineBodyRef.current = latestBodyPropsRef.current.bodyMarkdown;
      externalBaselineCanonicalRef.current = null;
    },
    onUpdate: ({ editor: ed }) => {
      if (isApplyingExternal.current) return;
      // Do not serialize full-document HTML -> Turndown or emit WS syncs mid-IME composition
      // (prevents per-letter pinyin preedit disk writes & self-echo race conditions).
      if (isComposingRef.current || ed.view.composing) {
        hasPendingCompositionEditRef.current = true;
        return;
      }
      hasPendingCompositionEditRef.current = false;
      emitLocalBodyIfChanged(ed);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      if (isApplyingExternal.current) {
        return;
      }
      // While pointer button is held down, stay 100% silent (zero string slicing, zero line-number
      // lookup, zero React state updates); commit once cleanly on `pointerup`.
      if (isPointerSelectingRef.current) {
        clearKeyboardBubbleTimer();
        return;
      }

      const { from, to, empty } = ed.state.selection;
      if (empty || from === to) {
        const activeVisual = extractVisualDomSelection({
          scopeEl: wrapRef.current,
          fullMarkdown: fullMarkdownRef.current,
        });
        if (activeVisual) {
          return;
        }
        clearKeyboardBubbleTimer();
        pendingSelRef.current = null;
        setBubblePos(null);
        emitEmptyWysiwygSelectionIfNeeded();
        return;
      }

      // Keyboard selection (Shift+Arrow / Cmd+A): settle before computing lines & popping bubble.
      clearKeyboardBubbleTimer();
      keyboardBubbleTimerRef.current = window.setTimeout(() => {
        keyboardBubbleTimerRef.current = null;
        if (ed.isDestroyed || isPointerSelectingRef.current) return;
        const built = buildWysiwygSelectionInfo(ed.state);
        if (!built) {
          pendingSelRef.current = null;
          setBubblePos(null);
          emitEmptyWysiwygSelectionIfNeeded();
          return;
        }
        pendingSelRef.current = { from: built.from, sel: built.selInfo };
        lastEmittedEmptyRef.current = false;
        onSelectionChangeRef.current(built.selInfo);
        setJustPinned(false);
        commitBubblePosition(ed.view, built.from, built.selInfo);
      }, 140);
    },
  });

  useEffect(() => {
    if (!editor) return;
    const docChanged = lastDocId.current !== docId;
    const normalizedIncoming = bodyMarkdown.replace(/\r\n/g, '\n');
    const normalizedLast = lastEmittedBody.current.replace(/\r\n/g, '\n');
    if (!docChanged && normalizedIncoming === normalizedLast) {
      hasDeferredExternalRef.current = false;
      return;
    }

    // Never clobber an active CJK IME composition mid-syllable!
    if (!docChanged && (isComposingRef.current || editor.view.composing)) {
      hasDeferredExternalRef.current = true;
      return;
    }

    applyExternalMarkdownToEditor(editor, docId, bodyMarkdown, docChanged);
  }, [editor, docId, bodyMarkdown]);

  // Pointer drag lifecycle: record zero selection state while dragging, commit once on pointerup
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const pmDom = editor.view.dom as HTMLElement;

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement | null)?.closest('.vmark-floating-drawer-anchor')) {
        return;
      }
      isPointerSelectingRef.current = true;
      clearKeyboardBubbleTimer();
      setBubblePos(null);
    };

    const handlePointerUp = () => {
      if (!isPointerSelectingRef.current) return;
      isPointerSelectingRef.current = false;
      if (pointerCommitRafRef.current !== null) {
        window.cancelAnimationFrame(pointerCommitRafRef.current);
      }
      pointerCommitRafRef.current = window.requestAnimationFrame(() => {
        pointerCommitRafRef.current = null;
        if (editor.isDestroyed) return;
        const built = buildWysiwygSelectionInfo(editor.state);
        if (!built) {
          const visual = extractVisualDomSelection({
            scopeEl: wrapRef.current,
            fullMarkdown: fullMarkdownRef.current,
          });
          if (visual) {
            const stageRect = getStageRect();
            const outOfView = stageRect
              ? visual.anchorBottom < stageRect.top + 8 || visual.anchorTop > stageRect.bottom - 8
              : visual.anchorBottom < 0 || visual.anchorTop > window.innerHeight;
            pendingSelRef.current = { from: -1, sel: visual.selInfo };
            lastEmittedEmptyRef.current = false;
            onSelectionChangeRef.current(visual.selInfo);
            setJustPinned(false);
            selKeySeqRef.current += 1;
            setBubblePos({
              anchorTop: visual.anchorTop,
              anchorBottom: visual.anchorBottom,
              anchorLeft: visual.anchorLeft,
              selKey: selKeySeqRef.current,
              preferCollapsed: false,
              outOfView,
              sel: visual.selInfo,
            });
            return;
          }
          pendingSelRef.current = null;
          setBubblePos(null);
          emitEmptyWysiwygSelectionIfNeeded();
          return;
        }
        pendingSelRef.current = { from: built.from, sel: built.selInfo };
        lastEmittedEmptyRef.current = false;
        onSelectionChangeRef.current(built.selInfo);
        setJustPinned(false);
        commitBubblePosition(editor.view, built.from, built.selInfo);
      });
    };

    pmDom.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      pmDom.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      clearKeyboardBubbleTimer();
      clearCompositionEndTimer();
      if (pointerCommitRafRef.current !== null) {
        window.cancelAnimationFrame(pointerCommitRafRef.current);
        pointerCommitRafRef.current = null;
      }
    };
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    editor.view.dispatch(editor.state.tr.setMeta('cjkSpacingToggle', cjkVisualSpacing));
  }, [editor, cjkVisualSpacing]);

  useEffect(() => {
    if (!editor) return;
    const allStorage = editor.storage as unknown as Record<
      string,
      { refreshListeners?: Set<() => void> } | undefined
    >;
    for (const key of ['image', 'amarkRawBlock', 'amarkRawInline', 'codeBlock']) {
      const listeners = allStorage[key]?.refreshListeners;
      if (listeners) {
        for (const fn of listeners) {
          fn();
        }
      }
    }
  }, [editor, docId, filePath, sessionId, wsPort, mediaToken, wsToken, locale]);

  // Zero-keystroke-cost viewport active heading tracker (rAF-throttled passive scroll)
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const wrapEl = wrapRef.current;
    const stageEl = wrapEl?.closest('.vmark-editor-stage') as HTMLElement | null;
    if (!stageEl) return;

    let rafId: number | null = null;
    const evaluateActiveHeading = () => {
      rafId = null;
      if (editor.isDestroyed) return;
      const pmDom = editor.view.dom as HTMLElement;
      const headings = getTopLevelHeadingNodes(pmDom);
      if (headings.length === 0) {
        if (lastActiveHeadingIdxRef.current !== -1) {
          lastActiveHeadingIdxRef.current = -1;
          onActiveHeadingRef.current?.(-1);
        }
        return;
      }
      const threshold = stageEl.getBoundingClientRect().top + 76;
      let domActiveIdx = -1;
      for (let i = 0; i < headings.length; i++) {
        if (headings[i].getBoundingClientRect().top <= threshold) {
          domActiveIdx = i;
        } else {
          break;
        }
      }

      let activeIdx = domActiveIdx;
      const knownToc = tocItemsRef.current;
      if (domActiveIdx >= 0 && knownToc.length > 0) {
        const domEl = headings[domActiveIdx];
        const domText = extractCleanHeadingDomText(domEl);
        const domTag = domEl.tagName;
        if (
          knownToc[domActiveIdx] &&
          `H${knownToc[domActiveIdx].level}` === domTag &&
          knownToc[domActiveIdx].text === domText
        ) {
          activeIdx = domActiveIdx;
        } else {
          // Two-way occurrence-aware match when intermediate blocks shifted indices
          let sameCountUpToDom = 0;
          for (let j = 0; j <= domActiveIdx; j++) {
            if (headings[j].tagName === domTag && extractCleanHeadingDomText(headings[j]) === domText) {
              sameCountUpToDom += 1;
            }
          }
          let seenInToc = 0;
          let matchedTocIdx = -1;
          for (let t = 0; t < knownToc.length; t++) {
            if (`H${knownToc[t].level}` === domTag && knownToc[t].text === domText) {
              seenInToc += 1;
              matchedTocIdx = t;
              if (seenInToc === sameCountUpToDom) break;
            }
          }
          if (matchedTocIdx >= 0) {
            activeIdx = matchedTocIdx;
          }
        }
      }

      if (activeIdx !== lastActiveHeadingIdxRef.current) {
        lastActiveHeadingIdxRef.current = activeIdx;
        onActiveHeadingRef.current?.(activeIdx);
      }
    };

    const syncBubbleOnScroll = () => {
      if (editor.isDestroyed || isPointerSelectingRef.current) return;
      const latest = pendingSelRef.current;
      if (!latest || latest.sel.isEmpty) return;
      if (latest.sel.visualSource) {
        const visual = extractVisualDomSelection({
          scopeEl: wrapRef.current,
          fullMarkdown: fullMarkdownRef.current,
        });
        if (!visual) return;
        const stageRect = getStageRect();
        const outOfView = stageRect
          ? visual.anchorBottom < stageRect.top + 8 || visual.anchorTop > stageRect.bottom - 8
          : visual.anchorBottom < 0 || visual.anchorTop > window.innerHeight;
        setBubblePos((prev) =>
          prev
            ? {
                ...prev,
                anchorTop: visual.anchorTop,
                anchorBottom: visual.anchorBottom,
                anchorLeft: visual.anchorLeft,
                preferCollapsed: true,
                outOfView,
              }
            : null
        );
        return;
      }
      const { from, to, empty } = editor.state.selection;
      if (empty || from === to) return;
      try {
        const coords = editor.view.coordsAtPos(from);
        const stageRect = getStageRect();
        const outOfView = stageRect
          ? coords.bottom < stageRect.top + 8 || coords.top > stageRect.bottom - 8
          : coords.bottom < 0 || coords.top > window.innerHeight;
        setBubblePos((prev) =>
          prev
            ? {
                ...prev,
                anchorTop: coords.top,
                anchorBottom: coords.bottom,
                anchorLeft: coords.left,
                preferCollapsed: true,
                outOfView,
              }
            : null
        );
      } catch {
        // Ignore transient layout mismatches during rapid scroll
      }
    };

    const onScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          evaluateActiveHeading();
          syncBubbleOnScroll();
        });
      }
    };

    stageEl.addEventListener('scroll', onScroll, { passive: true });
    lastActiveHeadingIdxRef.current = -999;
    rafId = window.requestAnimationFrame(evaluateActiveHeading);

    return () => {
      stageEl.removeEventListener('scroll', onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [editor, docId]);

  // Imperative TOC heading jump with smooth scroll + temporary highlight flash
  useEffect(() => {
    if (!jumpRequest || jumpRequest.seq === lastJumpSeqRef.current) return;
    if (jumpRequest.docId !== docId) {
      lastJumpSeqRef.current = jumpRequest.seq;
      onJumpHandledRef.current?.();
      return;
    }
    if (!editor || editor.isDestroyed) return;
    lastJumpSeqRef.current = jumpRequest.seq;

    const pmDom = editor.view.dom as HTMLElement;
    let targetEl: HTMLElement | undefined;

    if (jumpRequest.item) {
      const topHeadings = getTopLevelHeadingNodes(pmDom);
      const wantedText = jumpRequest.item.text.replace(/\s+/g, ' ').trim();
      const wantedTag = `H${jumpRequest.item.level}`;

      targetEl = topHeadings[jumpRequest.item.headingIndex];
      if (
        !targetEl ||
        targetEl.tagName !== wantedTag ||
        (wantedText && extractCleanHeadingDomText(targetEl) !== wantedText)
      ) {
        const knownToc = tocItemsRef.current;
        let targetOccurrence = 1;
        if (knownToc.length > 0) {
          let count = 0;
          const limit = Math.min(jumpRequest.item.headingIndex, knownToc.length - 1);
          for (let k = 0; k <= limit; k++) {
            if (`H${knownToc[k].level}` === wantedTag && knownToc[k].text === wantedText) {
              count += 1;
            }
          }
          if (count > 0) targetOccurrence = count;
        }
        const matchingTop = topHeadings.filter(
          (el) => el.tagName === wantedTag && extractCleanHeadingDomText(el) === wantedText
        );
        const exactNth = matchingTop[Math.min(targetOccurrence - 1, Math.max(0, matchingTop.length - 1))];
        const anyHeading =
          exactNth ??
          Array.from(pmDom.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')).find(
            (el) => extractCleanHeadingDomText(el) === wantedText
          );
        targetEl = anyHeading ?? targetEl;
      }
    } else if (jumpRequest.lineNumber && jumpRequest.lineNumber > 0) {
      const cleanedSnippet = (jumpRequest.lineSnippet ?? '')
        .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+|>\s*)+/, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[`*_~]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      const blockCandidates = Array.from(
        pmDom.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6, p, li, pre, blockquote, tr')
      );
      const total = Math.max(1, jumpRequest.totalLines ?? 1);
      const expectedRatio = Math.min(1, Math.max(0, (jumpRequest.lineNumber - 1) / total));

      if (cleanedSnippet.length >= 2 && blockCandidates.length > 0) {
        const needle = cleanedSnippet.slice(0, 48);
        const matches = blockCandidates
          .map((el, idx) => ({
            el,
            ratio: blockCandidates.length > 1 ? idx / (blockCandidates.length - 1) : 0,
            text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
          }))
          .filter((m) => m.text.includes(needle));
        if (matches.length > 0) {
          matches.sort(
            (a, b) => Math.abs(a.ratio - expectedRatio) - Math.abs(b.ratio - expectedRatio)
          );
          targetEl = matches[0].el;
        }
      }

      if (!targetEl) {
        const topChildren = Array.from(pmDom.children) as HTMLElement[];
        if (topChildren.length > 0) {
          const approxIdx = Math.min(
            topChildren.length - 1,
            Math.max(0, Math.round(expectedRatio * (topChildren.length - 1)))
          );
          targetEl = topChildren[approxIdx];
        }
      }
    }

    onJumpHandledRef.current?.();
    if (!targetEl) return;

    const stageEl = targetEl.closest('.vmark-editor-stage') as HTMLElement | null;
    if (stageEl) {
      const stageRect = stageEl.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const nextTop = Math.max(0, stageEl.scrollTop + (targetRect.top - stageRect.top) - 18);
      stageEl.scrollTo({ top: nextTop, behavior: 'smooth' });
    } else {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    try {
      const pos = editor.view.posAtDOM(targetEl, 0);
      editor.chain().setTextSelection(pos).focus(undefined, { scrollIntoView: false }).run();
    } catch {
      editor.commands.focus(undefined, { scrollIntoView: false });
    }

    pmDom.querySelectorAll('.vmark-toc-flash').forEach((el) => el.classList.remove('vmark-toc-flash'));
    targetEl.classList.add('vmark-toc-flash');
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      targetEl?.classList.remove('vmark-toc-flash');
      flashTimerRef.current = null;
    }, 1100);

    if (jumpRequest.item) {
      lastActiveHeadingIdxRef.current = jumpRequest.item.headingIndex;
      onActiveHeadingRef.current?.(jumpRequest.item.headingIndex);
    }
  }, [editor, jumpRequest]);

  // Clear visual diagram selection immediately if user clicks outside `pmDom` (e.g. stage padding/toolbar)
  const hasActiveVisualSelection = Boolean(bubblePos?.sel.visualSource);
  useEffect(() => {
    if (!hasActiveVisualSelection || typeof document === 'undefined') return;
    const onDocSelectionChange = () => {
      if (isPointerSelectingRef.current || lightboxPayload) return;
      const domSel = window.getSelection?.();
      if (!domSel || domSel.isCollapsed || !domSel.toString().trim()) {
        pendingSelRef.current = null;
        setBubblePos(null);
        emitEmptyWysiwygSelectionIfNeeded();
      }
    };
    document.addEventListener('selectionchange', onDocSelectionChange);
    return () => document.removeEventListener('selectionchange', onDocSelectionChange);
  }, [hasActiveVisualSelection, Boolean(lightboxPayload)]);

  useEffect(() => {
    setLightboxPayload(null);
  }, [docId]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  return (
    <div ref={wrapRef} className="vmark-wysiwyg-wrap tiptap-editor">
      <EditorContent editor={editor} />
      {bubblePos && !lightboxPayload && (
        <SelectionBubbleBar
          position={bubblePos}
          justPinned={justPinned}
          canPin={canPinSelection}
          onPin={() => {
            onPinSelection(bubblePos.sel);
            setJustPinned(true);
          }}
          onAiAction={onQuickAiAction}
          onRequestRefinedSelection={onRequestRefinedSelection}
          onRequestNewChatAsk={onRequestNewChatAsk}
        />
      )}
      <DiagramLightboxModal
        payload={lightboxPayload}
        fullMarkdown={fullMarkdown}
        canPinSelection={canPinSelection}
        onSelectionChange={onSelectionChange}
        onPinSelection={onPinSelection}
        onRequestNewChatAsk={onRequestNewChatAsk}
        onClose={() => setLightboxPayload(null)}
      />
    </div>
  );
};
