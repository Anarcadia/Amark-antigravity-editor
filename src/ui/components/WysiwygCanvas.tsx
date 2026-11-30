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
import { SelectionBubbleBar } from './SelectionBubbleBar.js';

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
  onReadMediaFallback?: MediaPreviewRuntimeContext['fetchViaRpc'];
  onBodyChange: (nextBodyMarkdown: string) => void;
  onSelectionChange: (selection: SelectionInfo) => void;
  onPinSelection: (selection: SelectionInfo) => void;
  onQuickAiAction: (
    actionKind: QuickAiActionKind,
    promptPrefix: string,
    selection: SelectionInfo
  ) => void;
  onRequestRefinedSelection: (
    targetLang: TranslateTargetLang,
    styleId: RefinedStyleId,
    selection: SelectionInfo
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
  onReadMediaFallback,
  onBodyChange,
  onSelectionChange,
  onPinSelection,
  onQuickAiAction,
  onRequestRefinedSelection,
}) => {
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

  return (
    <div className="vmark-wysiwyg-wrap tiptap-editor">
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
