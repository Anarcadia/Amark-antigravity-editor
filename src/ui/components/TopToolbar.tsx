import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpenCheck,
  Check,
  ChevronRight,
  Copy,
  CopyPlus,
  FileText,
  FileType,
  FolderOpen,
  ListTree,
  MessageSquarePlus,
  MoreHorizontal,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type {
  DirectoryEntry,
  EditorMode,
  RefinedStyleId,
  TranslateTargetLang,
  TransportKind,
} from '../../shared/protocol.js';
import { formatShortPathTail, getShortcutLabels } from '../../shared/displayPaths.js';
import { HeaderRightCluster } from './HeaderRightCluster.js';
import { RefinedTranslateCascader } from './RefinedTranslateCascader.js';
import { useI18n } from '../i18n.js';

interface TopToolbarProps {
  title: string;
  filePath: string | null;
  isExternalPath?: boolean;
  isArtifactFile?: boolean;
  sessionArtifacts?: DirectoryEntry[];
  revision: string;
  dirty: boolean;
  saving: boolean;
  mode: EditorMode;
  transportKind: TransportKind;
  canRollbackCjk: boolean;
  canRefinedTranslate?: boolean;
  settingsOpen: boolean;
  hasUpdate?: boolean;
  latestVersion?: string | null;
  onToggleSettings: () => void;
  onModeChange: (mode: EditorMode) => void;
  onOptimizeCjk: () => void;
  onRollbackCjk: () => void;
  onRequestRefinedDocument: (targetLang: TranslateTargetLang, styleId: RefinedStyleId) => void;
  onBackToWorkspace: () => void;
  onOpenFile?: (filePath: string) => void;
  onSaveCopy: (targetPath: string) => void;
  onRequestStartChat?: () => void;
  onToggleToc?: () => void;
}

