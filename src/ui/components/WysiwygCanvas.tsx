import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { CJKLetterSpacing } from '../extensions/cjkLetterSpacing/plugin.js';
import { MarkdownImage, type MediaPreviewRuntimeContext } from '../extensions/markdownImage.js';
import { RawMarkdownBlock, RawMarkdownInline } from '../extensions/markdownPassthrough.js';
import { JapaneseRuby } from '../extensions/japaneseRuby.js';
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
import { SelectionBubbleBar } from './SelectionBubbleBar.js';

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

export interface TocJumpRequest {
  seq: number;
  docId: string;
  item: TocHeadingItem;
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
  onBodyChange: (nextBodyMarkdown: string) => void;
  onSelectionChange: (selection: SelectionInfo) => void;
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
  onBodyChange,
  onSelectionChange,
  onPinSelection,
  onQuickAiAction,
  onRequestRefinedSelection,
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
  const hasDeferredExternalRef = useRef(false);
  const latestBodyPropsRef = useRef({ docId, bodyMarkdown });
  latestBodyPropsRef.current = { docId, bodyMarkdown };
  const lastEmittedBody = useRef(bodyMarkdown);
  const lastDocId = useRef(docId);
  const fullMarkdownRef = useRef(fullMarkdown);
  fullMarkdownRef.current = fullMarkdown;
  const cjkSpacingRef = useRef(cjkVisualSpacing);
  cjkSpacingRef.current = cjkVisualSpacing;
  const mediaContextRef = useRef<MediaPreviewRuntimeContext>({
    wsPort,
    mediaToken,
    wsToken,
    sessionId,
    docId,
    filePath,
    fetchViaRpc: onReadMediaFallback,
  });
  mediaContextRef.current = {
    wsPort,
    mediaToken,
    wsToken,
    sessionId,
    docId,
    filePath,
    fetchViaRpc: onReadMediaFallback,
  };

  const [bubblePos, setBubblePos] = useState<{
    top: number;
    left: number;
    sel: SelectionInfo;
  } | null>(null);
  const [justPinned, setJustPinned] = useState(false);

  const onBodyChangeRef = useRef(onBodyChange);
  onBodyChangeRef.current = onBodyChange;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;

  const editor = useEditor({
    extensions: [
      StarterKit,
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
          return false;
        },
        compositionend: (view) => {
          isComposingRef.current = false;
          if (hasDeferredExternalRef.current) {
            hasDeferredExternalRef.current = false;
            setTimeout(() => {
              const latest = latestBodyPropsRef.current;
              const normLatest = latest.bodyMarkdown.replace(/\r\n/g, '\n');
              const normEmitted = lastEmittedBody.current.replace(/\r\n/g, '\n');
              if (
                !view.isDestroyed &&
                !isComposingRef.current &&
                editor &&
                (lastDocId.current !== latest.docId || normLatest !== normEmitted)
              ) {
                lastDocId.current = latest.docId;
                lastEmittedBody.current = latest.bodyMarkdown;
                isApplyingExternal.current = true;
                try {
                  editor.commands.setContent(markdownBodyToHtml(latest.bodyMarkdown), {
                    emitUpdate: false,
                  });
                } finally {
                  isApplyingExternal.current = false;
                }
              }
            }, 0);
          }
          return false;
        },
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (isApplyingExternal.current) return;
      const md = htmlToMarkdownBody(ed.getHTML());
      lastEmittedBody.current = md;
      onBodyChangeRef.current(md);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to, empty } = ed.state.selection;
      if (empty || from === to) {
        setBubblePos(null);
        onSelectionChangeRef.current({
          text: '',
          isEmpty: true,
          fromLine: 1,
          toLine: 1,
          mode: 'wysiwyg',
        });
        return;
      }

      const sliceText = ed.state.doc.textBetween(from, to, '\n').trim();
      const docSize = Math.max(1, ed.state.doc.content.size);
      const approxRatio = from / docSize;
      const { fromLine, toLine } = computeMarkdownSelectionLines(
        fullMarkdownRef.current,
        sliceText,
        approxRatio
      );

      const selInfo: SelectionInfo = {
        text: sliceText,
        isEmpty: !sliceText,
        fromLine,
        toLine,
        mode: 'wysiwyg',
      };
      onSelectionChangeRef.current(selInfo);
      setJustPinned(false);

      if (sliceText) {
        try {
          const coords = ed.view.coordsAtPos(from);
          setBubblePos({
            top: Math.max(8, coords.top - 38),
            left: Math.max(12, Math.min(coords.left, window.innerWidth - 250)),
            sel: selInfo,
          });
        } catch {
          setBubblePos(null);
        }
      } else {
        setBubblePos(null);
      }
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

    hasDeferredExternalRef.current = false;
    lastDocId.current = docId;
    lastEmittedBody.current = bodyMarkdown;
    isApplyingExternal.current = true;
    try {
      const html = markdownBodyToHtml(bodyMarkdown);
      editor.commands.setContent(html, { emitUpdate: false });
    } finally {
      isApplyingExternal.current = false;
    }
    setBubblePos(null);
  }, [editor, docId, bodyMarkdown]);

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
    for (const key of ['image', 'amarkRawBlock', 'amarkRawInline']) {
      const listeners = allStorage[key]?.refreshListeners;
      if (listeners) {
        for (const fn of listeners) {
          fn();
        }
      }
    }
  }, [editor, docId, filePath, sessionId, wsPort, mediaToken, wsToken]);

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

    const onScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(evaluateActiveHeading);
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
    const topHeadings = getTopLevelHeadingNodes(pmDom);
    const wantedText = jumpRequest.item.text.replace(/\s+/g, ' ').trim();
    const wantedTag = `H${jumpRequest.item.level}`;

    let targetEl: HTMLElement | undefined = topHeadings[jumpRequest.item.headingIndex];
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

    lastActiveHeadingIdxRef.current = jumpRequest.item.headingIndex;
    onActiveHeadingRef.current?.(jumpRequest.item.headingIndex);
  }, [editor, jumpRequest]);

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
      {bubblePos && (
        <SelectionBubbleBar
          top={bubblePos.top}
          left={bubblePos.left}
          selection={bubblePos.sel}
          justPinned={justPinned}
          onPin={() => {
            onPinSelection(bubblePos.sel);
            setJustPinned(true);
          }}
          onAiAction={onQuickAiAction}
          onRequestRefinedSelection={onRequestRefinedSelection}
        />
      )}
    </div>
  );
};
