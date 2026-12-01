import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ListTree, Pin, Search, X } from 'lucide-react';
import type { TocHeadingItem } from '../../shared/documentStatsAndToc.js';
import { useI18n } from '../i18n.js';

interface TocOutlinePanelProps {
  open: boolean;
  pinned: boolean;
  items: ReadonlyArray<TocHeadingItem>;
  activeIndex: number;
  onTogglePin: () => void;
  onClose: () => void;
  onSelectHeading: (item: TocHeadingItem) => void;
}

export const TocOutlinePanel: React.FC<TocOutlinePanelProps> = React.memo(({
  open,
  pinned,
  items,
  activeIndex,
  onTogglePin,
  onClose,
  onSelectHeading,
}) => {
  const { m, fmt } = useI18n();
  const [query, setQuery] = useState('');
  const panelRef = useRef<HTMLDivElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  const minLevel = useMemo(() => {
    if (items.length === 0) return 1;
    let min = 6;
    for (const item of items) {
      if (item.level < min) min = item.level;
    }
    return min;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.text.toLowerCase().includes(q) || `l${item.lineNumber}` === q
    );
  }, [items, query]);

  // Reset search query when reopened & focus filter input when there are many headings
  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (items.length >= 6) {
      const id = window.setTimeout(() => {
        filterInputRef.current?.focus();
      }, 20);
      return () => window.clearTimeout(id);
    }
  }, [open, items.length]);

  // Keep active TOC entry visible inside scroll list when panel opens
  useEffect(() => {
    if (!open || !activeItemRef.current) return;
    activeItemRef.current.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  // Dismiss on Escape (ignoring IME composition & open modal dialogs) or outside click when unpinned
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (document.querySelector('.vmark-modal-backdrop')) return;
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (pinned) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest('[data-toc-trigger="true"]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, pinned, onClose]);

  if (!open) return null;

  return (
    <div
      ref={panelRef}
      className={`vmark-toc-panel${pinned ? ' is-pinned' : ''}`}
      role="dialog"
      aria-label={m.statsToc.outlineTitle}
    >
      <div className="vmark-toc-header">
        <div className="vmark-toc-title-group">
          <ListTree size={13} className="vmark-toc-title-icon" />
          <span className="vmark-toc-title">{m.statsToc.outlineTitle}</span>
          {items.length > 0 && (
            <span className="vmark-toc-count-pill">
              {fmt(m.statsToc.outlineCountBadge, { count: items.length })}
            </span>
          )}
        </div>
        <div className="vmark-toc-actions">
          <button
            type="button"
            className={`vmark-toc-icon-btn${pinned ? ' is-active' : ''}`}
            title={pinned ? m.statsToc.outlineUnpinTip : m.statsToc.outlinePinTip}
            aria-pressed={pinned}
            onClick={onTogglePin}
          >
            <Pin size={12} />
          </button>
          <button
            type="button"
            className="vmark-toc-icon-btn"
            title={m.statsToc.outlineCloseTip}
            aria-label={m.statsToc.outlineCloseTip}
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {items.length >= 4 && (
        <div className="vmark-toc-search-row">
          <Search size={12} className="vmark-toc-search-icon" />
          <input
            ref={filterInputRef}
            type="text"
            className="vmark-toc-search-input"
            placeholder={m.statsToc.outlineFilterPlaceholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && filteredItems.length > 0) {
                e.preventDefault();
                onSelectHeading(filteredItems[0]);
                if (!pinned) onClose();
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="vmark-toc-clear-btn"
              onClick={() => setQuery('')}
              aria-label="Clear"
            >
              <X size={11} />
            </button>
          )}
        </div>
      )}

      <div className="vmark-toc-list">
        {items.length === 0 ? (
          <div className="vmark-toc-empty">{m.statsToc.outlineEmptyHint}</div>
        ) : filteredItems.length === 0 ? (
          <div className="vmark-toc-empty">{m.statsToc.outlineNoMatchHint}</div>
        ) : (
          filteredItems.map((item) => {
            const isActive = items[activeIndex]?.id === item.id;
            const depth = Math.min(4, Math.max(0, item.level - minLevel));
            return (
              <button
                key={item.id}
                ref={isActive ? activeItemRef : undefined}
                type="button"
                className={`vmark-toc-item level-${item.level}${isActive ? ' is-active' : ''}`}
                style={{ paddingLeft: `${10 + depth * 13}px` }}
                title={`H${item.level} · ${item.text} (${fmt(m.statsToc.lineBadge, { line: item.lineNumber })})`}
                onClick={() => {
                  onSelectHeading(item);
                  if (!pinned) onClose();
                }}
              >
                <span className="vmark-toc-level-tag">H{item.level}</span>
                <span className="vmark-toc-item-text">{item.text}</span>
                <span className="vmark-toc-line-badge">
                  {fmt(m.statsToc.lineBadge, { line: item.lineNumber })}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
});