export const TopToolbar: React.FC<TopToolbarProps> = React.memo(({
  title,
  filePath,
  isExternalPath = false,
  isArtifactFile = false,
  sessionArtifacts = [],
  revision,
  dirty,
  saving,
  mode,
  transportKind,
  canRollbackCjk,
  canRefinedTranslate = true,
  settingsOpen,
  hasUpdate = false,
  latestVersion = null,
  onToggleSettings,
  onModeChange,
  onOptimizeCjk,
  onRollbackCjk,
  onRequestRefinedDocument,
  onBackToWorkspace,
  onOpenFile,
  onSaveCopy,
  onRequestStartChat,
  onToggleToc,
}) => {
  const { m, fmt } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuStage, setMenuStage] = useState<'root' | 'refined'>('root');
  const [copyBarOpen, setCopyBarOpen] = useState(false);
  const [copyInput, setCopyInput] = useState('');
  const [copiedKind, setCopiedKind] = useState<'path' | 'filename' | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCopiedKind(null);
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, [filePath, title]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const copyTextToClipboard = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall back to execCommand in sandboxed webview iframes where Clipboard API is restricted.
    }
    try {
      const prevActive =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand?.('copy') ?? false;
      ta.remove();
      if (prevActive && prevActive.isConnected) {
        prevActive.focus({ preventScroll: true });
      }
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopyDocMeta = async (kind: 'path' | 'filename', text: string) => {
    const ok = await copyTextToClipboard(text);
    if (!ok) return;
    setCopiedKind(kind);
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      setCopiedKind(null);
      copiedTimerRef.current = null;
    }, 1600);
  };

  const copyableFileName = filePath ? formatShortPathTail(filePath, 1) || title : title;

  useEffect(() => {
    if (!menuOpen) {
      setMenuStage('root');
      return;
    }
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  const handleOpenSaveCopy = () => {
    const extIdx = title.lastIndexOf('.');
    const base = extIdx > 0 ? title.slice(0, extIdx) : title;
    const ext = extIdx > 0 ? title.slice(extIdx) : '.md';
    setCopyInput(`${base}-copy${ext}`);
    setMenuOpen(false);
    setCopyBarOpen(true);
  };

  const handleCopySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const target = copyInput.trim();
    if (!target) return;
    onSaveCopy(target);
    setCopyBarOpen(false);
  };

  const statusLabel = dirty || saving ? m.toolbar.savingStatus : m.toolbar.savedStatus;

  return (
    <>
      <div className="vmark-toolbar">
        <div className="vmark-toolbar-group" style={{ flex: 1, minWidth: 0 }}>
          <button
            type="button"
            className="vmark-btn"
            title={m.toolbar.backToDirTitle}
            onClick={onBackToWorkspace}
          >
            <ArrowLeft size={13} />
            <span>{m.toolbar.backToDir}</span>
          </button>

          <div
            className="vmark-doc-title"
            title={`${filePath ?? title} · ${statusLabel} (${revision})`}
          >
            <FileText size={13} style={{ flexShrink: 0 }} />
            <span className="vmark-doc-name">{title}</span>
            {isArtifactFile && (
              <span
                className="vmark-pill-tag"
                title={
                  filePath
                    ? fmt(m.toolbar.artifactMountedTitle, { path: filePath })
                    : m.toolbar.artifactTag
                }
              >
                {m.toolbar.artifactTag}
              </span>
            )}
            {isExternalPath && (
              <span
                className="vmark-pill-tag"
                title={
                  filePath
                    ? fmt(m.toolbar.externalPathMountedTitle, { path: filePath })
                    : m.toolbar.externalViewTitle
                }
              >
                {m.toolbar.externalTag}
              </span>
            )}
            <span className={`vmark-dot ${dirty || saving ? 'dirty' : 'clean'}`} />
          </div>

          <div className="vmark-doc-copy-group">
            <button
              type="button"
              className={`vmark-doc-copy-btn${copiedKind === 'path' ? ' is-copied' : ''}`}
              data-copy-action="path"
              disabled={!filePath}
              title={
                filePath
                  ? fmt(m.toolbar.copyPathTitle, { path: filePath })
                  : m.toolbar.copyPathUnavailableTitle
              }
              aria-label={
                filePath
                  ? fmt(m.toolbar.copyPathTitle, { path: filePath })
                  : m.toolbar.copyPathUnavailableTitle
              }
              onClick={() => {
                if (filePath) {
                  void handleCopyDocMeta('path', filePath);
                }
              }}
            >
              {copiedKind === 'path' ? <Check size={11} /> : <Copy size={11} />}
              <span className="vmark-doc-copy-label">
                {copiedKind === 'path' ? m.toolbar.copiedDone : m.toolbar.copyPathBtn}
              </span>
            </button>
            <button
              type="button"
              className={`vmark-doc-copy-btn${copiedKind === 'filename' ? ' is-copied' : ''}`}
              data-copy-action="filename"
              disabled={!copyableFileName}
              title={fmt(m.toolbar.copyFileNameTitle, { name: copyableFileName })}
              aria-label={fmt(m.toolbar.copyFileNameTitle, { name: copyableFileName })}
              onClick={() => {
                if (copyableFileName) {
                  void handleCopyDocMeta('filename', copyableFileName);
                }
              }}
            >
              {copiedKind === 'filename' ? <Check size={11} /> : <FileType size={11} />}
              <span className="vmark-doc-copy-label">
                {copiedKind === 'filename' ? m.toolbar.copiedDone : m.toolbar.copyFileNameBtn}
              </span>
            </button>
          </div>
        </div>

        <div className="vmark-toolbar-group" style={{ flexShrink: 0 }}>
          <div className="vmark-segmented" role="tablist" aria-label={m.toolbar.modeAriaLabel}>
            <button
              type="button"
              className={mode === 'wysiwyg' ? 'active' : ''}
              onClick={() => onModeChange('wysiwyg')}
            >
              {m.toolbar.modeWysiwyg}
            </button>
            <button
              type="button"
              className={mode === 'source' ? 'active' : ''}
              onClick={() => onModeChange('source')}
            >
              {m.toolbar.modeSource}
            </button>
          </div>

          <div className="vmark-menu-wrap" ref={menuRef}>
            <button
              type="button"
              className="vmark-btn"
              title={m.toolbar.moreActionsTitle}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <MoreHorizontal size={14} />
            </button>

            {menuOpen && (
              <div className="vmark-dropdown">
                {menuStage === 'refined' ? (
                  <RefinedTranslateCascader
                    onBack={() => setMenuStage('root')}
                    onSelectPreset={(targetLang, styleId) => {
                      setMenuOpen(false);
                      setMenuStage('root');
                      onRequestRefinedDocument(targetLang, styleId);
                    }}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      className="vmark-dropdown-item"
                      onClick={() => {
                        setMenuOpen(false);
                        onOptimizeCjk();
                      }}
                    >
                      <Sparkles size={13} />
                      <span>{m.toolbar.optimizeTypography}</span>
                      <span className="vmark-dropdown-kbd">{getShortcutLabels().cjkFormat}</span>
                    </button>
                    <button
                      type="button"
                      className="vmark-dropdown-item"
                      disabled={!canRollbackCjk}
                      title={
                        canRollbackCjk
                          ? m.toolbar.rollbackReadyTitle
                          : m.toolbar.rollbackDisabledTitle
                      }
                      onClick={() => {
                        if (!canRollbackCjk) return;
                        setMenuOpen(false);
                        onRollbackCjk();
                      }}
                    >
                      <RotateCcw size={13} />
                      <span>{m.toolbar.rollbackTypography}</span>
                    </button>
                    <button
                      type="button"
                      className="vmark-dropdown-item"
                      disabled={!canRefinedTranslate}
                      title={m.toolbar.refinedTranslateTitle}
                      onClick={() => {
                        if (!canRefinedTranslate) return;
                        setMenuStage('refined');
                      }}
                    >
                      <BookOpenCheck size={13} />
                      <span>{m.toolbar.refinedTranslateMenu}</span>
                      <ChevronRight size={13} style={{ marginLeft: 'auto', opacity: 0.65 }} />
                    </button>
                    <div className="vmark-dropdown-sep" />
                    {onToggleToc && (
                      <button
                        type="button"
                        data-toc-trigger="true"
                        className="vmark-dropdown-item"
                        onClick={() => {
                          setMenuOpen(false);
                          onToggleToc();
                        }}
                      >
                        <ListTree size={13} />
                        <span>{m.statsToc.outlineMenuLabel}</span>
                        <span className="vmark-dropdown-kbd">{getShortcutLabels().tocOutline}</span>
                      </button>
                    )}
                    {onRequestStartChat && filePath && (
                      <button
                        type="button"
                        className="vmark-dropdown-item"
                        title={m.startChat.toolbarMenuStartChatTip}
                        onClick={() => {
                          setMenuOpen(false);
                          onRequestStartChat();
                        }}
                      >
                        <MessageSquarePlus size={13} />
                        <span>{m.startChat.toolbarMenuStartChat}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="vmark-dropdown-item"
                      onClick={handleOpenSaveCopy}
                    >
                      <CopyPlus size={13} />
                      <span>{m.toolbar.saveAsCopyMenu}</span>
                    </button>
                    <button
                      type="button"
                      className="vmark-dropdown-item"
                      onClick={() => {
                        setMenuOpen(false);
                        onBackToWorkspace();
                      }}
                    >
                      <FolderOpen size={13} />
                      <span>{m.toolbar.backAndOpenMenu}</span>
                    </button>
                    {onOpenFile && sessionArtifacts.length > 0 && (
                      <>
                        <div className="vmark-dropdown-sep" />
                        <div className="vmark-dropdown-meta">{m.home.sessionArtifactsHeading}</div>
                        {sessionArtifacts.slice(0, 6).map((art) => (
                          <button
                            key={art.path}
                            type="button"
                            className="vmark-dropdown-item"
                            title={fmt(m.home.sessionArtifactTip, { path: art.path })}
                            onClick={() => {
                              setMenuOpen(false);
                              onOpenFile(art.path);
                            }}
                          >
                            <Sparkles size={12} />
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {art.name}
                            </span>
                          </button>
                        ))}
                      </>
                    )}
                    <div className="vmark-dropdown-sep" />
                    <div className="vmark-dropdown-meta">
                      {statusLabel} · {revision}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <HeaderRightCluster
            transportKind={transportKind}
            settingsOpen={settingsOpen}
            hasUpdate={hasUpdate}
            latestVersion={latestVersion}
            onToggleSettings={onToggleSettings}
          />
        </div>
      </div>

      {copyBarOpen && (
        <div className="vmark-file-drawer">
          <form className="vmark-file-input-row" onSubmit={handleCopySubmit}>
            <input
              className="vmark-input"
              placeholder={m.toolbar.copyInputPlaceholder}
              value={copyInput}
              onChange={(e) => setCopyInput(e.target.value)}
            />
            <button type="submit" className="vmark-btn vmark-btn-primary">
              {m.toolbar.createCopyBtn}
            </button>
            <button
              type="button"
              className="vmark-btn"
              onClick={() => setCopyBarOpen(false)}
            >
              {m.toolbar.cancelBtn}
            </button>
          </form>
        </div>
      )}
    </>
  );
});
