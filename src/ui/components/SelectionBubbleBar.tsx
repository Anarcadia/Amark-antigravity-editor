import React, { useEffect, useRef, useState } from 'react';
import { LayoutList, MessageSquarePlus, Pin, Send, Sparkles, Wand2 } from 'lucide-react';
import type { QuickAiActionKind, SelectionInfo } from '../../shared/protocol.js';
import { useI18n } from '../i18n.js';

interface SelectionBubbleBarProps {
  top: number;
  left: number;
  selection: SelectionInfo;
  justPinned: boolean;
  onPin: () => void;
  onAiAction: (
    actionKind: QuickAiActionKind,
    promptPrefix: string,
    selection: SelectionInfo
  ) => void;
}

export const SelectionBubbleBar: React.FC<SelectionBubbleBarProps> = ({
  top,
  left,
  selection,
  justPinned,
  onPin,
  onAiAction,
}) => {
  const { m, fmt, effectiveDeAiPrompt, effectiveExpandPrompt, effectiveReformatPreset } =
    useI18n();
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
    onAiAction('ask', q, selection);
    setAskOpen(false);
    setAskInput('');
  };

  const bubbleWidth = askOpen ? 310 : 375;
  const safeLeft = Math.max(8, Math.min(left, Math.max(8, window.innerWidth - bubbleWidth)));

  return (
    <div
      className="vmark-floating-ai"
      style={{ top, left: safeLeft, maxWidth: 'calc(100vw - 16px)', flexWrap: 'wrap' }}
    >
      {!askOpen ? (
        <>
          <button
            type="button"
            className="vmark-btn vmark-btn-pin"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onPin}
            title={m.floatingAi.pinTitle}
          >
            <Pin size={12} />
            <span>{justPinned ? m.floatingAi.pinnedDone : m.floatingAi.pinButton}</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onAiAction('de_ai', effectiveDeAiPrompt, selection)}
            title={m.floatingAi.deAiTitle}
          >
            <Wand2 size={12} />
            <span>{m.floatingAi.deAiBtn}</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onAiAction('expand', effectiveExpandPrompt, selection)}
            title={m.floatingAi.expandTitle}
          >
            <Sparkles size={12} />
            <span>{m.floatingAi.expandBtn}</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onAiAction('reformat', effectiveReformatPreset.prompt, selection)}
            title={fmt(m.floatingAi.reformatTitle, { preset: effectiveReformatPreset.name })}
          >
            <LayoutList size={12} />
            <span>{m.floatingAi.reformatBtn}</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAskOpen(true)}
            title={m.floatingAi.askTitle}
          >
            <MessageSquarePlus size={12} />
            <span>{m.floatingAi.askBtn}</span>
          </button>
        </>
      ) : (
        <form className="vmark-floating-ask-form" onSubmit={handleSubmitAsk}>
          <input
            ref={inputRef}
            className="vmark-input"
            style={{ height: 24, width: 210, fontSize: 11.5 }}
            placeholder={m.floatingAi.askPlaceholder}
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
