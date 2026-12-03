import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  Lock,
  MessageSquarePlus,
  Pin,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  DirectoryEntry,
  HostFileDescriptor,
  PathProbeResult,
  TransportKind,
  WorkspaceState,
} from '../../shared/protocol.js';
import {
  formatShortPathTail,
  formatWorkspaceRelativePath,
  isSameDisplayPath,
} from '../../shared/displayPaths.js';
import {
  isLikelyAddressInput,
  parseUserFileInput,
  type LineAnchorInfo,
} from '../../shared/pathInputParser.js';
import { HeaderRightCluster } from './HeaderRightCluster.js';
import { useI18n } from '../i18n.js';

export interface OpenFileUIOptions {
  grantExternal?: boolean;
  lineAnchor?: LineAnchorInfo | null;
}

interface WorkspaceHomeProps {
  workspace: WorkspaceState;
  recentFiles: string[];
  externalRecentFiles: string[];
  sessionArtifacts?: DirectoryEntry[];
  lastHostFile: HostFileDescriptor | null;
  transportKind: TransportKind;
  settingsOpen: boolean;
  hasUpdate?: boolean;
  latestVersion?: string | null;
  onToggleSettings: () => void;
  onBrowseDir: (dirPath?: string) => void;
  onSetGlobalWorkspace?: (opts: {
    workspacePath?: string;
    pinMode?: 'keep' | 'pin' | 'unpin';
  }) => void;
  onProbePath?: (rawInput: string) => Promise<PathProbeResult | null>;
  onOpenFile: (filePath: string, opts?: OpenFileUIOptions) => void;
  onReopenHostFile: (hostFile: HostFileDescriptor) => void;
  onCreateFile: (fileName: string, dirPath?: string) => void;
  onRequestStartChat?: (filePath: string, fileName: string) => void;
}

interface FileContextMenuState {
  x: number;
  y: number;
  filePath: string;
  fileName: string;
}

interface ProbeCacheState {
  forInput: string;
  dirKey: string;
  result: PathProbeResult;
}

const EDITABLE_FILENAME_EXT_RE = /\.(md|markdown|mdx|txt)$/i;

