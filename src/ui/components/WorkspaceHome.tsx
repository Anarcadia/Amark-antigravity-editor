import React, { useMemo, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Clock,
  FilePlus2,
  FileText,
  Folder,
  Lock,
  Search,
  Wifi,
  Link2,
} from 'lucide-react';
import type { TransportKind, WorkspaceState } from '../../shared/protocol.js';

interface WorkspaceHomeProps {
  workspace: WorkspaceState;
  recentFiles: string[];
  transportKind: TransportKind;
  onBrowseDir: (dirPath?: string) => void;
  onOpenFile: (filePath: string) => void;
  onCreateFile: (fileName: string, dirPath?: string) => void;
}

export const WorkspaceHome: React.FC<WorkspaceHomeProps> = ({
  workspace,
  recentFiles,
  transportKind,
  onBrowseDir,
  onOpenFile,
  onCreateFile,
}) => {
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
    <div className="vmark-home">
      {/* Locked Session Workspace Header */}
      <div className="vmark-home-header">
        <div style={{ minWidth: 0 }}>
          <div className="vmark-home-title">
            <Lock size={13} style={{ opacity: 0.7 }} />
            <span>{workspace.workspaceName}</span>
            <span className="vmark-pill-tag">当前会话工作区</span>
          </div>
          <div className="vmark-home-sub" title={workspace.workspaceRoot}>
            {workspace.workspaceRoot}
          </div>
        </div>
        <span
          className="vmark-badge"
          title={`同步通道：${transportKind === 'ws' ? '强化同步 (WebSocket)' : transportKind === 'rpc' ? '兜底同步 (RPC)' : '握手中'}`}
        >
          {transportKind === 'ws' ? <Wifi size={11} /> : <Link2 size={11} />}
          <span>{transportKind === 'ws' ? '强化同步' : transportKind === 'rpc' ? '兜底同步' : '握手中'}</span>
        </span>
      </div>

      {/* Create New Document Inside Current Subdirectory */}
      <form className="vmark-create-box" onSubmit={handleCreateSubmit}>
        <input
          className="vmark-input"
          placeholder={`在 ${relDisplay}/ 下新建文档，如 笔记.md`}
          value={newFileName}
          onChange={(e) => setNewFileName(e.target.value)}
        />
        <button type="submit" className="vmark-btn vmark-btn-primary" disabled={!newFileName.trim()}>
          <FilePlus2 size={13} />
          <span>新建文档</span>
        </button>
      </form>

      {/* Recent Files Within Locked Workspace */}
      {recentFiles.length > 0 && (
        <div className="vmark-home-section">
          <div className="vmark-section-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Clock size={12} />
              <span>本工作区最近打开</span>
            </span>
          </div>
          <div className="vmark-recent-list">
            {recentFiles.slice(0, 6).map((f) => {
              const rel = f.startsWith(workspace.workspaceRoot + '/')
                ? f.slice(workspace.workspaceRoot.length + 1)
                : f.split('/').slice(-2).join('/');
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
                title={`返回上一级 (${workspace.parentDir})`}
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
              placeholder="筛选文件名..."
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </div>
        </div>

        <div className="vmark-entry-list">
          {filteredEntries.length === 0 ? (
            <div className="vmark-empty-dir">
              当前目录暂无匹配的 Markdown 文档或子文件夹，可在上方输入文件名直接新建。
            </div>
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
                      {entry.size < 1024 ? `${entry.size} B` : `${Math.round(entry.size / 1024)} KB`}
                    </span>
                  ) : null}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
