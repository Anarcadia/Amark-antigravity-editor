import React, { useMemo, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Clock,
  FilePlus2,
  FileText,
  Folder,
  FolderKanban,
  Search,
  Wifi,
  Link2,
} from 'lucide-react';
import type { TransportKind, WorkspaceState } from '../../shared/protocol.js';

interface WorkspaceHomeProps {
  workspace: WorkspaceState;
  recentFiles: string[];
  transportKind: TransportKind;
  onBrowseDir: (dirPath?: string, setAsWorkspace?: boolean) => void;
  onOpenFile: (filePath: string) => void;
  onCreateFile: (fileName: string, dirPath?: string) => void;
}

function baseName(p: string): string {
  const parts = p.split('/').filter(Boolean);
  return parts[parts.length - 1] || p;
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
  const [customDirOpen, setCustomDirOpen] = useState(false);
  const [customDirInput, setCustomDirInput] = useState('');

  const filteredEntries = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return workspace.entries;
    return workspace.entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [workspace.entries, filterText]);

  const currentFolderName = baseName(workspace.currentDir);
  const isHostWorkspace = workspace.hostWorkspaces.includes(workspace.activeWorkspace);

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFileName.trim();
    if (!name) return;
    onCreateFile(name, workspace.currentDir);
    setNewFileName('');
  };

  const handleCustomDirSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const dir = customDirInput.trim();
    if (!dir) return;
    onBrowseDir(dir, true);
    setCustomDirInput('');
    setCustomDirOpen(false);
  };

  return (
    <div className="vmark-home">
      <div className="vmark-home-header">
        <div>
          <div className="vmark-home-title">
            <FolderKanban size={16} />
            <span>Amark 工作区</span>
            {isHostWorkspace && <span className="vmark-pill-tag">当前 Antigravity 工作区</span>}
          </div>
          <div className="vmark-home-sub" title={workspace.activeWorkspace}>
            {workspace.activeWorkspace}
          </div>
        </div>
        <span className="vmark-badge" title={`同步通道：${transportKind}`}>
          {transportKind === 'ws' ? <Wifi size={11} /> : <Link2 size={11} />}
          <span>{transportKind === 'ws' ? 'Live WS' : transportKind === 'rpc' ? 'RPC' : '...'}</span>
        </span>
      </div>

      {/* Workspace Quick Switcher */}
      <div className="vmark-home-section">
        <div className="vmark-section-head">
          <span>切换工作区</span>
          <button
            type="button"
            className="vmark-link-btn"
            onClick={() => setCustomDirOpen((v) => !v)}
          >
            {customDirOpen ? '收起路径输入' : '输入其他目录…'}
          </button>
        </div>

        <div className="vmark-recent-list">
          {workspace.suggestedWorkspaces.map((wsPath) => {
            const active = wsPath === workspace.activeWorkspace;
            const isHost = workspace.hostWorkspaces.includes(wsPath);
            return (
              <button
                key={wsPath}
                type="button"
                className={`vmark-ws-chip ${active ? 'active' : ''}`}
                title={wsPath}
                onClick={() => onBrowseDir(wsPath, true)}
              >
                <span>{baseName(wsPath)}</span>
                {isHost && <span className="vmark-ws-host-dot" title="Antigravity 宿主工作区" />}
              </button>
            );
          })}
        </div>

        {customDirOpen && (
          <form className="vmark-file-input-row" style={{ marginTop: 6 }} onSubmit={handleCustomDirSubmit}>
            <input
              className="vmark-input"
              placeholder="输入本地工作区绝对路径，如 /Users/.../Writing"
              value={customDirInput}
              onChange={(e) => setCustomDirInput(e.target.value)}
            />
            <button type="submit" className="vmark-btn vmark-btn-primary">
              切换
            </button>
          </form>
        )}
      </div>

      {/* New Document in Current Directory */}
      <form className="vmark-create-box" onSubmit={handleCreateSubmit}>
        <input
          className="vmark-input"
          placeholder={`在 ${currentFolderName}/ 下新建文档，如 笔记.md（自动实时保存）`}
          value={newFileName}
          onChange={(e) => setNewFileName(e.target.value)}
        />
        <button type="submit" className="vmark-btn vmark-btn-primary" disabled={!newFileName.trim()}>
          <FilePlus2 size={13} />
          <span>新建文档</span>
        </button>
      </form>

      {/* Recent Files */}
      {recentFiles.length > 0 && (
        <div className="vmark-home-section">
          <div className="vmark-section-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Clock size={12} />
              <span>最近打开</span>
            </span>
          </div>
          <div className="vmark-recent-list">
            {recentFiles.slice(0, 6).map((f) => (
              <button
                key={f}
                type="button"
                className="vmark-recent-chip"
                title={f}
                onClick={() => onOpenFile(f)}
              >
                {f.split('/').slice(-2).join('/')}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Directory Browser */}
      <div className="vmark-dir-browser">
        <div className="vmark-dir-bar">
          <div className="vmark-dir-crumb" title={workspace.currentDir}>
            {workspace.parentDir && (
              <button
                type="button"
                className="vmark-btn"
                title={`返回上级 (${workspace.parentDir})`}
                onClick={() => onBrowseDir(workspace.parentDir!, false)}
              >
                <ArrowUp size={12} />
              </button>
            )}
            <span className="vmark-dir-path">{workspace.currentDir}</span>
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
              当前目录暂无匹配的 Markdown 文档或子文件夹，可在上方直接输入文件名新建。
            </div>
          ) : (
            filteredEntries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                className="vmark-entry-row"
                onClick={() => {
                  if (entry.kind === 'directory') {
                    onBrowseDir(entry.path, false);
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
                    <span>{entry.size < 1024 ? `${entry.size} B` : `${Math.round(entry.size / 1024)} KB`}</span>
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
