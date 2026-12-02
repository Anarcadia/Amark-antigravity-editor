import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpenCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Languages,
  LayoutList,
  MessageSquarePlus,
  Pin,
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

export interface SelectionBubblePosition {
  /** Viewport Y of the top of selection start */
  anchorTop: number;
  /** Viewport Y of the bottom of selection start (used to flip below when near top edge) */
  anchorBottom: number;
  /** Viewport X of the selection start (left edge of highlighted text) */
  anchorLeft: number;
  /** Monotonic counter bumped on each committed selection to reset auto-collapse */
  selKey: number;
  /** Collapse immediately into the narrow drawer handle (e.g. while scrolling) */
  preferCollapsed?: boolean;
  /** Selection anchor scrolled out of visible editor viewport */
  outOfView?: boolean;
  sel: SelectionInfo;
}

interface SelectionBubbleBarProps {
  position: SelectionBubblePosition;
  justPinned: boolean;
  canPin?: boolean;
  inLightbox?: boolean;
  onPin: () => void;
  onAiAction?: (
    actionKind: QuickAiActionKind,
    promptPrefix: string,
    selection: SelectionInfo,
    forceNewConversation?: boolean
  ) => void;
  onRequestRefinedSelection?: (
    targetLang: TranslateTargetLang,
    styleId: RefinedStyleId,
    selection: SelectionInfo,
    forceNewConversation?: boolean
  ) => void;
  onRequestNewChatAsk?: (selection: SelectionInfo) => void;
}

const AUTO_COLLAPSE_MS = 2400;
const LEAVE_COLLAPSE_MS = 850;
const DRAWER_REOPEN_GRACE_MS = 1600;
const DRAWER_HANDLE_WIDTH = 16;

