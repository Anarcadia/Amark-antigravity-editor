import React, { useEffect, useRef, useState } from 'react';
import { EditorState, Transaction } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';

// Match the mainstream language set retained in `vite.ui.config.ts` so pruned legacy modes
// never get invoked on exotic fenced code blocks (gracefully falling back to plain monospace).
const SUPPORTED_CODE_LANGUAGE_NAMES = new Set([
  'C',
  'C++',
  'C#',
  'CQL',
  'CSS',
  'Dart',
  'diff',
  'Dockerfile',
  'Go',
  'HTML',
  'Java',
  'JavaScript',
  'JSON',
  'JSX',
  'Kotlin',
  'Lua',
  'MariaDB SQL',
  'Markdown',
  'MS SQL',
  'MySQL',
  'Nginx',
  'Objective-C',
  'Objective-C++',
  'PLSQL',
  'PostgreSQL',
  'PowerShell',
  'Properties files',
  'ProtoBuf',
  'Python',
  'Ruby',
  'Rust',
  'Scala',
  'Shell',
  'SQL',
  'SQLite',
  'Squirrel',
  'Swift',
  'TOML',
  'TSX',
  'TypeScript',
  'XML',
  'YAML',
]);
const ACTIVE_CODE_LANGUAGES = languages.filter((lang) =>
  SUPPORTED_CODE_LANGUAGE_NAMES.has(lang.name)
);
import type {
  QuickAiActionKind,
  RefinedStyleId,
  SelectionInfo,
  TranslateTargetLang,
} from '../../shared/protocol.js';
import {
  computeMappedCharOffset,
  type TocJumpRequest,
} from './WysiwygCanvas.js';
import { SelectionBubbleBar, type SelectionBubblePosition } from './SelectionBubbleBar.js';

