import React, { useEffect, useRef, useState } from 'react';
import { Clock, ListTree } from 'lucide-react';
import type { DocumentStats } from '../../shared/documentStatsAndToc.js';
import { getShortcutLabels } from '../../shared/displayPaths.js';
import { useI18n } from '../i18n.js';

interface EditorStatusBarProps {
  stats: DocumentStats;
  tocCount: number;
  tocOpen: boolean;
  activeHeadingText: string | null;
  onToggleToc: () => void;
}

export const EditorStatusBar: React.FC<EditorStatusBarProps> = React.memo(({
  stats,
  tocCount,
  tocOpen,
  activeHeadingText,
  onToggleToc,
}) => {
  const { m, fmt } = useI18n();
  const [statsOpen, setStatsOpen] = useState(false);
  const statsWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!statsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!statsWrapRef.current?.contains(e.target as Node)) {
        setStatsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        setStatsOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [statsOpen]);

  const shortcut = getShortcutLabels().tocOutline;
  const wordsFormatted = stats.totalUnits.toLocaleString();
  const selFormatted = stats.selectionUnits.toLocaleString();

  const wordsLabel =
    stats.selectionUnits > 0
      ? fmt(m.statsToc.selectedWordsSummary, {
          sel: selFormatted,
          words: wordsFormatted,
        })
      : fmt(m.statsToc.wordsSummary, { words: wordsFormatted });

  const readTimeLabel =
    stats.readingMinutes === 0 && !stats.underOneMinute
      ? m.statsToc.readTimeEmpty
      : stats.underOneMinute
        ? m.statsToc.readTimeUnderOne
        : fmt(m.statsToc.readTimeMinutes, { min: stats.readingMinutes });

  return (
    <div className="vmark-status-bar">
      <div className="vmark-status-left">
        <button
          type="button"
          data-toc-trigger="true"
          className={`vmark-status-toc-btn${tocOpen ? ' is-active' : ''}`}
          title={fmt(m.statsToc.outlineBtnTip, { shortcut })}
          aria-expanded={tocOpen}
          onClick={onToggleToc}
        >
          <ListTree size={12} />
          <span>
            {tocCount > 0
              ? fmt(m.statsToc.outlineBtn, { count: tocCount })
              : m.statsToc.outlineBtnEmpty}
          </span>
        </button>

        {activeHeadingText && (
          <button
            type="button"
            data-toc-trigger="true"
            className="vmark-status-breadcrumb"
            title={`${activeHeadingText} (${shortcut})`}
            onClick={onToggleToc}
          >
            <span className="vmark-status-breadcrumb-sep">§</span>
            <span className="vmark-status-breadcrumb-text">{activeHeadingText}</span>
          </button>
        )}
      </div>

      <div className="vmark-status-right" ref={statsWrapRef}>
        <button
          type="button"
          className={`vmark-status-metrics-btn${statsOpen ? ' is-active' : ''}${
            stats.selectionUnits > 0 ? ' has-selection' : ''
          }`}
          title={m.statsToc.statsTriggerTip}
          aria-expanded={statsOpen}
          onClick={() => setStatsOpen((v) => !v)}
        >
          <span className="vmark-status-words">{wordsLabel}</span>
          <span className="vmark-status-dot">·</span>
          <span className="vmark-status-readtime">
            <Clock size={10} />
            <span>{readTimeLabel}</span>
          </span>
        </button>

        {statsOpen && (
          <div className="vmark-stats-popover" role="dialog" aria-label={m.statsToc.detailHeading}>
            <div className="vmark-stats-popover-title">{m.statsToc.detailHeading}</div>
            {stats.selectionUnits > 0 && (
              <div className="vmark-stats-row is-highlight">
                <span>{m.statsToc.detailSelectedUnits}</span>
                <strong>{stats.selectionUnits.toLocaleString()}</strong>
              </div>
            )}
            <div className="vmark-stats-row">
              <span>{m.statsToc.detailTotalUnits}</span>
              <strong>{stats.totalUnits.toLocaleString()}</strong>
            </div>
            <div className="vmark-stats-row">
              <span>{m.statsToc.detailCjkChars}</span>
              <strong>{stats.cjkChars.toLocaleString()}</strong>
            </div>
            <div className="vmark-stats-row">
              <span>{m.statsToc.detailLatinWords}</span>
              <strong>{stats.latinWords.toLocaleString()}</strong>
            </div>
            <div className="vmark-stats-sep" />
            <div className="vmark-stats-row">
              <span>{m.statsToc.detailNonWsChars}</span>
              <strong>{stats.nonWhitespaceChars.toLocaleString()}</strong>
            </div>
            <div className="vmark-stats-row">
              <span>{m.statsToc.detailTotalChars}</span>
              <strong>{stats.totalChars.toLocaleString()}</strong>
            </div>
            <div className="vmark-stats-row">
              <span>{m.statsToc.detailParagraphs}</span>
              <strong>{stats.paragraphs.toLocaleString()}</strong>
            </div>
            <div className="vmark-stats-row">
              <span>{m.statsToc.detailLines}</span>
              <strong>{stats.lines.toLocaleString()}</strong>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
