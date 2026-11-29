import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CopyPlus,
  FileText,
  FolderOpen,
  MoreHorizontal,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type { EditorMode, TransportKind } from '../../shared/protocol.js';
import { getShortcutLabels } from '../../shared/displayPaths.js';
import { HeaderRightCluster } from './HeaderRightCluster.js';

interface TopToolbarProps {
  title: string;
  filePath: string | null;
  isExternalPath?: boolean;
  revision: string;
  dirty: boolean;
  saving: boolean;
  mode: EditorMode;
  transportKind: TransportKind;
  canRollbackCjk: boolean;
  settingsOpen: boolean;
  hasUpdate?: boolean;
  latestVersion?: string | null;
  onToggleSettings: () => void;
  onModeChange: (mode: EditorMode) => void;
  onOptimizeCjk: () => void;
  onRollbackCjk: () => void;
  onBackToWorkspace: () => void;
  onSaveCopy: (targetPath: string) => void;
}

export const TopToolbar: React.FC<TopToolbarProps> = ({
  title,
  filePath,
  isExternalPath = false,
  revision,
  dirty,
  saving,
  mode,
  transportKind,
  canRollbackCjk,
  settingsOpen,
  hasUpdate = false,
  latestVersion = null,
  onToggleSettings,
  onModeChange,
  onOptimizeCjk,
  onRollbackCjk,
  onBackToWorkspace,
  onSaveCopy,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyBarOpen, setCopyBarOpen] = useState(false);
  const [copyInput, setCopyInput] = useState('');
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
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

  const statusLabel = dirty || saving ? '自动保存中…' : '已实时保存';

  return (
    <>
      <div className="vmark-toolbar">
        <div className="vmark-toolbar-group" style={{ flex: 1, minWidth: 0 }}>
          <button
            type="button"
            className="vmark-btn"
            title="返回工作区与目录"
            onClick={onBackToWorkspace}
          >
            <ArrowLeft size={13} />
            <span>目录</span>
          </button>

          <div
            className="vmark-doc-title"
            title={`${filePath ?? title} · ${statusLabel} (${revision})`}
          >
            <FileText size={13} style={{ flexShrink: 0 }} />
            <span className="vmark-doc-name">{title}</span>
            {isExternalPath && (
              <span
                className="vmark-pill-tag"
                title={
                  filePath
                    ? `跨工作区单篇特许挂载：${filePath}（主工作区根路径保持锁定不变）`
                    : '跨工作区文件视图（主工作区根路径保持锁定不变）'
                }
              >
                外部路径
              </span>
            )}
            <span className={`vmark-dot ${dirty || saving ? 'dirty' : 'clean'}`} />
          </div>
        </div>

        <div className="vmark-toolbar-group" style={{ flexShrink: 0 }}>
          <div className="vmark-segmented" role="tablist" aria-label="编辑模式">
            <button
              type="button"
              className={mode === 'wysiwyg' ? 'active' : ''}
              onClick={() => onModeChange('wysiwyg')}
            >
              预览编辑
            </button>
            <button
              type="button"
              className={mode === 'source' ? 'active' : ''}
              onClick={() => onModeChange('source')}
            >
              源码
            </button>
          </div>

          <div className="vmark-menu-wrap" ref={menuRef}>
            <button
              type="button"
              className="vmark-btn"
              title="更多操作（CJK排版优化、另存为副本、返回目录）"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <MoreHorizontal size={14} />
            </button>

            {menuOpen && (
              <div className="vmark-dropdown">
                <button
                  type="button"
                  className="vmark-dropdown-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onOptimizeCjk();
                  }}
                >
                  <Sparkles size={13} />
                  <span>CJK排版优化</span>
                  <span className="vmark-dropdown-kbd">{getShortcutLabels().cjkFormat}</span>
                </button>
                <button
                  type="button"
                  className="vmark-dropdown-item"
                  disabled={!canRollbackCjk}
                  title={
                    canRollbackCjk
                      ? '将全文还原到刚执行的 CJK排版优化 之前'
                      : '仅在刚点击 CJK排版优化 且之后未对正文做任何修改时可回滚'
                  }
                  onClick={() => {
                    if (!canRollbackCjk) return;
                    setMenuOpen(false);
                    onRollbackCjk();
                  }}
                >
                  <RotateCcw size={13} />
                  <span>回滚上次排版优化</span>
                </button>
                <div className="vmark-dropdown-sep" />
                <button type="button" className="vmark-dropdown-item" onClick={handleOpenSaveCopy}>
                  <CopyPlus size={13} />
                  <span>另存为副本…</span>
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
                  <span>返回目录 / 打开文档</span>
                </button>
                <div className="vmark-dropdown-sep" />
                <div className="vmark-dropdown-meta">
                  {statusLabel} · {revision}
                </div>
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
              placeholder="输入副本文件名（同目录）或完整绝对路径..."
              value={copyInput}
              onChange={(e) => setCopyInput(e.target.value)}
            />
            <button type="submit" className="vmark-btn vmark-btn-primary">
              创建副本
            </button>
            <button
              type="button"
              className="vmark-btn"
              onClick={() => setCopyBarOpen(false)}
            >
              取消
            </button>
          </form>
        </div>
      )}
    </>
  );
};