interface SourceCanvasProps {
  docId: string;
  fullMarkdown: string;
  jumpRequest?: TocJumpRequest | null;
  onJumpHandled?: () => void;
  onViewportLineChange?: (line: number) => void;
  onFullChange: (nextMarkdown: string) => void;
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

export const SourceCanvas: React.FC<SourceCanvasProps> = ({
  docId,
  fullMarkdown,
  jumpRequest = null,
  onJumpHandled,
  onViewportLineChange,
  onFullChange,
  onSelectionChange,
  canPinSelection = true,
  onPinSelection,
  onQuickAiAction,
  onRequestRefinedSelection,
  onRequestNewChatAsk,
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
  const isComposingRef = useRef(false);
  const hasPendingCompositionEditRef = useRef(false);
  const hasDeferredExternalRef = useRef(false);
  const latestSourcePropsRef = useRef({ docId, fullMarkdown });
  latestSourcePropsRef.current = { docId, fullMarkdown };
  const lastEmittedText = useRef(fullMarkdown.replace(/\r\n/g, '\n'));
  const lastDocId = useRef(docId);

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

  const commitSourceBubble = (view: EditorView, from: number, sel: SelectionInfo) => {
    const coords = view.coordsAtPos(from);
    if (!coords) {
      setBubblePos(null);
      return;
    }
    const scrollRect = view.scrollDOM.getBoundingClientRect();
    const outOfView = coords.bottom < scrollRect.top + 8 || coords.top > scrollRect.bottom - 8;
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
  };

  const onFullChangeRef = useRef(onFullChange);
  onFullChangeRef.current = onFullChange;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;

  const createEditorExtensions = () => [
    lineNumbers(),
    highlightActiveLine(),
    drawSelection(),
    history(),
    highlightSelectionMatches({ minSelectionLength: 2, maxMatches: 60 }),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    markdown({ codeLanguages: ACTIVE_CODE_LANGUAGES }),
    EditorView.lineWrapping,
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
    EditorView.domEventHandlers({
      compositionstart: () => {
        isComposingRef.current = true;
        return false;
      },
      compositionend: (_event, view) => {
        isComposingRef.current = false;
        setTimeout(() => {
          if (view.composing || isComposingRef.current) return;
          if (hasDeferredExternalRef.current) {
            hasDeferredExternalRef.current = false;
            const latest = latestSourcePropsRef.current;
            const normLatest = latest.fullMarkdown.replace(/\r\n/g, '\n');
            const cur = view.state.doc.toString();
            const docSwitched = lastDocId.current !== latest.docId;
            if (docSwitched || (normLatest !== cur && normLatest !== lastEmittedText.current)) {
              hasPendingCompositionEditRef.current = false;
              lastDocId.current = latest.docId;
              lastEmittedText.current = normLatest;
              isApplyingExternal.current = true;
              try {
                const mappedAnchor = docSwitched
                  ? 0
                  : computeMappedCharOffset(cur, normLatest, view.state.selection.main.head);
                view.dispatch({
                  changes: { from: 0, to: cur.length, insert: normLatest },
                  selection: { anchor: mappedAnchor },
                  annotations: Transaction.addToHistory.of(false),
                });
              } finally {
                isApplyingExternal.current = false;
              }
              clearKeyboardBubbleTimer();
              pendingSelRef.current = null;
              setBubblePos(null);
              if (!lastEmittedEmptyRef.current) {
                lastEmittedEmptyRef.current = true;
                const headLine = view.state.doc.lineAt(view.state.selection.main.head).number;
                onSelectionChangeRef.current({
                  text: '',
                  isEmpty: true,
                  fromLine: headLine,
                  toLine: headLine,
                  mode: 'source',
                });
              }
              return;
            }
          }
          if (hasPendingCompositionEditRef.current) {
            hasPendingCompositionEditRef.current = false;
            const text = view.state.doc.toString();
            if (text !== lastEmittedText.current) {
              lastEmittedText.current = text;
              onFullChangeRef.current(text);
            }
          }
        }, 0);
        return false;
      },
      blur: (_event, view) => {
        if (isComposingRef.current) {
          isComposingRef.current = false;
          setTimeout(() => {
            if (view.composing || isComposingRef.current) return;
            if (hasPendingCompositionEditRef.current && !hasDeferredExternalRef.current) {
              hasPendingCompositionEditRef.current = false;
              const text = view.state.doc.toString();
              if (text !== lastEmittedText.current) {
                lastEmittedText.current = text;
                onFullChangeRef.current(text);
              }
            }
          }, 0);
        }
        return false;
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !isApplyingExternal.current) {
        if (isComposingRef.current || update.view.composing) {
          hasPendingCompositionEditRef.current = true;
        } else {
          hasPendingCompositionEditRef.current = false;
          const text = update.state.doc.toString();
          if (text !== lastEmittedText.current) {
            lastEmittedText.current = text;
            onFullChangeRef.current(text);
          }
        }
      }
      if (update.selectionSet) {
        if (isApplyingExternal.current) {
          return;
        }
        // While pointer button is held down, record zero selection state; commit once on `pointerup`.
        if (isPointerSelectingRef.current) {
          clearKeyboardBubbleTimer();
          return;
        }

        const main = update.state.selection.main;
        const fromLine = update.state.doc.lineAt(main.from).number;
        if (!update.docChanged && fromLine !== lastViewportLineRef.current) {
          lastViewportLineRef.current = fromLine;
          onViewportLineChangeRef.current?.(fromLine);
        }

        if (main.empty) {
          clearKeyboardBubbleTimer();
          pendingSelRef.current = null;
          setBubblePos(null);
          if (!lastEmittedEmptyRef.current) {
            lastEmittedEmptyRef.current = true;
            onSelectionChangeRef.current({
              text: '',
              isEmpty: true,
              fromLine,
              toLine: fromLine,
              mode: 'source',
            });
          }
          return;
        }

        clearKeyboardBubbleTimer();
        keyboardBubbleTimerRef.current = window.setTimeout(() => {
          keyboardBubbleTimerRef.current = null;
          const v = viewRef.current;
          if (!v || isPointerSelectingRef.current) return;
          const curMain = v.state.selection.main;
          const curFromLine = v.state.doc.lineAt(curMain.from).number;
          if (curMain.empty) {
            pendingSelRef.current = null;
            setBubblePos(null);
            if (!lastEmittedEmptyRef.current) {
              lastEmittedEmptyRef.current = true;
              onSelectionChangeRef.current({
                text: '',
                isEmpty: true,
                fromLine: curFromLine,
                toLine: curFromLine,
                mode: 'source',
              });
            }
            return;
          }
          const selected = v.state.sliceDoc(curMain.from, curMain.to).trim();
          if (!selected) {
            pendingSelRef.current = null;
            setBubblePos(null);
            if (!lastEmittedEmptyRef.current) {
              lastEmittedEmptyRef.current = true;
              onSelectionChangeRef.current({
                text: '',
                isEmpty: true,
                fromLine: curFromLine,
                toLine: curFromLine,
                mode: 'source',
              });
            }
            return;
          }
          const curToLine = v.state.doc.lineAt(curMain.to).number;
          const selInfo: SelectionInfo = {
            text: selected,
            isEmpty: false,
            fromLine: curFromLine,
            toLine: curToLine,
            mode: 'source',
          };
          pendingSelRef.current = { from: curMain.from, sel: selInfo };
          lastEmittedEmptyRef.current = false;
          onSelectionChangeRef.current(selInfo);
          setJustPinned(false);
          commitSourceBubble(v, curMain.from, selInfo);
        }, 140);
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
        const v = viewRef.current;
        if (!v) return;
        const main = v.state.selection.main;
        const fromLine = v.state.doc.lineAt(main.from).number;
        if (fromLine !== lastViewportLineRef.current) {
          lastViewportLineRef.current = fromLine;
          onViewportLineChangeRef.current?.(fromLine);
        }
        if (main.empty) {
          pendingSelRef.current = null;
          setBubblePos(null);
          if (!lastEmittedEmptyRef.current) {
            lastEmittedEmptyRef.current = true;
            onSelectionChangeRef.current({
              text: '',
              isEmpty: true,
              fromLine,
              toLine: fromLine,
              mode: 'source',
            });
          }
          return;
        }
        const selected = v.state.sliceDoc(main.from, main.to).trim();
        if (!selected) {
          pendingSelRef.current = null;
          setBubblePos(null);
          if (!lastEmittedEmptyRef.current) {
            lastEmittedEmptyRef.current = true;
            onSelectionChangeRef.current({
              text: '',
              isEmpty: true,
              fromLine,
              toLine: fromLine,
              mode: 'source',
            });
          }
          return;
        }
        const toLine = v.state.doc.lineAt(main.to).number;
        const selInfo: SelectionInfo = {
          text: selected,
          isEmpty: false,
          fromLine,
          toLine,
          mode: 'source',
        };
        pendingSelRef.current = { from: main.from, sel: selInfo };
        lastEmittedEmptyRef.current = false;
        onSelectionChangeRef.current(selInfo);
        setJustPinned(false);
        commitSourceBubble(v, main.from, selInfo);
      });
    };

    view.dom.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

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

        // Collapse bubble into left-top drawer handle & track selection anchor while scrolling
        if (!isPointerSelectingRef.current && pendingSelRef.current && !v.state.selection.main.empty) {
          const main = v.state.selection.main;
          const coords = v.coordsAtPos(main.from);
          const scrollRect = v.scrollDOM.getBoundingClientRect();
          if (!coords) {
            setBubblePos((prev) =>
              prev ? { ...prev, preferCollapsed: true, outOfView: true } : null
            );
          } else {
            const outOfView =
              coords.bottom < scrollRect.top + 8 || coords.top > scrollRect.bottom - 8;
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
          }
        }
      });
    };
    view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      view.dom.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      view.scrollDOM.removeEventListener('scroll', onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (pointerCommitRafRef.current !== null) {
        window.cancelAnimationFrame(pointerCommitRafRef.current);
        pointerCommitRafRef.current = null;
      }
      clearKeyboardBubbleTimer();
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

    if (!docSwitched && (isComposingRef.current || view.composing)) {
      hasDeferredExternalRef.current = true;
      return;
    }

    hasDeferredExternalRef.current = false;
    hasPendingCompositionEditRef.current = false;
    lastDocId.current = docId;
    lastEmittedText.current = normalizedIncoming;
    isApplyingExternal.current = true;
    try {
      clearKeyboardBubbleTimer();
      pendingSelRef.current = null;
      setBubblePos(null);
      if (docSwitched) {
        // Fresh history stack when switching to a different file
        view.setState(
          EditorState.create({
            doc: normalizedIncoming,
            extensions: createEditorExtensions(),
          })
        );
        if (!lastEmittedEmptyRef.current) {
          lastEmittedEmptyRef.current = true;
          onSelectionChangeRef.current({
            text: '',
            isEmpty: true,
            fromLine: 1,
            toLine: 1,
            mode: 'source',
          });
        }
      } else {
        // External sync update on same file: do NOT pollute Cmd/Ctrl+Z undo stack
        const mappedAnchor = computeMappedCharOffset(
          current,
          normalizedIncoming,
          view.state.selection.main.head
        );
        view.dispatch({
          changes: { from: 0, to: current.length, insert: normalizedIncoming },
          selection: { anchor: mappedAnchor },
          annotations: Transaction.addToHistory.of(false),
        });
        if (!lastEmittedEmptyRef.current) {
          lastEmittedEmptyRef.current = true;
          const headLine = view.state.doc.lineAt(view.state.selection.main.head).number;
          onSelectionChangeRef.current({
            text: '',
            isEmpty: true,
            fromLine: headLine,
            toLine: headLine,
            mode: 'source',
          });
        }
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

    const rawTargetLine = jumpRequest.lineNumber ?? jumpRequest.item?.lineNumber ?? 1;
    const clampedLine = Math.min(
      Math.max(1, rawTargetLine),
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
    </div>
  );
};
