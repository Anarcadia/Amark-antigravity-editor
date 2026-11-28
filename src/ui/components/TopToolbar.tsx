import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CopyPlus,
  FileText,
  FolderOpen,
  MoreHorizontal,
  Sparkles,
} from 'lucide-react';
import type { EditorMode, TransportKind } from '../../shared/protocol.js';

interface TopToolbarProps {
  title: string;
  filePath: string | null;
  revision: string;
  dirty: boolean;
  saving: boolean;
  mode: EditorMode;
  transportKind: TransportKind;
  onModeChange: (mode: EditorMode) => void;
  onFormatCjk: () => void;
  onBackToWorkspace: () => void;
  onSaveCopy: (targetPath: string) => void;
}

export const TopToolbar: React.FC<TopToolbarProps> = ({
  title,
  filePath,
  revision,
  dirty,
  saving,
  mode,
  transportKind,
  onModeChange,
  onFormatCjk,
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
        <div className="vmark-toolbar-group" style={{ flex: 1 }}>
          <button
            type="button"
            className="vmark-btn"
            title="返回工作区与目录"
            onClick={onBackToWorkspace}
          >
            <ArrowLeft size={13} />
            <span>目录</span>
          </button>

          <div className="vmark-doc-title" title={filePath ?? title}>
            <FileText size={13} />
            <span className="vmark-doc-name">{title}</span>
          </div>

          <span className="vmark-autosave-pill" title={`原文件自动实时保存 · ${revision}`}>
            <span className={`vmark-dot ${dirty || saving ? 'dirty' : 'clean'}`} />
            <span>{statusLabel}</span>
          </span>
        </div>

        <div className="vmark-toolbar-group">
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
              title="更多操作（CJK 排版、另存为副本、切换工作区）"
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
                    onFormatCjk();
                  }}
                >
                  <Sparkles size={13} />
                  <span>CJK 全文排版</span>
                  <span className="vmark-dropdown-kbd">⌥⇧F</span>
                </button>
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
                  <span>切换工作区 / 打开文档</span>
                </button>
                <div className="vmark-dropdown-sep" />
                <div className="vmark-dropdown-meta">
                  通道：{transportKind === 'ws' ? '⚡ Live WS' : '🔗 Native RPC'} · {revision}
                </div>
              </div>
            )}
          </div>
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
