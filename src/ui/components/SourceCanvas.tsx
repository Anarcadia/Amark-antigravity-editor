import React, { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import type { SelectionInfo } from '../../shared/protocol.js';

interface SourceCanvasProps {
  docId: string;
  fullMarkdown: string;
  onFullChange: (nextMarkdown: string) => void;
  onSelectionChange: (selection: SelectionInfo) => void;
}

export const SourceCanvas: React.FC<SourceCanvasProps> = ({
  docId,
  fullMarkdown,
  onFullChange,
  onSelectionChange,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const isApplyingExternal = useRef(false);
  const lastEmittedText = useRef(fullMarkdown);
  const lastDocId = useRef(docId);

  const onFullChangeRef = useRef(onFullChange);
  onFullChangeRef.current = onFullChange;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;

  useEffect(() => {
    if (!hostRef.current) return;

    const state = EditorState.create({
      doc: fullMarkdown,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        highlightSelectionMatches(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        markdown({ codeLanguages: languages }),
        EditorView.lineWrapping,
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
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
            onSelectionChangeRef.current({
              text: selected,
              isEmpty: main.empty || !selected.trim(),
              fromLine,
              toLine,
              mode: 'source',
            });
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    const docSwitched = lastDocId.current !== docId;
    if (!docSwitched && fullMarkdown === current) return;
    if (!docSwitched && fullMarkdown === lastEmittedText.current) return;

    lastDocId.current = docId;
    lastEmittedText.current = fullMarkdown;
    isApplyingExternal.current = true;
    try {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: fullMarkdown },
      });
    } finally {
      isApplyingExternal.current = false;
    }
  }, [docId, fullMarkdown]);

  return <div ref={hostRef} className="vmark-source-host" />;
};
