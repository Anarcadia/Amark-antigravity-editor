import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Sparkles, Scissors, Pin } from 'lucide-react';
import { CJKLetterSpacing } from '../extensions/cjkLetterSpacing/plugin.js';
import { htmlToMarkdownBody, markdownBodyToHtml } from '../../shared/markdownCodec.js';
import type { SelectionInfo } from '../../shared/protocol.js';

interface WysiwygCanvasProps {
  docId: string;
  bodyMarkdown: string;
  canSendMessage: boolean;
  cjkVisualSpacing: boolean;
  onBodyChange: (nextBodyMarkdown: string) => void;
  onSelectionChange: (selection: SelectionInfo) => void;
  onPinSelection: (selection: SelectionInfo) => void;
  onQuickAiAction: (promptPrefix: string, selectedText: string) => void;
}

export const WysiwygCanvas: React.FC<WysiwygCanvasProps> = ({
  docId,
  bodyMarkdown,
  canSendMessage,
  cjkVisualSpacing,
  onBodyChange,
  onSelectionChange,
  onPinSelection,
  onQuickAiAction,
}) => {
  const isApplyingExternal = useRef(false);
  const lastEmittedBody = useRef(bodyMarkdown);
  const lastDocId = useRef(docId);
  const cjkSpacingRef = useRef(cjkVisualSpacing);
  cjkSpacingRef.current = cjkVisualSpacing;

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
      const beforeText = ed.state.doc.textBetween(0, from, '\n');
      const fromLine = beforeText.split('\n').length;
      const toLine = fromLine + Math.max(0, sliceText.split('\n').length - 1);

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
    if (!docChanged && bodyMarkdown === lastEmittedBody.current) {
      return;
    }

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

  return (
    <div className="vmark-wysiwyg-wrap tiptap-editor">
      <EditorContent editor={editor} />
      {bubblePos && (
        <div
          className="vmark-floating-ai"
          style={{ top: bubblePos.top, left: bubblePos.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="vmark-btn vmark-btn-pin"
            onClick={() => {
              onPinSelection(bubblePos.sel);
              setJustPinned(true);
            }}
            title="作为固定引用胶囊加入左侧对话框（可累加多条）"
          >
            <Pin size={12} />
            <span>{justPinned ? '已加入引用' : '+ 固定引用'}</span>
          </button>
          {canSendMessage && (
            <>
              <button
                type="button"
                className="vmark-btn"
                onClick={() => onQuickAiAction('请帮我润色并优化这段文字的表达', bubblePos.sel.text)}
              >
                <Sparkles size={12} />
                <span>润色</span>
              </button>
              <button
                type="button"
                className="vmark-btn"
                onClick={() => onQuickAiAction('请帮我精简这段文字，保留核心意思', bubblePos.sel.text)}
              >
                <Scissors size={12} />
                <span>精简</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
