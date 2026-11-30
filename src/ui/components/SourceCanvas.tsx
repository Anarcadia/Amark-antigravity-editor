import React, { useEffect, useRef, useState } from 'react';
import { EditorState, Transaction } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import type {
  QuickAiActionKind,
  RefinedStyleId,
  SelectionInfo,
  TranslateTargetLang,
} from '../../shared/protocol.js';
import type { TocJumpRequest } from './WysiwygCanvas.js';
import { SelectionBubbleBar } from './SelectionBubbleBar.js';

interface SourceCanvasProps {
  docId: string;
  fullMarkdown: string;
  jumpRequest?: TocJumpRequest | null;
  onJumpHandled?: () => void;
  onViewportLineChange?: (line: number) => void;
  onFullChange: (nextMarkdown: string) => void;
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

export const SourceCanvas: React.FC<SourceCanvasProps> = ({
  docId,
  fullMarkdown,
  jumpRequest = null,
  onJumpHandled,
  onViewportLineChange,
  onFullChange,
  onSelectionChange,
  onPinSelection,
  onQuickAiAction,
  onRequestRefinedSelection,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastJumpSeqRef = useRef<number>(jumpRequest?.seq ?? 0);
  const lastViewportLineRef = useRef<number>(-1);
  const onJumpHandledRef = useRef(onJumpHandled);
  onJumpHandledRef.current = onJumpHandled;
  const onViewportLineChangeRef = useRef(onViewportLineChange);
  onViewportLineChangeRef.current = onViewportLineChange;
  const isApplyingExternal = useRef(false);
  const hasDeferredExternalRef = useRef(false);
  const latestSourcePropsRef = useRef({ docId, fullMarkdown });
  latestSourcePropsRef.current = { docId, fullMarkdown };
  const lastEmittedText = useRef(fullMarkdown.replace(/\r\n/g, '\n'));
  const lastDocId = useRef(docId);

  const [bubblePos, setBubblePos] = useState<{
    top: number;
    left: number;
    sel: SelectionInfo;
  } | null>(null);
  const [justPinned, setJustPinned] = useState(false);

  const onFullChangeRef = useRef(onFullChange);
  onFullChangeRef.current = onFullChange;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;

  const createEditorExtensions = () => [
    lineNumbers(),
    highlightActiveLine(),
    drawSelection(),
    history(),
    highlightSelectionMatches(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    markdown({ codeLanguages: languages }),
    EditorView.lineWrapping,
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
    EditorView.domEventHandlers({
      compositionend: (_event, view) => {
        if (hasDeferredExternalRef.current) {
          hasDeferredExternalRef.current = false;
          setTimeout(() => {
            const latest = latestSourcePropsRef.current;
            const normLatest = latest.fullMarkdown.replace(/\r\n/g, '\n');
            const cur = view.state.doc.toString();
            if (
              !view.composing &&
              (lastDocId.current !== latest.docId ||
                (normLatest !== cur && normLatest !== lastEmittedText.current))
            ) {
              lastDocId.current = latest.docId;
              lastEmittedText.current = normLatest;
              isApplyingExternal.current = true;
              try {
                view.dispatch({
                  changes: { from: 0, to: cur.length, insert: normLatest },
                  annotations: Transaction.addToHistory.of(false),
                });
              } finally {
                isApplyingExternal.current = false;
              }
            }
          }, 0);
        }
        return false;
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !isApplyingExternal.current) {
        const text = update.state.doc.toString();
        lastEmittedText.current = text;
        onFullChangeRef.current(text);
      }
      if (update.selectionSet) {
        const main = update.state.selection.main;
        const selected = update.state.sliceDoc(main.from, main.to);
        const fromLine = update.state.doc.lineAt(main.from).number;
        const toLine = update.state.doc.lineAt(main.to).number;
        const isEmpty = main.empty || !selected.trim();
        const selInfo: SelectionInfo = {
          text: selected.trim(),
          isEmpty,
          fromLine,
          toLine,
          mode: 'source',
        };
        onSelectionChangeRef.current(selInfo);
        setJustPinned(false);
        if (!update.docChanged && fromLine !== lastViewportLineRef.current) {
          lastViewportLineRef.current = fromLine;
          onViewportLineChangeRef.current?.(fromLine);
        }

        if (!isEmpty) {
          const coords = update.view.coordsAtPos(main.from);
          if (coords) {
            setBubblePos({
              top: Math.max(8, coords.top - 36),
              left: Math.max(12, Math.min(coords.left, window.innerWidth - 150)),
              sel: selInfo,
            });
          } else {
            setBubblePos(null);
          }
        } else {
          setBubblePos(null);
        }
      }
    }),
  ];

  useEffect(() => {
    if (!hostRef.current) return;

    const state = EditorState.create({
      doc: fullMarkdown.replace(/\r\n/g, '\n'),
      extensions: createEditorExtensions(),
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;

    let rafId: number | null = null;
    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!viewRef.current) return;
        const v = viewRef.current;
        const topBlock = v.lineBlockAtHeight(v.scrollDOM.scrollTop + 32);
        const topLine = v.state.doc.lineAt(topBlock.from).number;
        if (topLine !== lastViewportLineRef.current) {
          lastViewportLineRef.current = topLine;
          onViewportLineChangeRef.current?.(topLine);
        }
      });
    };
    view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      view.scrollDOM.removeEventListener('scroll', onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const normalizedIncoming = fullMarkdown.replace(/\r\n/g, '\n');
    const current = view.state.doc.toString();
    const docSwitched = lastDocId.current !== docId;
    if (!docSwitched && (normalizedIncoming === current || normalizedIncoming === lastEmittedText.current)) {
      hasDeferredExternalRef.current = false;
      return;
    }

    if (!docSwitched && view.composing) {
      hasDeferredExternalRef.current = true;
      return;
    }

    hasDeferredExternalRef.current = false;
    lastDocId.current = docId;
    lastEmittedText.current = normalizedIncoming;
    isApplyingExternal.current = true;
    try {
      if (docSwitched) {
        // Fresh history stack when switching to a different file
        view.setState(
          EditorState.create({
            doc: normalizedIncoming,
            extensions: createEditorExtensions(),
          })
        );
      } else {
        // External sync update on same file: do NOT pollute Cmd/Ctrl+Z undo stack
        view.dispatch({
          changes: { from: 0, to: current.length, insert: normalizedIncoming },
          annotations: Transaction.addToHistory.of(false),
        });
      }
    } finally {
      isApplyingExternal.current = false;
    }
  }, [docId, fullMarkdown]);

  useEffect(() => {
    if (!jumpRequest || jumpRequest.seq === lastJumpSeqRef.current) return;
    if (jumpRequest.docId !== docId) {
      lastJumpSeqRef.current = jumpRequest.seq;
      onJumpHandledRef.current?.();
      return;
    }
    const view = viewRef.current;
    if (!view) return;
    lastJumpSeqRef.current = jumpRequest.seq;

    const clampedLine = Math.min(
      Math.max(1, jumpRequest.item.lineNumber),
      view.state.doc.lines
    );
    const lineObj = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: lineObj.from },
      effects: EditorView.scrollIntoView(lineObj.from, { y: 'start', yMargin: 20 }),
    });
    view.focus();
    lastViewportLineRef.current = clampedLine;
    onViewportLineChangeRef.current?.(clampedLine);
    onJumpHandledRef.current?.();
  }, [docId, jumpRequest]);

  return (
    <div style={{ position: 'relative', height: '100%', width: '100%' }}>
      <div ref={hostRef} className="vmark-source-host" />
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
