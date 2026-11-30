import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpenCheck,
  ChevronDown,
  Languages,
  LayoutList,
  MessageSquarePlus,
  Pin,
  Send,
  Sparkles,
  Wand2,
} from 'lucide-react';
import type {
  QuickAiActionKind,
  RefinedStyleId,
  SelectionInfo,
  TranslateTargetLang,
} from '../../shared/protocol.js';
import { getUiLanguageDisplayName } from '../../shared/translatePresets.js';
import { RefinedTranslateCascader } from './RefinedTranslateCascader.js';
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

export const SelectionBubbleBar: React.FC<SelectionBubbleBarProps> = ({
  top,
  left,
  selection,
  justPinned,
  onPin,
  onAiAction,
  onRequestRefinedSelection,
}) => {
  const { locale, m, fmt, effectiveDeAiPrompt, effectiveExpandPrompt, effectiveReformatPreset } =
    useI18n();
  const [askOpen, setAskOpen] = useState(false);
  const [refinedMenuOpen, setRefinedMenuOpen] = useState(false);
  const [askInput, setAskInput] = useState('');
  const [forceNewChat, setForceNewChat] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setAskOpen(false);
    setRefinedMenuOpen(false);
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
    onAiAction('ask', q, selection, forceNewChat);
    setAskOpen(false);
    setAskInput('');
  };

  const uiTarget = getUiLanguageDisplayName(locale);
  const bubbleWidth = refinedMenuOpen ? 268 : askOpen ? 310 : 450;
  const safeLeft = Math.max(8, Math.min(left, Math.max(8, window.innerWidth - bubbleWidth)));
  const safeTop = refinedMenuOpen
    ? Math.max(8, Math.min(top, Math.max(8, window.innerHeight - 310)))
    : top;

  return (
    <div
      className={`vmark-floating-ai ${refinedMenuOpen ? 'is-cascader-open' : ''}`}
      style={{ top: safeTop, left: safeLeft, maxWidth: 'calc(100vw - 16px)', flexWrap: 'wrap' }}
    >
      {refinedMenuOpen ? (
        <RefinedTranslateCascader
          onBack={() => setRefinedMenuOpen(false)}
          onSelectPreset={(targetLang, styleId) => {
            setRefinedMenuOpen(false);
            onRequestRefinedSelection(targetLang, styleId, selection, forceNewChat);
          }}
        />
      ) : !askOpen ? (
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
            onClick={(e) =>
              onAiAction('de_ai', effectiveDeAiPrompt, selection, forceNewChat || e.altKey)
            }
            title={m.floatingAi.deAiTitle}
          >
            <Wand2 size={12} />
            <span>{m.floatingAi.deAiBtn}</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) =>
              onAiAction('expand', effectiveExpandPrompt, selection, forceNewChat || e.altKey)
            }
            title={m.floatingAi.expandTitle}
          >
            <Sparkles size={12} />
            <span>{m.floatingAi.expandBtn}</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) =>
              onAiAction(
                'reformat',
                effectiveReformatPreset.prompt,
                selection,
                forceNewChat || e.altKey
              )
            }
            title={fmt(m.floatingAi.reformatTitle, { preset: effectiveReformatPreset.name })}
          >
            <LayoutList size={12} />
            <span>{m.floatingAi.reformatBtn}</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => onAiAction('quick_translate', '', selection, forceNewChat || e.altKey)}
            title={fmt(m.floatingAi.quickTranslateTitle, { lang: uiTarget.nativeName })}
          >
            <Languages size={12} />
            <span>{m.floatingAi.quickTranslateBtn}</span>
          </button>
          <button
            type="button"
            className="vmark-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setRefinedMenuOpen(true)}
            title={m.floatingAi.refinedTranslateTitle}
          >
            <BookOpenCheck size={12} />
            <span>{m.floatingAi.refinedTranslateBtn}</span>
            <ChevronDown size={11} style={{ opacity: 0.72, marginLeft: -2 }} />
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
          <button
            type="button"
            className={`vmark-btn ${forceNewChat ? 'vmark-btn-primary' : ''}`}
            style={{ fontSize: 10.5, padding: '0 6px' }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setForceNewChat((v) => !v)}
            title={m.startChat.askNewWindowTip}
            aria-pressed={forceNewChat}
          >
            <span>+ {m.startChat.askNewWindowBadge}</span>
          </button>
        </>
      ) : (
        <form className="vmark-floating-ask-form" onSubmit={handleSubmitAsk}>
          <input
            ref={inputRef}
            className="vmark-input"
            style={{ height: 24, width: 185, fontSize: 11.5 }}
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
            type="button"
            className={`vmark-btn ${forceNewChat ? 'vmark-btn-primary' : ''}`}
            style={{ height: 24, padding: '0 6px', fontSize: 10.5 }}
            onClick={() => setForceNewChat((v) => !v)}
            title={m.startChat.askNewWindowTip}
            aria-pressed={forceNewChat}
          >
            <span>+{m.startChat.askNewWindowBadge}</span>
          </button>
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
