import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, PencilLine, Pin, Send, X } from 'lucide-react';
import type { LocaleId, PinnedQuote } from '../../shared/protocol.js';
import { detectWindowsClient, isSameDisplayPath } from '../../shared/displayPaths.js';
import { formatComposedPinnedMessage } from '../../shared/pinnedComposerFormat.js';
import { useI18n } from '../i18n.js';

export interface PinnedQuoteComposerProps {
  quotes: PinnedQuote[];
  serverLeadNote: string;
  workspaceRoot: string;
  activeFilePath: string | null;
  locale: LocaleId;
  canSendMessage: boolean;
  focusTriggerSeq: number;
  onJumpToQuote: (q: PinnedQuote) => void;
  onRemoveQuote: (pinId: string) => void;
  onClearAll: () => Promise<void> | void;
  onUpdateComposer: (patch: {
    leadNote?: string;
    notesById?: Record<string, string>;
    orderedPinIds?: string[];
  }) => void;
  onSendComposed: (composedMarkdown: string) => Promise<void>;
}

const SYNC_DEBOUNCE_MS = 160;

function autoResizeTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = 'auto';
  const next = Math.min(Math.max(el.scrollHeight, 22), 96);
  el.style.height = `${next}px`;
}

export const PinnedQuoteComposer: React.FC<PinnedQuoteComposerProps> = ({
  quotes,
  serverLeadNote,
  workspaceRoot,
  activeFilePath,
  locale,
  canSendMessage,
  focusTriggerSeq,
  onJumpToQuote,
  onRemoveQuote,
  onClearAll,
  onUpdateComposer,
  onSendComposed,
}) => {
  const { m, fmt } = useI18n();
  const isWin = useMemo(() => detectWindowsClient(), []);
  const sendShortcutLabel = isWin ? 'Ctrl+↵' : '⌘↵';

  const [draftLead, setDraftLead] = useState<string>(serverLeadNote || '');
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});
  const [leadExpanded, setLeadExpanded] = useState<boolean>(Boolean(serverLeadNote?.trim()));
  const [expandedMidIds, setExpandedMidIds] = useState<Set<string>>(() => new Set());
  const [sending, setSending] = useState(false);

  const dirtyLeadRef = useRef<boolean>(false);
  const dirtyNoteIdsRef = useRef<Set<string>>(new Set());
  const draftLeadRef = useRef<string>(draftLead);
  draftLeadRef.current = draftLead;
  const draftNotesRef = useRef<Record<string, string>>(draftNotes);
  draftNotesRef.current = draftNotes;
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHandledFocusSeqRef = useRef<number>(focusTriggerSeq);

  const leadTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const noteTextareaRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());

  const cancelSyncTimer = useCallback(() => {
    if (syncTimerRef.current !== null) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
  }, []);

  const flushNotesToServer = useCallback(() => {
    cancelSyncTimer();
    const hasDirtyLead = dirtyLeadRef.current;
    const dirtyIds = [...dirtyNoteIdsRef.current];
    if (!hasDirtyLead && dirtyIds.length === 0) return;

    const patch: { leadNote?: string; notesById?: Record<string, string> } = {};
    if (hasDirtyLead) {
      patch.leadNote = draftLeadRef.current;
      dirtyLeadRef.current = false;
    }
    if (dirtyIds.length > 0) {
      const notesById: Record<string, string> = {};
      for (const id of dirtyIds) {
        notesById[id] = draftNotesRef.current[id] ?? '';
      }
      patch.notesById = notesById;
      dirtyNoteIdsRef.current.clear();
    }
    onUpdateComposer(patch);
  }, [cancelSyncTimer, onUpdateComposer]);

  const scheduleSyncToServer = useCallback(() => {
    cancelSyncTimer();
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      flushNotesToServer();
    }, SYNC_DEBOUNCE_MS);
  }, [cancelSyncTimer, flushNotesToServer]);

  useEffect(() => {
    return () => {
      cancelSyncTimer();
    };
  }, [cancelSyncTimer]);

  // Reconcile server snapshot quotes/leadNote into local state without clobbering active typing
  useEffect(() => {
    const serverClearedAll = quotes.length === 0 && !serverLeadNote.trim();
    if (serverClearedAll) {
      cancelSyncTimer();
      dirtyLeadRef.current = false;
      dirtyNoteIdsRef.current.clear();
      setDraftLead('');
      setDraftNotes({});
      setLeadExpanded(false);
      setExpandedMidIds(new Set());
      return;
    }

    if (!dirtyLeadRef.current) {
      setDraftLead(serverLeadNote || '');
      if (serverLeadNote && serverLeadNote.trim()) {
        setLeadExpanded(true);
      }
    }

    const activeIds = new Set(quotes.map((q) => q.id));
    setDraftNotes((prev) => {
      const next: Record<string, string> = {};
      for (const q of quotes) {
        if (dirtyNoteIdsRef.current.has(q.id) && Object.prototype.hasOwnProperty.call(prev, q.id)) {
          next[q.id] = prev[q.id];
        } else {
          next[q.id] = q.note ?? '';
        }
      }
      return next;
    });
    for (const id of [...dirtyNoteIdsRef.current]) {
      if (!activeIds.has(id)) {
        dirtyNoteIdsRef.current.delete(id);
      }
    }
    setExpandedMidIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (activeIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [quotes, serverLeadNote, cancelSyncTimer]);

  // Auto-focus the newest quote's inline textarea ONLY when user actively clicked "+ Pin Quote"
  useEffect(() => {
    if (focusTriggerSeq <= lastHandledFocusSeqRef.current) return;
    if (quotes.length === 0) return;
    lastHandledFocusSeqRef.current = focusTriggerSeq;
    const lastId = quotes[quotes.length - 1].id;
    const raf = window.requestAnimationFrame(() => {
      const el = noteTextareaRefs.current.get(lastId);
      if (el) {
        el.focus({ preventScroll: true });
        const end = el.value.length;
        try {
          el.setSelectionRange(end, end);
        } catch {
          // ignore
        }
        autoResizeTextarea(el);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusTriggerSeq, quotes]);

  const handleLeadChange = useCallback(
    (val: string, el: HTMLTextAreaElement) => {
      setDraftLead(val);
      dirtyLeadRef.current = true;
      autoResizeTextarea(el);
      scheduleSyncToServer();
    },
    [scheduleSyncToServer]
  );

  const handleNoteChange = useCallback(
    (pinId: string, val: string, el: HTMLTextAreaElement) => {
      setDraftNotes((prev) => ({ ...prev, [pinId]: val }));
      dirtyNoteIdsRef.current.add(pinId);
      autoResizeTextarea(el);
      scheduleSyncToServer();
    },
    [scheduleSyncToServer]
  );

  const handleMoveQuote = useCallback(
    (index: number, delta: -1 | 1) => {
      const target = index + delta;
      if (target < 0 || target >= quotes.length) return;
      flushNotesToServer();
      const ids = quotes.map((q) => q.id);
      const [moved] = ids.splice(index, 1);
      ids.splice(target, 0, moved);
      onUpdateComposer({ orderedPinIds: ids });
    },
    [quotes, flushNotesToServer, onUpdateComposer]
  );

  const handleRemoveWithNoteMerge = useCallback(
    (pinId: string) => {
      const idx = quotes.findIndex((q) => q.id === pinId);
      if (idx >= 0) {
        const removedNote = (draftNotesRef.current[pinId] ?? quotes[idx].note ?? '').trim();
        if (removedNote) {
          if (idx > 0) {
            const prevId = quotes[idx - 1].id;
            const prevNote = draftNotesRef.current[prevId] ?? quotes[idx - 1].note ?? '';
            const merged = prevNote.trim() ? `${prevNote.trimEnd()}\n${removedNote}` : removedNote;
            setDraftNotes((prev) => ({ ...prev, [prevId]: merged }));
            dirtyNoteIdsRef.current.add(prevId);
          } else {
            const curLead = draftLeadRef.current;
            const merged = curLead.trim() ? `${curLead.trimEnd()}\n${removedNote}` : removedNote;
            setDraftLead(merged);
            setLeadExpanded(true);
            dirtyLeadRef.current = true;
          }
        }
      }
      flushNotesToServer();
      onRemoveQuote(pinId);
    },
    [quotes, flushNotesToServer, onRemoveQuote]
  );

  const handleOpenLead = useCallback(() => {
    setLeadExpanded(true);
    window.requestAnimationFrame(() => {
      leadTextareaRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const handleExpandMidSlot = useCallback((pinId: string) => {
    setExpandedMidIds((prev) => {
      const next = new Set(prev);
      next.add(pinId);
      return next;
    });
    window.requestAnimationFrame(() => {
      const el = noteTextareaRefs.current.get(pinId);
      if (el) {
        el.focus({ preventScroll: true });
        autoResizeTextarea(el);
      }
    });
  }, []);

  const effectiveQuotesWithDraftNotes = useMemo(
    () =>
      quotes.map((q) => ({
        ...q,
        note: Object.prototype.hasOwnProperty.call(draftNotes, q.id)
          ? draftNotes[q.id]
          : (q.note ?? ''),
      })),
    [quotes, draftNotes]
  );

  const canSendNow =
    canSendMessage &&
    !sending &&
    (quotes.length > 0 || draftLead.trim().length > 0);

  const handleSend = useCallback(async () => {
    if (!canSendNow) return;
    cancelSyncTimer();
    const composed = formatComposedPinnedMessage({
      quotes: effectiveQuotesWithDraftNotes,
      leadNote: draftLeadRef.current,
      workspaceRoot,
      locale,
    });
    if (!composed.trim()) return;

    setSending(true);
    try {
      await onSendComposed(composed);
      dirtyLeadRef.current = false;
      dirtyNoteIdsRef.current.clear();
      setDraftLead('');
      setDraftNotes({});
      setLeadExpanded(false);
      setExpandedMidIds(new Set());
    } catch {
      // Keep local draft intact on error so user never loses typed text
    } finally {
      setSending(false);
    }
  }, [canSendNow, cancelSyncTimer, effectiveQuotesWithDraftNotes, workspaceRoot, locale, onSendComposed]);

  const handleTextareaKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
        e.preventDefault();
        void handleSend();
      }
    },
    [handleSend]
  );

  if (quotes.length === 0 && !draftLead.trim() && !leadExpanded) {
    return null;
  }

  // Group consecutive note-less non-final quotes into compact horizontal chip rows,
  // while any quote with an inline note (or expanded mid-slot or the final quote) renders its textarea directly below.
  const streamRows: Array<
    | { kind: 'chip-row'; items: Array<{ q: PinnedQuote; idx: number }> }
    | { kind: 'quote-with-note'; q: PinnedQuote; idx: number; isLast: boolean; noteVal: string }
  > = [];

  for (let i = 0; i < quotes.length; i++) {
    const q = quotes[i];
    const isLast = i === quotes.length - 1;
    const noteVal = Object.prototype.hasOwnProperty.call(draftNotes, q.id)
      ? draftNotes[q.id]
      : (q.note ?? '');
    const showNoteSlot = isLast || noteVal.length > 0 || expandedMidIds.has(q.id);

    if (!showNoteSlot) {
      const prevRow = streamRows[streamRows.length - 1];
      if (prevRow && prevRow.kind === 'chip-row') {
        prevRow.items.push({ q, idx: i });
      } else {
        streamRows.push({ kind: 'chip-row', items: [{ q, idx: i }] });
      }
    } else {
      streamRows.push({ kind: 'quote-with-note', q, idx: i, isLast, noteVal });
    }
  }

  const renderQuoteChip = (q: PinnedQuote, idx: number, showMidInsertBtn: boolean) => {
    const normalized = q.text.replace(/\s+/g, ' ');
    const snippet = normalized.slice(0, 18);
    const crossFilePrefix =
      q.filePath && !isSameDisplayPath(q.filePath, activeFilePath) ? `${q.docTitle} · ` : '';
    return (
      <span
        key={q.id}
        className="vmark-pinned-chip"
        title={`${q.docTitle} (L${q.fromLine}-L${q.toLine})\n${q.text}`}
      >
        <span className="vmark-pinned-chip-jump" onClick={() => onJumpToQuote(q)}>
          #{q.index} {crossFilePrefix}L{q.fromLine}-{q.toLine} “{snippet}
          {normalized.length > 18 ? '…' : ''}”
        </span>
        <span className="vmark-pinned-chip-actions">
          {showMidInsertBtn && (
            <button
              type="button"
              className="vmark-pinned-chip-act"
              onClick={() => handleExpandMidSlot(q.id)}
              title={m.app.composerInsertNoteTitle}
              aria-label={m.app.composerInsertNoteTitle}
            >
              <PencilLine size={10} />
            </button>
          )}
          {quotes.length > 1 && idx > 0 && (
            <button
              type="button"
              className="vmark-pinned-chip-act"
              onClick={() => handleMoveQuote(idx, -1)}
              title={m.app.composerMoveUpTitle}
              aria-label={m.app.composerMoveUpTitle}
            >
              <ArrowUp size={10} />
            </button>
          )}
          {quotes.length > 1 && idx < quotes.length - 1 && (
            <button
              type="button"
              className="vmark-pinned-chip-act"
              onClick={() => handleMoveQuote(idx, 1)}
              title={m.app.composerMoveDownTitle}
              aria-label={m.app.composerMoveDownTitle}
            >
              <ArrowDown size={10} />
            </button>
          )}
          <button
            type="button"
            className="vmark-pinned-chip-del"
            onClick={() => handleRemoveWithNoteMerge(q.id)}
            title={m.app.removePinTitle}
            aria-label={m.app.removePinTitle}
          >
            <X size={10} />
          </button>
        </span>
      </span>
    );
  };

  return (
    <div className="vmark-pinned-strip vmark-quote-composer">
      <div className="vmark-quote-composer-head">
        <div className="vmark-quote-composer-head-left">
          <span className="vmark-pinned-head" title={m.app.pinnedStripTitle}>
            <Pin size={11} />
            <span>{fmt(m.app.pinnedStripHead, { count: quotes.length })}</span>
          </span>
          {!leadExpanded && !draftLead.trim() && (
            <button
              type="button"
              className="vmark-quote-mini-link"
              onClick={handleOpenLead}
              title={m.app.composerLeadPlaceholder}
            >
              {m.app.composerAddLeadBtn}
            </button>
          )}
          <span className="vmark-quote-composer-hint">{m.app.composerHint}</span>
        </div>
        <div className="vmark-quote-composer-head-right">
          <button
            type="button"
            className="vmark-btn vmark-quote-clear-btn"
            onClick={() => {
              cancelSyncTimer();
              dirtyLeadRef.current = false;
              dirtyNoteIdsRef.current.clear();
              setDraftLead('');
              setDraftNotes({});
              setLeadExpanded(false);
              setExpandedMidIds(new Set());
              void onClearAll();
            }}
          >
            {m.app.clearPinsBtn}
          </button>
          {canSendMessage && (
            <button
              type="button"
              className="vmark-btn vmark-quote-send-btn"
              disabled={!canSendNow}
              onClick={() => void handleSend()}
              title={fmt(m.app.composerSendTitle, { shortcut: sendShortcutLabel })}
            >
              <Send size={10} />
              <span>{fmt(m.app.composerSendBtn, { shortcut: sendShortcutLabel })}</span>
            </button>
          )}
        </div>
      </div>

      <div className="vmark-quote-composer-body">
        {(leadExpanded || draftLead.length > 0) && (
          <div className="vmark-quote-note-slot vmark-quote-note-lead">
            <textarea
              ref={leadTextareaRef}
              rows={1}
              className="vmark-quote-note-input"
              value={draftLead}
              placeholder={m.app.composerLeadPlaceholder}
              onChange={(e) => handleLeadChange(e.target.value, e.target)}
              onBlur={() => {
                flushNotesToServer();
                if (!draftLeadRef.current.trim()) {
                  setLeadExpanded(false);
                }
              }}
              onKeyDown={handleTextareaKeyDown}
            />
          </div>
        )}

        {streamRows.map((row, rowIdx) => {
          if (row.kind === 'chip-row') {
            return (
              <div key={`chips-${rowIdx}`} className="vmark-pinned-list">
                {row.items.map(({ q, idx }) => renderQuoteChip(q, idx, true))}
              </div>
            );
          }

          const { q, idx, isLast, noteVal } = row;
          const placeholder = isLast
            ? fmt(m.app.composerTailPlaceholder, { shortcut: sendShortcutLabel })
            : m.app.composerMidPlaceholder;

          return (
            <div key={q.id} className="vmark-quote-block">
              <div className="vmark-pinned-list">
                {renderQuoteChip(q, idx, false)}
              </div>
              <div className="vmark-quote-note-slot">
                <textarea
                  ref={(el) => {
                    if (el) {
                      noteTextareaRefs.current.set(q.id, el);
                    } else {
                      noteTextareaRefs.current.delete(q.id);
                    }
                  }}
                  rows={1}
                  className="vmark-quote-note-input"
                  value={noteVal}
                  placeholder={placeholder}
                  onChange={(e) => handleNoteChange(q.id, e.target.value, e.target)}
                  onBlur={() => {
                    flushNotesToServer();
                    if (!isLast && !(draftNotesRef.current[q.id] ?? '').trim()) {
                      setExpandedMidIds((prev) => {
                        if (!prev.has(q.id)) return prev;
                        const next = new Set(prev);
                        next.delete(q.id);
                        return next;
                      });
                    }
                  }}
                  onKeyDown={handleTextareaKeyDown}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