export const SelectionBubbleBar: React.FC<SelectionBubbleBarProps> = ({
  position,
  justPinned,
  canPin = true,
  inLightbox = false,
  onPin,
  onAiAction,
  onRequestRefinedSelection,
  onRequestNewChatAsk,
}) => {
  const { anchorTop, anchorBottom, anchorLeft, selKey, preferCollapsed, outOfView, sel: selection } =
    position;
  const isReadOnlyVisual = Boolean(selection.visualSource);
  const { locale, m, fmt, effectiveDeAiPrompt, effectiveExpandPrompt, effectiveReformatPreset } =
    useI18n();
  const [refinedMenuOpen, setRefinedMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(Boolean(preferCollapsed));

  const collapseTimerRef = useRef<number | null>(null);
  const isHoveringBarRef = useRef(false);
  const interactiveOpenRef = useRef(false);
  const wasInteractiveOpenRef = useRef(false);
  const suppressHoverUntilLeaveRef = useRef(false);
  interactiveOpenRef.current = refinedMenuOpen;

  const clearCollapseTimer = useCallback(() => {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  }, []);

  const scheduleCollapse = useCallback(
    (delayMs: number) => {
      clearCollapseTimer();
      collapseTimerRef.current = window.setTimeout(() => {
        collapseTimerRef.current = null;
        if (!isHoveringBarRef.current && !interactiveOpenRef.current) {
          setCollapsed(true);
        }
      }, delayMs);
    },
    [clearCollapseTimer]
  );

  // Fresh selection committed: show full toolbar briefly, then retract into left-top narrow drawer
  useEffect(() => {
    setRefinedMenuOpen(false);
    isHoveringBarRef.current = false;
    suppressHoverUntilLeaveRef.current = false;
    clearCollapseTimer();

    if (preferCollapsed) {
      setCollapsed(true);
      return;
    }

    setCollapsed(false);
    scheduleCollapse(AUTO_COLLAPSE_MS);

    return () => {
      clearCollapseTimer();
    };
    // Only re-arm the initial burst when a new selection commits (selKey changes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selKey]);

  // Collapse into narrow drawer handle when the user scrolls the document
  useEffect(() => {
    if (preferCollapsed && !interactiveOpenRef.current && !isHoveringBarRef.current) {
      clearCollapseTimer();
      setCollapsed(true);
    }
  }, [preferCollapsed, clearCollapseTimer]);

  // Keep drawer open while Refined Translate cascader is active;
  // only arm leave-collapse when transitioning from open -> closed.
  useEffect(() => {
    const isOpen = refinedMenuOpen;
    if (isOpen) {
      clearCollapseTimer();
      setCollapsed(false);
    } else if (wasInteractiveOpenRef.current && !isHoveringBarRef.current) {
      scheduleCollapse(LEAVE_COLLAPSE_MS);
    }
    wasInteractiveOpenRef.current = isOpen;
  }, [refinedMenuOpen, clearCollapseTimer, scheduleCollapse]);

  useEffect(() => {
    return () => {
      clearCollapseTimer();
    };
  }, [clearCollapseTimer]);

  const handleExpandFromDrawer = (viaHover: boolean) => {
    if (viaHover && suppressHoverUntilLeaveRef.current) return;
    suppressHoverUntilLeaveRef.current = false;
    clearCollapseTimer();
    setCollapsed(false);
    scheduleCollapse(DRAWER_REOPEN_GRACE_MS);
  };

  const handleManualCollapse = () => {
    clearCollapseTimer();
    isHoveringBarRef.current = false;
    suppressHoverUntilLeaveRef.current = true;
    setRefinedMenuOpen(false);
    setCollapsed(true);
  };

  const handleBarMouseEnter = () => {
    isHoveringBarRef.current = true;
    clearCollapseTimer();
  };

  const handleBarMouseLeave = () => {
    isHoveringBarRef.current = false;
    if (!interactiveOpenRef.current) {
      scheduleCollapse(LEAVE_COLLAPSE_MS);
    }
  };

  // Hide while selection scrolled completely off-screen (unless user is mid-menu)
  if (outOfView && !refinedMenuOpen) {
    return null;
  }

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const stageEl =
    typeof document !== 'undefined' ? document.querySelector('.vmark-stage-frame') : null;
  const stageTop = stageEl ? stageEl.getBoundingClientRect().top : 0;
  const minTopClearance = inLightbox ? 62 : stageTop > 0 ? stageTop + 80 : 96;
  const placeBelow = anchorTop < minTopClearance;

  // Narrow vertical drawer tucked right at the upper-left corner of the selection start
  const drawerLeft = Math.max(
    4,
    Math.min(anchorLeft - DRAWER_HANDLE_WIDTH, vw - DRAWER_HANDLE_WIDTH - 4)
  );
  const anchorPosTop = placeBelow
    ? Math.min(vh - 44, anchorBottom + 6)
    : Math.max(8, anchorTop - 6);
  const anchorTransform = placeBelow ? undefined : 'translateY(-100%)';
  const anchorClassName = `vmark-floating-drawer-anchor${inLightbox ? ' is-in-lightbox' : ''}`;

  if (collapsed && !refinedMenuOpen) {
    return (
      <div
        className={anchorClassName}
        style={{
          top: anchorPosTop,
          left: drawerLeft,
          transform: anchorTransform,
        }}
      >
        <button
          type="button"
          className="vmark-floating-drawer-handle"
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => handleExpandFromDrawer(true)}
          onMouseLeave={() => {
            suppressHoverUntilLeaveRef.current = false;
          }}
          onClick={() => handleExpandFromDrawer(false)}
          title={m.floatingAi.pillTitle}
          aria-label={m.floatingAi.pillTitle}
        >
          <ChevronRight size={11} strokeWidth={2.4} />
        </button>
      </div>
    );
  }

  const uiTarget = getUiLanguageDisplayName(locale);
  const bubbleWidth = refinedMenuOpen ? 268 : isReadOnlyVisual ? 248 : 432;
  const safeExpandedLeft = Math.max(4, Math.min(drawerLeft, Math.max(4, vw - bubbleWidth - 8)));

  const anchorStyle: React.CSSProperties = refinedMenuOpen
    ? {
        top: Math.max(8, Math.min(anchorTop, Math.max(8, vh - 310))),
        left: safeExpandedLeft,
      }
    : {
        top: anchorPosTop,
        left: safeExpandedLeft,
        transform: anchorTransform,
      };

  const visualBadgeLabel =
    selection.visualSource === 'canvas' ? m.diagram.canvasBadge : m.diagram.mermaidBadge;

  return (
    <div className={anchorClassName} style={anchorStyle}>
      <div
        className={`vmark-floating-ai ${refinedMenuOpen ? 'is-cascader-open' : ''}${
          isReadOnlyVisual ? ' is-visual-readonly' : ''
        }`}
        style={{ maxWidth: 'calc(100vw - 12px)', flexWrap: 'wrap' }}
        onMouseEnter={handleBarMouseEnter}
        onMouseLeave={handleBarMouseLeave}
      >
        {!refinedMenuOpen && (
          <button
            type="button"
            className="vmark-floating-drawer-grip"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleManualCollapse}
            title={m.floatingAi.collapseTitle}
            aria-label={m.floatingAi.collapseTitle}
          >
            <ChevronLeft size={11} strokeWidth={2.2} />
          </button>
        )}
        {refinedMenuOpen && !isReadOnlyVisual ? (
          <RefinedTranslateCascader
            onBack={() => setRefinedMenuOpen(false)}
            onSelectPreset={(targetLang, styleId) => {
              setRefinedMenuOpen(false);
              onRequestRefinedSelection?.(targetLang, styleId, selection, false);
            }}
          />
        ) : (
          <>
            {isReadOnlyVisual && (
              <span className="vmark-floating-visual-badge">{visualBadgeLabel}</span>
            )}
            {canPin && (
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
            )}
            {!isReadOnlyVisual && onAiAction && (
              <>
                <button
                  type="button"
                  className="vmark-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) =>
                    onAiAction('de_ai', effectiveDeAiPrompt, selection, e.altKey)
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
                    onAiAction('expand', effectiveExpandPrompt, selection, e.altKey)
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
                      e.altKey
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
                  onClick={(e) =>
                    onAiAction('quick_translate', '', selection, e.altKey)
                  }
                  title={fmt(m.floatingAi.quickTranslateTitle, { lang: uiTarget.nativeName })}
                >
                  <Languages size={12} />
                  <span>{m.floatingAi.quickTranslateBtn}</span>
                </button>
              </>
            )}
            {!isReadOnlyVisual && onRequestRefinedSelection && (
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
            )}
            <button
              type="button"
              className="vmark-btn vmark-btn-new-chat-ask"
              style={{ fontSize: 11, padding: '0 7px' }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onRequestNewChatAsk?.(selection);
                setCollapsed(true);
              }}
              title={m.startChat.askNewWindowTip}
            >
              <MessageSquarePlus size={11.5} />
              <span>+ {m.startChat.askNewWindowBadge}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
};
