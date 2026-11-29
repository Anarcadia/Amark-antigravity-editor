import React, { useEffect, useRef, useState } from 'react';
import { MessageSquarePlus, Pin, Scissors, Send, Sparkles } from 'lucide-react';
import type { SelectionInfo } from '../../shared/protocol.js';

interface SelectionBubbleBarProps {
  top: number;
  left: number;
  selection: SelectionInfo;
  justPinned: boolean;
  onPin: () => void;
  onAiAction: (promptPrefix: string, selection: SelectionInfo) => void;
}

export const SelectionBubbleBar: React.FC<SelectionBubbleBarProps> = ({
  top,
  left,
  selection,
  justPinned,
  onPin,
  onAiAction,
}) => {
  const [askOpen, setAskOpen] = useState(false);
  const [askInput, setAskInput] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setAskOpen(false);
    setAskInput('');
  }, [selection.text, selection.fromLine, selection.toLine]);

  useEffect(() => {
    if (askOpen) {
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [askOpen]);

  const handleSubmitAsk = (e: React.FormEvent) => {
    e.preventDefault();
    const q = askInput.trim();
    if (!q) return;
    onAiAction(q, selection);
    setAskOpen(false);
    setAskInput('');
  };

  const safeLeft = Math.max(10, Math.min(left, window.innerWidth - (askOpen ? 310 : 285)));

  return (
    <div className="vmark-floating-ai" style={{ top, left: safeLeft }}>
      {!askOpen ? (
        <>
          <button
            type="button"
            className="vmark-btn vmark-btn-pin"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onPin}
            title="作为固定引用胶囊加入对话框（可累加多条）"
          >
            <Pin size={12} />
            <span>{justPinned ? '已加入引用' : '+ 固定引用'}</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onAiAction('请帮我润色并优化这段文字的表达', selection)}
          >
            <Sparkles size={12} />
            <span>润色</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onAiAction('请帮我精简这段文字，保留核心意思', selection)}
          >
            <Scissors size={12} />
            <span>精简</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAskOpen(true)}
            title="针对选中内容向 Agent 提问或指定改写要求"
          >
            <MessageSquarePlus size={12} />
            <span>提问</span>
          </button>
        </>
      ) : (
        <form className="vmark-floating-ask-form" onSubmit={handleSubmitAsk}>
          <input
            ref={inputRef}
            className="vmark-input"
            style={{ height: 24, width: 210, fontSize: 11.5 }}
            placeholder="输入改写或提问要求，回车唤起…"
            value={askInput}
            onChange={(e) => setAskInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setAskOpen(false);
              }
            }}
          />
          <button
            type="submit"
            className="vmark-btn vmark-btn-pin"
            style={{ height: 24, padding: '0 7px' }}
            disabled={!askInput.trim()}
          >
            <Send size={11} />
          </button>
        </form>
      )}
    </div>
  );
};