export const WorkspaceHome: React.FC<WorkspaceHomeProps> = ({
  workspace,
  recentFiles,
  externalRecentFiles,
  sessionArtifacts = [],
  lastHostFile,
  transportKind,
  settingsOpen,
  hasUpdate = false,
  latestVersion = null,
  onToggleSettings,
  onBrowseDir,
  onSetGlobalWorkspace,
  onProbePath,
  onOpenFile,
  onReopenHostFile,
  onCreateFile,
  onRequestStartChat,
}) => {
  const { m, fmt } = useI18n();
  const [newFileName, setNewFileName] = useState('');
  const [filterText, setFilterText] = useState('');
  const [ctxMenu, setCtxMenu] = useState<FileContextMenuState | null>(null);
  const [probeState, setProbeState] = useState<ProbeCacheState | null>(null);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [customWsInput, setCustomWsInput] = useState('');
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const wsMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const probeSeqRef = useRef<number>(0);
  const immediateProbeRef = useRef<boolean>(false);

  const isGlobalSession = Boolean(workspace.isGlobalSession && onSetGlobalWorkspace);
  const pinnedGlobalRoot = workspace.pinnedGlobalWorkspace ?? null;
  const isPinnedCurrent = Boolean(
    pinnedGlobalRoot && isSameDisplayPath(pinnedGlobalRoot, workspace.workspaceRoot)
  );
  const isTempGlobalBrowse = Boolean(pinnedGlobalRoot && !isPinnedCurrent);
  const pinnedGlobalName = pinnedGlobalRoot ? formatShortPathTail(pinnedGlobalRoot, 1) : '';
  const knownWorkspaces = workspace.knownWorkspaces ?? [];

  useEffect(() => {
    if (!wsMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wsMenuWrapRef.current && !wsMenuWrapRef.current.contains(e.target as Node)) {
        setWsMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [wsMenuOpen]);

  const dirKey = `${workspace.workspaceRoot}::${workspace.currentDir}`;
  const localParsed = useMemo(() => parseUserFileInput(newFileName), [newFileName]);

  useEffect(() => {
    if (!onProbePath || localParsed.kind === 'empty') {
      setProbeState(null);
      immediateProbeRef.current = false;
      return;
    }

    const seq = ++probeSeqRef.current;
    const targetInput = newFileName;
    const delayMs = immediateProbeRef.current ? 0 : 35;
    immediateProbeRef.current = false;

    const timer = window.setTimeout(() => {
      void onProbePath(targetInput).then((res) => {
        if (seq !== probeSeqRef.current || !res) return;
        setProbeState({
          forInput: targetInput,
          dirKey,
          result: res,
        });
      });
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [newFileName, dirKey, localParsed.kind, onProbePath, transportKind]);

  const activeProbe =
    probeState && probeState.forInput === newFileName && probeState.dirKey === dirKey
      ? probeState.result
      : null;

  // Synchronous local fallback for bare filenames before async probe settles (or when `onProbePath` is absent)
  const syncFilenameMatch = useMemo(() => {
    if (localParsed.kind !== 'filename') return null;
    const base = localParsed.cleaned;
    if (!base || base.startsWith('.')) return null;
    const hasExt = /\.[a-zA-Z0-9]{1,12}$/.test(base);
    if (hasExt && !EDITABLE_FILENAME_EXT_RE.test(base)) return null;
    const candidateName = EDITABLE_FILENAME_EXT_RE.test(base) ? base : `${base}.md`;
    const existingEntry = workspace.entries.find(
      (e) => e.kind === 'file' && e.name.toLowerCase() === candidateName.toLowerCase()
    );
    return { candidateName, existingEntry: existingEntry ?? null };
  }, [localParsed, workspace.entries]);

  let canOpen = false;
  let canCreate = false;
  let openTarget: {
    filePath: string;
    grantExternal: boolean;
    lineAnchor: LineAnchorInfo | null;
  } | null = null;

  if (localParsed.kind === 'empty' || localParsed.kind === 'web_url') {
    canOpen = false;
    canCreate = false;
  } else if (localParsed.kind === 'local_path') {
    // Never allow "New File" when user provided a path or link
    canCreate = false;
    if (activeProbe?.canOpen && activeProbe.resolvedPath) {
      canOpen = true;
      openTarget = {
        filePath: activeProbe.resolvedPath,
        grantExternal: activeProbe.scope === 'external',
        lineAnchor: activeProbe.lineAnchor ?? localParsed.lineAnchor,
      };
    }
  } else if (localParsed.kind === 'filename') {
    if (activeProbe) {
      canCreate = activeProbe.canCreate;
      if (activeProbe.canOpen && activeProbe.resolvedPath) {
        canOpen = true;
        openTarget = {
          filePath: activeProbe.resolvedPath,
          grantExternal: false,
          lineAnchor: activeProbe.lineAnchor ?? localParsed.lineAnchor,
        };
      }
    } else if (syncFilenameMatch) {
      if (syncFilenameMatch.existingEntry) {
        canOpen = true;
        canCreate = false;
        openTarget = {
          filePath: syncFilenameMatch.existingEntry.path,
          grantExternal: false,
          lineAnchor: localParsed.lineAnchor,
        };
      } else {
        canOpen = false;
        canCreate = !/[<>:"/\\|?*\x00-\x1f]/.test(syncFilenameMatch.candidateName);
      }
    }
  }

  const clearInput = useCallback(() => {
    setNewFileName('');
    setProbeState(null);
    inputRef.current?.focus();
  }, []);

  const handleTriggerOpen = useCallback(() => {
    if (!openTarget) return;
    const { filePath, grantExternal, lineAnchor } = openTarget;
    setNewFileName('');
    setProbeState(null);
    onOpenFile(filePath, { grantExternal, lineAnchor });
  }, [openTarget, onOpenFile]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onDocDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [ctxMenu]);

  const openFileContextMenu = (e: React.MouseEvent, filePath: string, fileName: string) => {
    if (!onRequestStartChat) return;
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 188;
    const menuHeight = 82;
    const safeX = Math.max(8, Math.min(e.clientX, Math.max(8, window.innerWidth - menuWidth)));
    const safeY = Math.max(8, Math.min(e.clientY, Math.max(8, window.innerHeight - menuHeight)));
    setCtxMenu({ x: safeX, y: safeY, filePath, fileName });
  };

  const filteredEntries = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return workspace.entries;
    return workspace.entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [workspace.entries, filterText]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (canOpen && openTarget) {
      handleTriggerOpen();
      return;
    }
    if (localParsed.kind === 'local_path' && !activeProbe && onProbePath) {
      const targetInput = newFileName;
      const fresh = await onProbePath(targetInput);
      if (!fresh) return;
      if (fresh.canOpen && fresh.resolvedPath) {
        setNewFileName('');
        setProbeState(null);
        onOpenFile(fresh.resolvedPath, {
          grantExternal: fresh.scope === 'external',
          lineAnchor: fresh.lineAnchor ?? localParsed.lineAnchor,
        });
      } else {
        setProbeState({
          forInput: targetInput,
          dirKey,
          result: fresh,
        });
      }
      return;
    }
    if (!canCreate) return;
    const name = newFileName.trim();
    if (!name) return;
    onCreateFile(name, workspace.currentDir);
    setNewFileName('');
    setProbeState(null);
  };

  const handleInputPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData?.getData('text/plain') ?? '';
    if (pasted && isLikelyAddressInput(pasted)) {
      immediateProbeRef.current = true;
    }
  };

  const handleBoxDrop = (e: React.DragEvent) => {
    const dt = e.dataTransfer;
    if (!dt) return;
    let droppedPath = '';
    if (dt.files && dt.files.length > 0) {
      const f = dt.files[0] as File & { path?: string };
      if (typeof f.path === 'string' && f.path.trim()) {
        droppedPath = f.path.trim();
      }
    }
    if (!droppedPath) {
      const uriList = dt.getData('text/uri-list') || '';
      const firstUri = uriList
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith('#'));
      if (firstUri) {
        droppedPath = firstUri;
      }
    }
    if (!droppedPath) {
      const plain = (dt.getData('text/plain') || '').trim();
      if (plain && isLikelyAddressInput(plain)) {
        droppedPath = plain;
      }
    }
    if (droppedPath) {
      e.preventDefault();
      e.stopPropagation();
      immediateProbeRef.current = true;
      setNewFileName(droppedPath);
      inputRef.current?.focus();
    }
  };

  const probeHint = useMemo((): {
    tone: 'ready' | 'external' | 'warn';
    text: string;
    fullTitle?: string;
    enterDirPath?: string;
    switchWorkspacePath?: string;
  } | null => {
    if (localParsed.kind === 'empty') return null;
    if (localParsed.kind === 'web_url') {
      return { tone: 'warn', text: m.home.probeWebUrl };
    }

    if (activeProbe) {
      const lineAnchor = activeProbe.lineAnchor ?? localParsed.lineAnchor;
      const lineSuffix = lineAnchor?.startLine
        ? fmt(m.home.probeLineSuffix, { line: lineAnchor.startLine })
        : '';
      const disp = activeProbe.displayPath ?? localParsed.cleaned;

      if (activeProbe.canOpen && activeProbe.resolvedPath) {
        if (activeProbe.reasonCode === 'existing_same_name_in_dir') {
          return {
            tone: 'ready',
            text: fmt(m.home.probeReadySameName, { path: disp }) + lineSuffix,
            fullTitle: activeProbe.resolvedPath,
          };
        }
        if (activeProbe.scope === 'external') {
          return {
            tone: 'external',
            text: fmt(m.home.probeReadyExternal, { path: disp }) + lineSuffix,
            fullTitle: activeProbe.resolvedPath,
          };
        }
        if (activeProbe.scope === 'artifact') {
          return {
            tone: 'ready',
            text: fmt(m.home.probeReadyArtifact, { path: disp }) + lineSuffix,
            fullTitle: activeProbe.resolvedPath,
          };
        }
        return {
          tone: 'ready',
          text: fmt(m.home.probeReadyWorkspace, { path: disp }) + lineSuffix,
          fullTitle: activeProbe.resolvedPath,
        };
      }

      if (!activeProbe.canCreate) {
        switch (activeProbe.reasonCode) {
          case 'is_directory':
            if (activeProbe.scope === 'workspace' && activeProbe.resolvedPath) {
              return {
                tone: 'ready',
                text: fmt(m.home.probeDirWorkspace, { path: disp }),
                fullTitle: activeProbe.resolvedPath,
                enterDirPath: activeProbe.resolvedPath,
              };
            }
            if (isGlobalSession && activeProbe.resolvedPath) {
              return {
                tone: 'ready',
                text: activeProbe.resolvedPath,
                fullTitle: activeProbe.resolvedPath,
                switchWorkspacePath: activeProbe.resolvedPath,
              };
            }
            return {
              tone: 'warn',
              text: m.home.probeDirExternal,
              fullTitle: activeProbe.resolvedPath ?? undefined,
            };
          case 'not_found':
            return {
              tone: 'warn',
              text: m.home.probeNotFound,
              fullTitle: activeProbe.resolvedPath ?? undefined,
            };
          case 'unsupported_ext':
            return { tone: 'warn', text: m.home.probeUnsupportedExt };
          case 'forbidden_path':
            return { tone: 'warn', text: m.home.probeForbidden };
          case 'unreadable':
            return { tone: 'warn', text: m.home.probeUnreadable };
          case 'web_url_unsupported':
            return { tone: 'warn', text: m.home.probeWebUrl };
          case 'invalid_filename':
            return { tone: 'warn', text: m.home.probeInvalidFilename };
          default:
            return null;
        }
      }
      return null;
    }

    if (localParsed.kind === 'filename' && syncFilenameMatch?.existingEntry) {
      return {
        tone: 'ready',
        text: fmt(m.home.probeReadySameName, { path: syncFilenameMatch.existingEntry.name }),
        fullTitle: syncFilenameMatch.existingEntry.path,
      };
    }

    return null;
  }, [activeProbe, fmt, isGlobalSession, localParsed, m.home, syncFilenameMatch]);

  const relDisplay =
    workspace.relativeDir === '/'
      ? workspace.workspaceName
      : `${workspace.workspaceName}${workspace.relativeDir}`;

  const handleSubmitCustomWs = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customWsInput.trim();
    if (!trimmed || !onSetGlobalWorkspace) return;
    onSetGlobalWorkspace({ workspacePath: trimmed, pinMode: 'keep' });
    setCustomWsInput('');
    setWsMenuOpen(false);
  };

  const globalSubText = isPinnedCurrent
    ? fmt(m.home.globalPinnedSub, { root: workspace.workspaceRoot })
    : isTempGlobalBrowse && pinnedGlobalRoot
      ? fmt(m.home.globalTempSub, {
          root: workspace.workspaceRoot,
          defaultRoot: pinnedGlobalRoot,
        })
      : fmt(m.home.globalFollowSub, { root: workspace.workspaceRoot });

  return (
    <div className="vmark-home-wrap">
      <div className="vmark-toolbar">
        <div className="vmark-toolbar-group" style={{ flex: 1, minWidth: 0 }}>
          {isGlobalSession && onSetGlobalWorkspace ? (
            <div className="vmark-ws-switcher-wrap" ref={wsMenuWrapRef}>
              <button
                type="button"
                className={`vmark-ws-switcher-btn${wsMenuOpen ? ' is-open' : ''}`}
                title={m.home.globalSwitcherTip}
                aria-expanded={wsMenuOpen}
                onClick={() => setWsMenuOpen((v) => !v)}
              >
                {isPinnedCurrent ? (
                  <Pin size={13} className="vmark-ws-pin-icon is-pinned" />
                ) : (
                  <FolderOpen size={13} style={{ opacity: 0.78, flexShrink: 0 }} />
                )}
                <span className="vmark-doc-name" style={{ maxWidth: 160 }}>
                  {workspace.workspaceName}
                </span>
                <span
                  className={`vmark-pill-tag${
                    isPinnedCurrent ? ' is-same-ws' : isTempGlobalBrowse ? ' is-cross-ws' : ''
                  }`}
                >
                  {isPinnedCurrent
                    ? m.home.globalPinnedPill
                    : isTempGlobalBrowse
                      ? fmt(m.home.globalTempBrowsePill, { name: pinnedGlobalName })
                      : m.home.globalFollowPill}
                </span>
                <ChevronDown size={13} style={{ opacity: 0.65, flexShrink: 0 }} />
              </button>

              <button
                type="button"
                className={`vmark-ws-pin-btn${isPinnedCurrent ? ' is-active' : ''}`}
                title={isPinnedCurrent ? m.home.globalUnpinTip : m.home.globalPinCurrentTip}
                aria-label={isPinnedCurrent ? m.home.globalUnpinTip : m.home.globalPinCurrentTip}
                onClick={() => {
                  if (isPinnedCurrent) {
                    onSetGlobalWorkspace({ pinMode: 'unpin' });
                  } else {
                    onSetGlobalWorkspace({
                      workspacePath: workspace.workspaceRoot,
                      pinMode: 'pin',
                    });
                  }
                }}
              >
                <Pin size={12} />
              </button>

              {wsMenuOpen && (
                <div className="vmark-ws-popover" role="dialog">
                  <div className="vmark-ws-mode-bar">
                    <button
                      type="button"
                      className={`vmark-ws-mode-btn${!pinnedGlobalRoot ? ' is-active' : ''}`}
                      onClick={() => {
                        onSetGlobalWorkspace({ pinMode: 'unpin' });
                        setWsMenuOpen(false);
                      }}
                    >
                      <RefreshCw size={11} />
                      <span>{m.home.globalModeFollowBtn}</span>
                    </button>
                    <button
                      type="button"
                      className={`vmark-ws-mode-btn${isPinnedCurrent ? ' is-active' : ''}`}
                      onClick={() => {
                        onSetGlobalWorkspace({
                          workspacePath: workspace.workspaceRoot,
                          pinMode: 'pin',
                        });
                        setWsMenuOpen(false);
                      }}
                    >
                      <Pin size={11} />
                      <span>{m.home.globalModePinCurrentBtn}</span>
                    </button>
                  </div>

                  {knownWorkspaces.length > 0 && (
                    <>
                      <div className="vmark-ws-popover-label">
                        {m.home.globalKnownWorkspacesLabel}
                      </div>
                      <div className="vmark-ws-list">
                        {knownWorkspaces.map((item) => {
                          const isCurrent = isSameDisplayPath(
                            item.path,
                            workspace.workspaceRoot
                          );
                          const isDefaultItem = Boolean(
                            pinnedGlobalRoot && isSameDisplayPath(item.path, pinnedGlobalRoot)
                          );
                          return (
                            <div key={item.path} className="vmark-ws-item-row">
                              <button
                                type="button"
                                className={`vmark-ws-item-btn${isCurrent ? ' is-current' : ''}`}
                                title={item.path}
                                onClick={() => {
                                  onSetGlobalWorkspace({
                                    workspacePath: item.path,
                                    pinMode: 'keep',
                                  });
                                  setWsMenuOpen(false);
                                }}
                              >
                                <span className="vmark-ws-item-check">
                                  {isCurrent ? <Check size={12} /> : <Folder size={12} />}
                                </span>
                                <span className="vmark-ws-item-name">{item.name}</span>
                                {isDefaultItem && (
                                  <span className="vmark-pill-tag is-same-ws">
                                    {m.home.globalDefaultBadge}
                                  </span>
                                )}
                                <span className="vmark-ws-item-tail">
                                  {formatShortPathTail(item.path, 2)}
                                </span>
                              </button>
                              <button
                                type="button"
                                className={`vmark-ws-item-pin${isDefaultItem ? ' is-pinned' : ''}`}
                                title={
                                  isDefaultItem
                                    ? m.home.globalUnpinTip
                                    : fmt(m.home.globalPinItemTip, { name: item.name })
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isDefaultItem) {
                                    onSetGlobalWorkspace({ pinMode: 'unpin' });
                                  } else {
                                    onSetGlobalWorkspace({
                                      workspacePath: item.path,
                                      pinMode: 'pin',
                                    });
                                    setWsMenuOpen(false);
                                  }
                                }}
                              >
                                <Pin size={11} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}

                  <div className="vmark-dropdown-sep" />
                  <form className="vmark-ws-custom-form" onSubmit={handleSubmitCustomWs}>
                    <input
                      type="text"
                      className="vmark-input"
                      placeholder={m.home.globalCustomDirPlaceholder}
                      value={customWsInput}
                      onChange={(e) => setCustomWsInput(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="vmark-btn vmark-btn-primary"
                      disabled={!customWsInput.trim()}
                    >
                      {m.home.globalSwitchDirBtn}
                    </button>
                  </form>
                </div>
              )}
            </div>
          ) : (
            <div className="vmark-home-title" title={workspace.workspaceRoot}>
              <Lock size={13} style={{ opacity: 0.7, flexShrink: 0 }} />
              <span className="vmark-doc-name" style={{ maxWidth: 150 }}>
                {workspace.workspaceName}
              </span>
              <span className="vmark-pill-tag">{m.home.currentWorkspacePill}</span>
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

      <div className="vmark-home">
        <div className="vmark-home-sub" title={workspace.workspaceRoot}>
          {isGlobalSession
            ? globalSubText
            : fmt(m.home.lockedRootPrefix, { root: workspace.workspaceRoot })}
        </div>

        {/* Create New Document OR Open Existing Document by Path / Link */}
        <div className="vmark-create-group">
          <form
            className="vmark-create-box"
            onSubmit={(e) => void handleCreateSubmit(e)}
            onDragOver={(e) => {
              if (e.dataTransfer?.types?.length) {
                e.preventDefault();
              }
            }}
            onDrop={handleBoxDrop}
          >
            <div className={`vmark-input-wrap${newFileName ? ' has-value' : ''}`}>
              <input
                ref={inputRef}
                className="vmark-input"
                placeholder={fmt(m.home.createPlaceholder, { dir: relDisplay })}
                value={newFileName}
                onPaste={handleInputPaste}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  if (
                    Math.abs(nextVal.length - newFileName.length) >= 4 &&
                    isLikelyAddressInput(nextVal)
                  ) {
                    immediateProbeRef.current = true;
                  }
                  setNewFileName(nextVal);
                }}
              />
              {newFileName && (
                <button
                  type="button"
                  className="vmark-input-clear"
                  title={m.home.clearInputTip}
                  aria-label={m.home.clearInputTip}
                  onClick={clearInput}
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <button
              type="submit"
              className={`vmark-btn ${canCreate ? 'vmark-btn-primary' : 'vmark-btn-muted'}`}
              disabled={!canCreate}
            >
              <FilePlus2 size={13} />
              <span>{m.home.createButton}</span>
            </button>
            <button
              type="button"
              className={`vmark-btn ${canOpen ? 'vmark-btn-primary' : 'vmark-btn-muted'}`}
              disabled={!canOpen}
              title={
                canOpen && openTarget ? openTarget.filePath : m.home.openPathDisabledTip
              }
              onClick={handleTriggerOpen}
            >
              <FolderOpen size={13} />
              <span>{m.home.openPathButton}</span>
            </button>
          </form>

          {probeHint && (
            <div
              className="vmark-path-probe-hint"
              data-tone={probeHint.tone}
              title={probeHint.fullTitle}
            >
              <span className="vmark-path-probe-hint-text">{probeHint.text}</span>
              {probeHint.enterDirPath && (
                <button
                  type="button"
                  className="vmark-link-btn"
                  style={{ flexShrink: 0, fontWeight: 600 }}
                  onClick={() => {
                    const targetDir = probeHint.enterDirPath!;
                    setNewFileName('');
                    setProbeState(null);
                    onBrowseDir(targetDir);
                  }}
                >
                  {m.home.probeEnterDirBtn}
                </button>
              )}
              {probeHint.switchWorkspacePath && onSetGlobalWorkspace && (
                <button
                  type="button"
                  className="vmark-link-btn"
                  style={{ flexShrink: 0, fontWeight: 600 }}
                  onClick={() => {
                    const targetWs = probeHint.switchWorkspacePath!;
                    setNewFileName('');
                    setProbeState(null);
                    onSetGlobalWorkspace({ workspacePath: targetWs, pinMode: 'keep' });
                  }}
                >
                  {m.home.globalSwitchDirBtn} →
                </button>
              )}
            </div>
          )}
        </div>

        {/* Session Artifacts (`brain/<conversation-id>/*.md`) Direct Mount Section */}
        {sessionArtifacts.length > 0 && (
          <div className="vmark-home-section">
            <div className="vmark-section-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Sparkles size={12} />
                <span>{m.home.sessionArtifactsHeading}</span>
              </span>
            </div>
            <div className="vmark-recent-list">
              {sessionArtifacts.map((art) => (
                <button
                  key={art.path}
                  type="button"
                  className="vmark-recent-chip"
                  title={fmt(m.home.sessionArtifactTip, { path: art.path })}
                  onClick={() => onOpenFile(art.path)}
                  onContextMenu={(e) => openFileContextMenu(e, art.path, art.name)}
                >
                  ✦ {art.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Granted External / Clicked Link Return Section */}
        {(lastHostFile || externalRecentFiles.length > 0) && (
          <div className="vmark-home-section">
            <div className="vmark-section-head vmark-section-head-explain">
              <span className="vmark-section-head-title">
                <ExternalLink size={12} />
                <span>{m.home.externalGrantedHeading}</span>
              </span>
              <span className="vmark-section-inline-note">{m.home.externalGrantedNote}</span>
            </div>
            <div className="vmark-recent-list">
              {lastHostFile && (
                <button
                  type="button"
                  className="vmark-recent-chip"
                  title={m.home.reopenHostFileTitle}
                  onClick={() => onReopenHostFile(lastHostFile)}
                >
                  🔗 {lastHostFile.name}
                </button>
              )}
              {externalRecentFiles.slice(0, 4).map((f) => {
                const shortLabel = formatShortPathTail(f, 2);
                const baseName = f.split(/[\\/]/).pop() || shortLabel;
                return (
                  <button
                    key={f}
                    type="button"
                    className="vmark-recent-chip"
                    title={fmt(m.home.externalPathTitle, { path: f })}
                    onClick={() => onOpenFile(f)}
                    onContextMenu={(e) => openFileContextMenu(e, f, baseName)}
                  >
                    🔗 {shortLabel}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Recent Files Within Locked Workspace */}
        {recentFiles.length > 0 && (
          <div className="vmark-home-section">
            <div className="vmark-section-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Clock size={12} />
                <span>{m.home.recentHeading}</span>
              </span>
            </div>
            <div className="vmark-recent-list">
              {recentFiles.slice(0, 6).map((f) => {
                const rel = formatWorkspaceRelativePath(f, workspace.workspaceRoot);
                const baseName = f.split(/[\\/]/).pop() || rel;
                return (
                  <button
                    key={f}
                    type="button"
                    className="vmark-recent-chip"
                    title={f}
                    onClick={() => onOpenFile(f)}
                    onContextMenu={(e) => openFileContextMenu(e, f, baseName)}
                  >
                    {rel}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Workspace-Scoped Directory Browser */}
        <div className="vmark-dir-browser">
          <div className="vmark-dir-bar">
            <div className="vmark-dir-crumb" title={workspace.currentDir}>
              {workspace.parentDir !== null && (
                <button
                  type="button"
                  className="vmark-btn"
                  title={fmt(m.home.parentDirTitle, { dir: workspace.parentDir })}
                  onClick={() => onBrowseDir(workspace.parentDir!)}
                >
                  <ArrowUp size={12} />
                </button>
              )}
              <span className="vmark-dir-path">{relDisplay}</span>
            </div>
            <div className="vmark-search-wrap">
              <Search size={12} />
              <input
                className="vmark-search-input"
                placeholder={m.home.filterPlaceholder}
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
              />
            </div>
          </div>

          <div className="vmark-entry-list">
            {filteredEntries.length === 0 ? (
              <div className="vmark-empty-dir">{m.home.emptyDirHint}</div>
            ) : (
              filteredEntries.map((entry) => (
                <div
                  key={entry.path}
                  role="button"
                  tabIndex={0}
                  className="vmark-entry-row"
                  onClick={() => {
                    if (entry.kind === 'directory') {
                      onBrowseDir(entry.path);
                    } else {
                      onOpenFile(entry.path);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (entry.kind === 'directory') {
                        onBrowseDir(entry.path);
                      } else {
                        onOpenFile(entry.path);
                      }
                    }
                  }}
                  onContextMenu={
                    entry.kind === 'file'
                      ? (e) => openFileContextMenu(e, entry.path, entry.name)
                      : undefined
                  }
                >
                  <span className="vmark-entry-left">
                    {entry.kind === 'directory' ? (
                      <Folder size={14} className="vmark-icon-folder" />
                    ) : (
                      <FileText size={14} className="vmark-icon-file" />
                    )}
                    <span className="vmark-entry-name">{entry.name}</span>
                  </span>
                  <span className="vmark-entry-right" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {entry.kind === 'file' && onRequestStartChat && (
                      <button
                        type="button"
                        className="vmark-entry-chat-btn"
                        title={fmt(m.startChat.rowQuickStartTip, { name: entry.name })}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRequestStartChat(entry.path, entry.name);
                        }}
                      >
                        <MessageSquarePlus size={12} />
                      </button>
                    )}
                    {entry.kind === 'directory' ? (
                      <ChevronRight size={13} />
                    ) : entry.size !== undefined ? (
                      <span>
                        {entry.size < 1024
                          ? `${entry.size} B`
                          : `${Math.round(entry.size / 1024)} KB`}
                      </span>
                    ) : null}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {ctxMenu && onRequestStartChat && (
        <div
          ref={ctxMenuRef}
          className="vmark-dropdown"
          role="menu"
          style={{
            position: 'fixed',
            top: ctxMenu.y,
            left: ctxMenu.x,
            right: 'auto',
            minWidth: 176,
            zIndex: 120,
          }}
        >
          <button
            type="button"
            className="vmark-dropdown-item"
            onClick={() => {
              const { filePath, fileName } = ctxMenu;
              setCtxMenu(null);
              onRequestStartChat(filePath, fileName);
            }}
          >
            <MessageSquarePlus size={13} />
            <span>{m.startChat.contextMenuStartChat}</span>
          </button>
          <div className="vmark-dropdown-sep" />
          <button
            type="button"
            className="vmark-dropdown-item"
            onClick={() => {
              const { filePath } = ctxMenu;
              setCtxMenu(null);
              onOpenFile(filePath);
            }}
          >
            <FileText size={13} />
            <span>{m.startChat.contextMenuOpenFile}</span>
          </button>
        </div>
      )}
    </div>
  );
};
