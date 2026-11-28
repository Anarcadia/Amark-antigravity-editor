import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Sparkles, Scissors, MessageSquare } from 'lucide-react';
import { CJKLetterSpacing } from '../extensions/cjkLetterSpacing/plugin.js';
import { htmlToMarkdownBody, markdownBodyToHtml } from '../../shared/markdownCodec.js';
import type { SelectionInfo } from '../../shared/protocol.js';

interface WysiwygCanvasProps {
  docId: string;
  bodyMarkdown: string;
  canSendMessage: boolean;
  onBodyChange: (nextBodyMarkdown: string) => void;
  onSelectionChange: (selection: SelectionInfo) => void;
  onQuickAiAction: (promptPrefix: string, selectedText: string) => void;
}

export const WysiwygCanvas: React.FC<WysiwygCanvasProps> = ({
  docId,
  bodyMarkdown,
  canSendMessage,
  onBodyChange,
  onSelectionChange,
  onQuickAiAction,
}) => {
  const isApplyingExternal = useRef(false);
  const lastEmittedBody = useRef(bodyMarkdown);
  const lastDocId = useRef(docId);

  const [bubblePos, setBubblePos] = useState<{ top: number; left: number; text: string } | null>(
    null
  );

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
      CJKLetterSpacing.configure({ isEnabled: () => true }),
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

      onSelectionChangeRef.current({
        text: sliceText,
        isEmpty: !sliceText,
        fromLine,
        toLine,
        mode: 'wysiwyg',
      });

      if (sliceText && canSendMessage) {
        try {
          const coords = ed.view.coordsAtPos(from);
          setBubblePos({
            top: Math.max(8, coords.top - 38),
            left: Math.max(12, Math.min(coords.left, window.innerWidth - 240)),
            text: sliceText,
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

  return (
    <div className="vmark-wysiwyg-wrap tiptap-editor">
      <EditorContent editor={editor} />
      {bubblePos && canSendMessage && (
        <div
          className="vmark-floating-ai"
          style={{ top: bubblePos.top, left: bubblePos.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="vmark-btn"
            onClick={() => onQuickAiAction('请帮我润色并优化这段文字的表达', bubblePos.text)}
          >
            <Sparkles size={12} />
            <span>润色</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onClick={() => onQuickAiAction('请帮我精简这段文字，保留核心意思', bubblePos.text)}
          >
            <Scissors size={12} />
            <span>精简</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onClick={() => onQuickAiAction('请针对我刚选中的这段内容提出修改建议', bubblePos.text)}
          >
            <MessageSquare size={12} />
            <span>问 Agent</span>
          </button>
        </div>
      )}
    </div>
  );
};
