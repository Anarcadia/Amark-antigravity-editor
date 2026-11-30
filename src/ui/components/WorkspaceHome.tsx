import React, { useMemo, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Clock,
  ExternalLink,
  FilePlus2,
  FileText,
  Folder,
  Lock,
  Search,
  Sparkles,
} from 'lucide-react';
import type {
  DirectoryEntry,
  HostFileDescriptor,
  TransportKind,
  WorkspaceState,
} from '../../shared/protocol.js';
import {
  formatShortPathTail,
  formatWorkspaceRelativePath,
} from '../../shared/displayPaths.js';
import { HeaderRightCluster } from './HeaderRightCluster.js';
import { useI18n } from '../i18n.js';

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
  onOpenFile: (filePath: string) => void;
  onReopenHostFile: (hostFile: HostFileDescriptor) => void;
  onCreateFile: (fileName: string, dirPath?: string) => void;
}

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
  onOpenFile,
  onReopenHostFile,
  onCreateFile,
}) => {
  const { m, fmt } = useI18n();
  const [newFileName, setNewFileName] = useState('');
  const [filterText, setFilterText] = useState('');

  const filteredEntries = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return workspace.entries;
    return workspace.entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [workspace.entries, filterText]);

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFileName.trim();
    if (!name) return;
    onCreateFile(name, workspace.currentDir);
    setNewFileName('');
  };

  const relDisplay =
    workspace.relativeDir === '/'
      ? workspace.workspaceName
      : `${workspace.workspaceName}${workspace.relativeDir}`;

  return (
    <div className="vmark-home-wrap">
      <div className="vmark-toolbar">
        <div className="vmark-toolbar-group" style={{ flex: 1, minWidth: 0 }}>
          <div className="vmark-home-title" title={workspace.workspaceRoot}>
            <Lock size={13} style={{ opacity: 0.7, flexShrink: 0 }} />
            <span className="vmark-doc-name" style={{ maxWidth: 150 }}>
              {workspace.workspaceName}
            </span>
            <span className="vmark-pill-tag">{m.home.currentWorkspacePill}</span>
          </div>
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
          {fmt(m.home.lockedRootPrefix, { root: workspace.workspaceRoot })}
        </div>

        {/* Create New Document Inside Current Subdirectory */}
        <form className="vmark-create-box" onSubmit={handleCreateSubmit}>
          <input
            className="vmark-input"
            placeholder={fmt(m.home.createPlaceholder, { dir: relDisplay })}
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
          />
          <button
            type="submit"
            className="vmark-btn vmark-btn-primary"
            disabled={!newFileName.trim()}
          >
            <FilePlus2 size={13} />
            <span>{m.home.createButton}</span>
          </button>
        </form>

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
            <div className="vmark-section-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ExternalLink size={12} />
                <span>{m.home.externalGrantedHeading}</span>
              </span>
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
                return (
                  <button
                    key={f}
                    type="button"
                    className="vmark-recent-chip"
                    title={fmt(m.home.externalPathTitle, { path: f })}
                    onClick={() => onOpenFile(f)}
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
                return (
                  <button
                    key={f}
                    type="button"
                    className="vmark-recent-chip"
                    title={f}
                    onClick={() => onOpenFile(f)}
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
                <button
                  key={entry.path}
                  type="button"
                  className="vmark-entry-row"
                  onClick={() => {
                    if (entry.kind === 'directory') {
                      onBrowseDir(entry.path);
                    } else {
                      onOpenFile(entry.path);
                    }
                  }}
                >
                  <span className="vmark-entry-left">
                    {entry.kind === 'directory' ? (
                      <Folder size={14} className="vmark-icon-folder" />
                    ) : (
                      <FileText size={14} className="vmark-icon-file" />
                    )}
                    <span className="vmark-entry-name">{entry.name}</span>
                  </span>
                  <span className="vmark-entry-right">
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
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
