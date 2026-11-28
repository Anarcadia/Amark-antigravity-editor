import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyDocumentTheme,
  applyHostStyleVariables,
  type App,
} from '@modelcontextprotocol/ext-apps';
import { joinFrontmatter, splitFrontmatter } from '../shared/frontmatter.js';
import { formatCjkFull } from '../shared/cjkTransform.js';
import type {
  BootConfig,
  DocumentSnapshot,
  EditorMode,
  SelectionInfo,
  TransportKind,
} from '../shared/protocol.js';
import { AdaptiveEditorTransport } from './transport.js';
import { TopToolbar } from './components/TopToolbar.js';
import { WorkspaceHome } from './components/WorkspaceHome.js';
import { FrontmatterBar } from './components/FrontmatterBar.js';
import { ReviewBanner } from './components/ReviewBanner.js';
import { WysiwygCanvas } from './components/WysiwygCanvas.js';
import { SourceCanvas } from './components/SourceCanvas.js';

interface AppRootProps {
  mcpApp: App;
  bootConfig: BootConfig;
  initialSnapshot?: DocumentSnapshot | null;
}

export const AppRoot: React.FC<AppRootProps> = ({
  mcpApp,
  bootConfig,
  initialSnapshot = null,
}) => {
  const [snapshot, setSnapshot] = useState<DocumentSnapshot | null>(initialSnapshot);
  const [localContent, setLocalContent] = useState<string>(initialSnapshot?.content ?? '');
  const [mode, setMode] = useState<EditorMode>('wysiwyg');
  const [transportKind, setTransportKind] = useState<TransportKind>('connecting');
  const [selection, setSelection] = useState<SelectionInfo | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [caps, setCaps] = useState<{ canMessage: boolean; canContext: boolean }>({
    canMessage: false,
    canContext: false,
  });

  const transportRef = useRef<AdaptiveEditorTransport | null>(null);
  const snapshotRef = useRef<DocumentSnapshot | null>(snapshot);
  snapshotRef.current = snapshot;

  const applyServerSnapshot = useCallback((next: DocumentSnapshot) => {
    setSnapshot(next);
    setLocalContent(next.content);
    setErrorBanner(null);
  }, []);

  useEffect(() => {
    const syncHostContext = () => {
      const ctx = mcpApp.getHostContext();
      if (ctx?.theme) {
        applyDocumentTheme(ctx.theme);
        document.documentElement.dataset.theme = ctx.theme;
      }
      if (ctx?.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
      const hostCaps = mcpApp.getHostCapabilities();
      setCaps({
        canMessage: Boolean(hostCaps?.message),
        canContext: Boolean(hostCaps?.updateModelContext),
      });
    };

    syncHostContext();

    const onCtxChanged = () => syncHostContext();
    const onToolResult = (result: { structuredContent?: Record<string, unknown> }) => {
      const sc = result.structuredContent as
        | (DocumentSnapshot & { deferredContent?: boolean })
        | undefined;
      if (sc && sc.workspace) {
        if (sc.sessionId) {
          transportRef.current?.bindSession(sc.sessionId);
        }
        if (sc.deferredContent) {
          void transportRef.current?.fetchStateViaRpc(sc.filePath ?? undefined);
        } else {
          applyServerSnapshot(sc);
        }
      }
    };

    mcpApp.addEventListener('hostcontextchanged', onCtxChanged);
    mcpApp.addEventListener('toolresult', onToolResult as never);

    const transport = new AdaptiveEditorTransport(
      mcpApp,
      bootConfig,
      initialSnapshot?.sessionId,
      {
        onSnapshot: applyServerSnapshot,
        onTransportKind: setTransportKind,
        onError: setErrorBanner,
      }
    );
    transportRef.current = transport;
    void transport.start();

    return () => {
      mcpApp.removeEventListener('hostcontextchanged', onCtxChanged);
      mcpApp.removeEventListener('toolresult', onToolResult as never);
      transport.destroy();
      transportRef.current = null;
    };
  }, [mcpApp, bootConfig, applyServerSnapshot]);

  // Keyboard shortcuts: Cmd/Ctrl+S immediate flush, Alt+Shift+F full VMark CJK format
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const cur = snapshotRef.current;
      if (!cur?.hasActiveDocument || !cur.docId) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void transportRef.current?.save(cur.docId);
        return;
      }

      if (e.altKey && e.shiftKey && e.code === 'KeyF') {
        e.preventDefault();
        const formatted = formatCjkFull(cur.content);
        if (formatted !== cur.content) {
          setLocalContent(formatted);
          transportRef.current?.scheduleSync({
            docId: cur.docId,
            content: formatted,
            expectedRevision: cur.revision,
          });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const fmSplit = useMemo(() => splitFrontmatter(localContent), [localContent]);

  const handleFullContentUpdate = useCallback((nextContent: string) => {
    setLocalContent(nextContent);
    const cur = snapshotRef.current;
    if (!cur || !cur.hasActiveDocument || !cur.docId) return;
    transportRef.current?.scheduleSync({
      docId: cur.docId,
      content: nextContent,
      expectedRevision: cur.revision,
    });
  }, []);

  const handleBodyChange = useCallback(
    (nextBody: string) => {
      const nextContent = joinFrontmatter(fmSplit.frontmatter, nextBody, fmSplit.eol, fmSplit.bom);
      handleFullContentUpdate(nextContent);
    },
    [fmSplit, handleFullContentUpdate]
  );

  const handleFrontmatterChange = useCallback(
    (nextYaml: string) => {
      const nextContent = joinFrontmatter(nextYaml, fmSplit.body, fmSplit.eol, fmSplit.bom);
      handleFullContentUpdate(nextContent);
    },
    [fmSplit, handleFullContentUpdate]
  );

  const handleSelectionChange = useCallback(
    (sel: SelectionInfo) => {
      setSelection(sel);
      const cur = snapshotRef.current;
      if (cur && cur.hasActiveDocument && cur.docId) {
        transportRef.current?.scheduleSync({
          docId: cur.docId,
          content: localContent,
          expectedRevision: cur.revision,
          selection: sel,
        });
      }
      if (caps.canContext) {
        if (!sel.isEmpty && sel.text) {
          const label = cur?.filePath ?? cur?.title ?? '当前文档';
          const ctxText = `📄 Amark 选区 · ${label} (L${sel.fromLine}-L${sel.toLine}, ${cur?.revision ?? 'rev-1'})\n\n${sel.text}`;
          void mcpApp
            .updateModelContext({ content: [{ type: 'text', text: ctxText }] })
            .catch(() => undefined);
        } else {
          void mcpApp.updateModelContext({ content: [] }).catch(() => undefined);
        }
      }
    },
    [caps.canContext, localContent, mcpApp]
  );

  const handleQuickAiAction = useCallback(
    (promptPrefix: string, selectedText: string) => {
      if (!caps.canMessage) return;
      const cur = snapshotRef.current;
      const docLabel = cur?.filePath ?? cur?.title ?? '当前文档';
      const msg = `${promptPrefix}（文档：${docLabel}，版本：${cur?.revision ?? 'rev-1'}）：\n\n> ${selectedText.replace(/\n/g, '\n> ')}`;
      void mcpApp
        .sendMessage({ role: 'user', content: [{ type: 'text', text: msg }] })
        .catch((err) => setErrorBanner(err instanceof Error ? err.message : String(err)));
    },
    [caps.canMessage, mcpApp]
  );

  const handleFormatCjk = useCallback(() => {
    const formatted = formatCjkFull(localContent);
    if (formatted !== localContent) {
      handleFullContentUpdate(formatted);
    }
  }, [localContent, handleFullContentUpdate]);

  const handleBackToWorkspace = useCallback(() => {
    setSelection(null);
    if (caps.canContext) {
      void mcpApp.updateModelContext({ content: [] }).catch(() => undefined);
    }
    void transportRef.current?.closeToWorkspace();
  }, [caps.canContext, mcpApp]);

  if (!snapshot) {
    return (
      <div className="vmark-shell">
        <div className="vmark-loading">正在连接 Amark 工作区...</div>
      </div>
    );
  }

  if (!snapshot.hasActiveDocument) {
    return (
      <div className="vmark-shell">
        {errorBanner && <div className="vmark-alert-warn">⚠️ {errorBanner}</div>}
        <WorkspaceHome
          workspace={snapshot.workspace}
          recentFiles={snapshot.recentFiles}
          transportKind={transportKind}
          onBrowseDir={(dirPath) => void transportRef.current?.browseDir(dirPath)}
          onOpenFile={(filePath) => void transportRef.current?.openFile(filePath)}
          onCreateFile={(fileName, dirPath) =>
            void transportRef.current?.createFile(fileName, dirPath)
          }
        />
      </div>
    );
  }

  return (
    <div className="vmark-shell">
      <TopToolbar
        title={snapshot.title}
        filePath={snapshot.filePath}
        revision={snapshot.revision}
        dirty={snapshot.dirty}
        saving={snapshot.saving}
        mode={mode}
        transportKind={transportKind}
        onModeChange={setMode}
        onFormatCjk={handleFormatCjk}
        onBackToWorkspace={handleBackToWorkspace}
        onSaveCopy={(targetPath) => void transportRef.current?.saveCopy(snapshot.docId, targetPath)}
      />

      {errorBanner && <div className="vmark-alert-warn">⚠️ {errorBanner}</div>}
      {snapshot.externalModified && (
        <div className="vmark-alert-warn">
          ⚠️ 磁盘原文件已被外部修改，当前保留你的编辑缓冲区。
        </div>
      )}

      {snapshot.pendingProposal && (
        <ReviewBanner
          currentContent={localContent}
          proposal={snapshot.pendingProposal}
          onAccept={() => void transportRef.current?.reviewProposal(snapshot.docId, 'accept')}
          onReject={() => void transportRef.current?.reviewProposal(snapshot.docId, 'reject')}
        />
      )}

      {mode === 'wysiwyg' && (
        <FrontmatterBar frontmatter={fmSplit.frontmatter} onChange={handleFrontmatterChange} />
      )}

      <div className="vmark-editor-stage">
        {mode === 'wysiwyg' ? (
          <WysiwygCanvas
            docId={snapshot.docId}
            bodyMarkdown={fmSplit.body}
            canSendMessage={caps.canMessage}
            onBodyChange={handleBodyChange}
            onSelectionChange={handleSelectionChange}
            onQuickAiAction={handleQuickAiAction}
          />
        ) : (
          <SourceCanvas
            docId={snapshot.docId}
            fullMarkdown={localContent}
            onFullChange={handleFullContentUpdate}
            onSelectionChange={handleSelectionChange}
          />
        )}
      </div>

      {caps.canContext && selection && !selection.isEmpty && (
        <div className="vmark-selection-strip">
          <span>
            📎 已注入选区胶囊（L{selection.fromLine}-L{selection.toLine} · {selection.text.length} 字）
          </span>
          <button
            type="button"
            className="vmark-btn"
            style={{ height: 20, fontSize: 11 }}
            onClick={() => {
              setSelection(null);
              void mcpApp.updateModelContext({ content: [] }).catch(() => undefined);
            }}
          >
            清除胶囊
          </button>
        </div>
      )}
    </div>
  );
};
