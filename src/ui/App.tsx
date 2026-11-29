import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pin, X } from 'lucide-react';
import { z } from 'zod';
import { applyDocumentTheme, type App } from '@modelcontextprotocol/ext-apps';
import { joinFrontmatter, splitFrontmatter } from '../shared/frontmatter.js';
import { optimizeCjkTypography } from '../shared/cjkTransform.js';
import { isSameDisplayPath } from '../shared/displayPaths.js';
import { assessWysiwygCompatibility } from '../shared/markdownCodec.js';
import {
  DEFAULT_AMARK_SETTINGS,
  type AmarkSettings,
  type BootConfig,
  type DocumentSnapshot,
  type EditorMode,
  type HostFileDescriptor,
  type SelectionInfo,
  type TransportKind,
} from '../shared/protocol.js';
import {
  AdaptiveEditorTransport,
  type SnapshotDeliveryMeta,
  type SyncAckInfo,
} from './transport.js';
import { TopToolbar } from './components/TopToolbar.js';
import { WorkspaceHome } from './components/WorkspaceHome.js';
import { SettingsPanel } from './components/SettingsPanel.js';
import { FrontmatterBar } from './components/FrontmatterBar.js';
import { ReviewBanner } from './components/ReviewBanner.js';
import { WysiwygCanvas } from './components/WysiwygCanvas.js';
import { SourceCanvas } from './components/SourceCanvas.js';

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

interface AppRootProps {
  mcpApp: App;
  bootConfig: BootConfig;
  initialSnapshot?: DocumentSnapshot | null;
  initialHostFile?: HostFileDescriptor | null;
}

export const AppRoot: React.FC<AppRootProps> = ({
  mcpApp,
  bootConfig,
  initialSnapshot = null,
  initialHostFile = null,
}) => {
  const resolveSafeModeForContent = (
    preferred: EditorMode,
    content: string
  ): { effectiveMode: EditorMode; guardReason: string | null } => {
    if (preferred !== 'wysiwyg') {
      return { effectiveMode: 'source', guardReason: null };
    }
    const check = assessWysiwygCompatibility(content);
    if (!check.safe) {
      return {
        effectiveMode: 'source',
        guardReason: check.reason ?? '包含高级语法，已自动切换为源码模式保护原稿',
      };
    }
    return { effectiveMode: 'wysiwyg', guardReason: null };
  };

  const initialModeEval = useMemo(
    () =>
      initialSnapshot?.hasActiveDocument
        ? resolveSafeModeForContent(
            initialSnapshot.settings?.defaultMode ?? 'wysiwyg',
            initialSnapshot.content
          )
        : {
            effectiveMode: initialSnapshot?.settings?.defaultMode ?? ('wysiwyg' as EditorMode),
            guardReason: null,
          },
    [initialSnapshot]
  );

  const [snapshot, setSnapshot] = useState<DocumentSnapshot | null>(initialSnapshot);
  const [localContent, setLocalContent] = useState<string>(initialSnapshot?.content ?? '');
  const [mode, setMode] = useState<EditorMode>(initialModeEval.effectiveMode);
  const [roundtripGuardNotice, setRoundtripGuardNotice] = useState<string | null>(
    initialModeEval.guardReason
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
      : false
  );
  const [transportKind, setTransportKind] = useState<TransportKind>('connecting');
  const [selection, setSelection] = useState<SelectionInfo | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [lastHostFile, setLastHostFile] = useState<HostFileDescriptor | null>(initialHostFile);
  const [caps, setCaps] = useState<{ canMessage: boolean; canContext: boolean }>({
    canMessage: false,
    canContext: false,
  });
  const [cjkRollback, setCjkRollback] = useState<{
    docId: string;
    beforeContent: string;
    afterContent: string;
  } | null>(null);

  const transportRef = useRef<AdaptiveEditorTransport | null>(null);
  const snapshotRef = useRef<DocumentSnapshot | null>(snapshot);
  snapshotRef.current = snapshot;
  const localContentRef = useRef<string>(localContent);
  localContentRef.current = localContent;
  const cjkRollbackRef = useRef(cjkRollback);
  cjkRollbackRef.current = cjkRollback;
  const lastDocIdForModeRef = useRef<string>(initialSnapshot?.docId ?? '');
  const lastSyncedPinKeyRef = useRef<string>('');
  const pendingHostWriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingHostWritePayloadRef = useRef<{ uri: string; text: string } | null>(null);

  const flushHostResourceWrite = useCallback(async () => {
    if (pendingHostWriteTimerRef.current) {
      clearTimeout(pendingHostWriteTimerRef.current);
      pendingHostWriteTimerRef.current = null;
    }
    const payload = pendingHostWritePayloadRef.current;
    if (!payload) return;
    pendingHostWritePayloadRef.current = null;

    const ctx = mcpApp.getHostContext() as Record<string, unknown> | undefined;
    const resCaps = ctx?.['com.google.antigravity/resources'] as { write?: boolean } | undefined;
    if (resCaps && resCaps.write === false) {
      return;
    }

    try {
      await mcpApp.request(
        {
          method: 'com.google.antigravity/resources/write',
          params: { uri: payload.uri, text: payload.text },
        },
        z.object({}).passthrough()
      );
    } catch {
      // Host may not support resources/write on non-disk artifacts; ignore gracefully
    }
  }, [mcpApp]);

  const scheduleHostResourceWrite = useCallback(
    (uri: string | null | undefined, text: string) => {
      if (!uri || !uri.startsWith('antigravity-file://')) return;
      pendingHostWritePayloadRef.current = { uri, text };
      if (pendingHostWriteTimerRef.current) {
        clearTimeout(pendingHostWriteTimerRef.current);
      }
      pendingHostWriteTimerRef.current = setTimeout(() => {
        void flushHostResourceWrite();
      }, 450);
    },
    [flushHostResourceWrite]
  );

  const openHostFileDescriptor = useCallback(
    async (hf: HostFileDescriptor) => {
      await flushHostResourceWrite();
      setLastHostFile(hf);
      setSettingsOpen(false);
      try {
        const res = await mcpApp.readServerResource({ uri: hf.resourceUri });
        const item = res.contents?.[0] as { text?: string; blob?: string } | undefined;
        let decoded = '';
        if (typeof item?.text === 'string') {
          decoded = item.text;
        } else if (typeof item?.blob === 'string') {
          decoded = decodeBase64Utf8(item.blob);
        }
        await transportRef.current?.mountHostFile(hf.resourceUri, hf.name, decoded);
      } catch (err) {
        setErrorBanner(
          `读取文件资源失败：${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    [flushHostResourceWrite, mcpApp]
  );

  const applyServerSnapshot = useCallback(
    (next: DocumentSnapshot, meta?: SnapshotDeliveryMeta) => {
      if (next.deferredContent) {
        void transportRef.current?.fetchStateViaRpc(next.filePath ?? undefined);
        return;
      }

      const prevSnap = snapshotRef.current;
      const isSameDoc = Boolean(
        prevSnap && next.hasActiveDocument && prevSnap.docId === next.docId
      );
      const suppressContentOverwrite =
        isSameDoc &&
        (Boolean(meta?.isSelfEcho) ||
          Boolean(transportRef.current?.hasUnsentSyncFor(next.docId)));

      const rb = cjkRollbackRef.current;
      if (
        !suppressContentOverwrite &&
        rb &&
        (!next.hasActiveDocument || next.docId !== rb.docId || next.content !== rb.afterContent)
      ) {
        setCjkRollback(null);
      }

      if (next.hasActiveDocument && next.docId && next.docId !== lastDocIdForModeRef.current) {
        lastDocIdForModeRef.current = next.docId;
        const preferred = next.settings?.defaultMode ?? 'wysiwyg';
        const evalRes = resolveSafeModeForContent(preferred, next.content);
        setMode(evalRes.effectiveMode);
        setRoundtripGuardNotice(evalRes.guardReason);
      } else if (!next.hasActiveDocument) {
        lastDocIdForModeRef.current = '';
        setRoundtripGuardNotice(null);
      }

      setSnapshot(next);
      if (!suppressContentOverwrite) {
        localContentRef.current = next.content;
        setLocalContent(next.content);
      }
      setErrorBanner(null);
    },
    []
  );

  const handleSyncAck = useCallback((ack: SyncAckInfo) => {
    setSnapshot((prev) => {
      if (!prev || !prev.hasActiveDocument) return prev;
      if (ack.docId && prev.docId !== ack.docId) return prev;
      return {
        ...prev,
        revision: ack.revision,
        dirty: ack.dirty,
      };
    });
  }, []);

  const handleModeSwitch = useCallback((targetMode: EditorMode) => {
    if (targetMode === 'wysiwyg') {
      const check = assessWysiwygCompatibility(localContentRef.current);
      if (!check.safe) {
        setRoundtripGuardNotice(
          `${check.reason ?? '当前文稿含特殊语法'}，为 100% 保护原稿不丢失结构，已保持在「源码」模式`
        );
        setMode('source');
        return;
      }
    }
    setRoundtripGuardNotice(null);
    setMode(targetMode);
  }, []);

  // Track OS prefers-color-scheme in real time for "system" auto-follow mode
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const themeMode = snapshot?.settings?.themeMode ?? DEFAULT_AMARK_SETTINGS.themeMode;
  const effectiveTheme: 'light' | 'dark' =
    themeMode === 'dark' ? 'dark' : themeMode === 'light' ? 'light' : systemDark ? 'dark' : 'light';

  useEffect(() => {
    applyDocumentTheme(effectiveTheme);
    document.documentElement.dataset.theme = effectiveTheme;
    document.documentElement.classList.toggle('dark', effectiveTheme === 'dark');
  }, [effectiveTheme]);

  useEffect(() => {
    const syncHostContext = () => {
      const hostCaps = mcpApp.getHostCapabilities();
      setCaps({
        canMessage: Boolean(hostCaps?.message),
        canContext: Boolean(hostCaps?.updateModelContext),
      });
    };

    syncHostContext();

    const onCtxChanged = () => syncHostContext();
    const onToolInput = (params: { arguments?: Record<string, unknown> }) => {
      const f = params.arguments?.file as { name?: string; resourceUri?: string } | undefined;
      if (f && typeof f.resourceUri === 'string' && typeof f.name === 'string') {
        void openHostFileDescriptor({ name: f.name, resourceUri: f.resourceUri });
      }
    };
    const onToolResult = (result: { structuredContent?: Record<string, unknown> }) => {
      const sc = result.structuredContent as
        | (DocumentSnapshot & { deferredContent?: boolean; hostFile?: HostFileDescriptor | null })
        | undefined;
      if (sc?.sessionId) {
        transportRef.current?.bindSession(sc.sessionId);
      }
      if (sc?.hostFile?.resourceUri) {
        void openHostFileDescriptor(sc.hostFile);
        return;
      }
      if (sc && sc.workspace) {
        if (sc.deferredContent) {
          void transportRef.current?.fetchStateViaRpc(sc.filePath ?? undefined);
        } else {
          applyServerSnapshot(sc);
        }
      }
    };

    mcpApp.addEventListener('hostcontextchanged', onCtxChanged);
    mcpApp.addEventListener('toolinput', onToolInput as never);
    mcpApp.addEventListener('toolresult', onToolResult as never);

    const transport = new AdaptiveEditorTransport(
      mcpApp,
      bootConfig,
      initialSnapshot?.sessionId,
      {
        onSnapshot: applyServerSnapshot,
        onSyncAck: handleSyncAck,
        onTransportKind: setTransportKind,
        onError: setErrorBanner,
      }
    );
    transportRef.current = transport;
    void (async () => {
      await transport.start();
      if (initialHostFile) {
        await openHostFileDescriptor(initialHostFile);
      }
    })();

    return () => {
      void flushHostResourceWrite();
      mcpApp.removeEventListener('hostcontextchanged', onCtxChanged);
      mcpApp.removeEventListener('toolinput', onToolInput as never);
      mcpApp.removeEventListener('toolresult', onToolResult as never);
      transport.destroy();
      transportRef.current = null;
    };
    }, [
    mcpApp,
    bootConfig,
    applyServerSnapshot,
    handleSyncAck,
    initialHostFile,
    openHostFileDescriptor,
    flushHostResourceWrite,
  ]);

  const handleFullContentUpdate = useCallback(
    (nextContent: string) => {
      setCjkRollback(null);
      localContentRef.current = nextContent;
      setLocalContent(nextContent);
      const cur = snapshotRef.current;
      if (!cur || !cur.hasActiveDocument || !cur.docId) return;
      // Only write via host resource API when opaque `antigravity-file://` has no local disk `filePath` (prevents dual-writer race)
      if (!cur.filePath) {
        scheduleHostResourceWrite(cur.hostResourceUri, nextContent);
      }
      transportRef.current?.scheduleSync({
        docId: cur.docId,
        content: nextContent,
        expectedRevision: cur.revision,
        nativeContextActive: caps.canContext,
      });
    },
    [caps.canContext, scheduleHostResourceWrite]
  );

  const handleOptimizeCjk = useCallback(() => {
    const cur = snapshotRef.current;
    if (!cur || !cur.hasActiveDocument || !cur.docId) return;
    const before = localContentRef.current;
    const tplId = cur.settings?.cjkTemplateId ?? 'vmark-default';
    const after = optimizeCjkTypography(before, tplId);
    if (after !== before) {
      setCjkRollback({
        docId: cur.docId,
        beforeContent: before,
        afterContent: after,
      });
      localContentRef.current = after;
      setLocalContent(after);
      if (!cur.filePath) {
        scheduleHostResourceWrite(cur.hostResourceUri, after);
      }
      transportRef.current?.scheduleSync({
        docId: cur.docId,
        content: after,
        expectedRevision: cur.revision,
        nativeContextActive: caps.canContext,
      });
    }
  }, [caps.canContext, scheduleHostResourceWrite]);

  const handleRollbackCjk = useCallback(() => {
    const cur = snapshotRef.current;
    const rb = cjkRollbackRef.current;
    if (
      !cur ||
      !cur.hasActiveDocument ||
      !rb ||
      rb.docId !== cur.docId ||
      localContentRef.current !== rb.afterContent
    ) {
      setCjkRollback(null);
      return;
    }
    setCjkRollback(null);
    localContentRef.current = rb.beforeContent;
    setLocalContent(rb.beforeContent);
    if (!cur.filePath) {
      scheduleHostResourceWrite(cur.hostResourceUri, rb.beforeContent);
    }
    transportRef.current?.scheduleSync({
      docId: cur.docId,
      content: rb.beforeContent,
      expectedRevision: cur.revision,
      nativeContextActive: caps.canContext,
    });
  }, [caps.canContext, scheduleHostResourceWrite]);

  // Keyboard shortcuts: Cmd/Ctrl+S immediate flush, Alt+Shift+F CJK排版优化
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const cur = snapshotRef.current;
      if (!cur?.hasActiveDocument || !cur.docId) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void flushHostResourceWrite();
        void transportRef.current?.save(cur.docId);
        return;
      }

      if (e.altKey && e.shiftKey && e.code === 'KeyF') {
        e.preventDefault();
        handleOptimizeCjk();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleOptimizeCjk]);

  const fmSplit = useMemo(() => splitFrontmatter(localContent), [localContent]);

  const handleBodyChange = useCallback(
    (nextBody: string) => {
      const hadBlankAfterFm = fmSplit.frontmatter !== null && /^\r?\n/.test(fmSplit.body);
      const paddedBody = hadBlankAfterFm && nextBody.length > 0 ? `\n${nextBody}` : nextBody;
      const nextContent = joinFrontmatter(
        fmSplit.frontmatter,
        paddedBody,
        fmSplit.eol,
        fmSplit.bom
      );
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

  // Sync ONLY explicitly pinned quotes to the left chat dialog pills via updateModelContext
  useEffect(() => {
    if (!caps.canContext) return;
    const pins = snapshot?.pinnedQuotes ?? [];
    const pinKey = pins.map((q) => q.id).join(',');
    if (pinKey === lastSyncedPinKeyRef.current) return;
    lastSyncedPinKeyRef.current = pinKey;

    const blocks = pins.map((q) => ({
      type: 'text' as const,
      text: `📌 Amark 引用 #${q.index} · ${q.filePath ?? q.docTitle} (L${q.fromLine}-L${q.toLine}, ${q.revision})\n\n${q.text}`,
    }));
    void mcpApp.updateModelContext({ content: blocks }).catch(() => undefined);
  }, [snapshot?.pinnedQuotes, caps.canContext, mcpApp]);

  const handleSelectionChange = useCallback(
    (sel: SelectionInfo) => {
      setSelection(sel);
      const cur = snapshotRef.current;
      if (cur && cur.hasActiveDocument && cur.docId) {
        transportRef.current?.scheduleSync({
          docId: cur.docId,
          content: localContentRef.current,
          expectedRevision: cur.revision,
          selection: sel,
          nativeContextActive: caps.canContext,
        });
      }
    },
    [caps.canContext]
  );

  const handlePinSelection = useCallback(
    (sel: SelectionInfo) => {
      if (sel.isEmpty || !sel.text.trim()) return;
      void transportRef.current?.addPin(sel, caps.canContext);
    },
    [caps.canContext]
  );

  const handleRemovePin = useCallback(
    (pinId: string) => {
      void transportRef.current?.removePin(pinId, caps.canContext);
    },
    [caps.canContext]
  );

  const handleClearPins = useCallback(() => {
    void transportRef.current?.clearPins(caps.canContext);
  }, [caps.canContext]);

  const handleUpdateSettings = useCallback((patch: Partial<AmarkSettings>) => {
    if (patch.defaultMode) {
      setMode(patch.defaultMode);
    }
    setSnapshot((prev) =>
      prev
        ? {
            ...prev,
            settings: { ...(prev.settings ?? DEFAULT_AMARK_SETTINGS), ...patch },
          }
        : prev
    );
    void transportRef.current?.updateSettings(patch);
  }, []);

  const handleQuickAiAction = useCallback(
    (promptPrefix: string, sel: SelectionInfo) => {
      const cur = snapshotRef.current;
      const docLabel = cur?.filePath ?? cur?.title ?? '当前文档';
      const msg = `${promptPrefix}（文档：${docLabel}，第 ${sel.fromLine}-${sel.toLine} 行，版本：${cur?.revision ?? 'rev-1'}）：\n\n> ${sel.text.replace(/\n/g, '\n> ')}`;

      if (caps.canMessage) {
        void mcpApp
          .sendMessage({ role: 'user', content: [{ type: 'text', text: msg }] })
          .catch((err) => setErrorBanner(err instanceof Error ? err.message : String(err)));
        return;
      }

      // Global full-screen mode (outside an active conversation):
      // Queue seamless handoff so opening a new (or existing) conversation on the left
      // automatically injects the request and pops this exact document into the right side pane!
      try {
        void navigator.clipboard?.writeText(promptPrefix);
      } catch {
        // clipboard optional
      }
      void transportRef.current?.queueGlobalHandoff(promptPrefix, sel);
    },
    [caps.canMessage, mcpApp]
  );

  const handleBackToWorkspace = useCallback(() => {
    void flushHostResourceWrite();
    setSelection(null);
    setCjkRollback(null);
    void transportRef.current?.closeToWorkspace();
  }, [flushHostResourceWrite]);

  const canRollbackCjk = Boolean(
    cjkRollback &&
      snapshot?.hasActiveDocument &&
      cjkRollback.docId === snapshot.docId &&
      localContent === cjkRollback.afterContent
  );

  const pinnedQuotes = snapshot?.pinnedQuotes ?? [];
  const hasLiveSelection = Boolean(selection && !selection.isEmpty && selection.text.trim());

  const renderPinnedBar = () => {
    if (pinnedQuotes.length === 0) return null;
    return (
      <div className="vmark-pinned-strip">
        <div className="vmark-pinned-list">
          <span className="vmark-pinned-head" title="已作为固定引用塞入左侧对话框（发消息后自动清空）">
            <Pin size={11} />
            <span>对话框引用 ({pinnedQuotes.length})</span>
          </span>
          {pinnedQuotes.map((q) => {
            const snippet = q.text.replace(/\s+/g, ' ').slice(0, 14);
            return (
              <span
                key={q.id}
                className="vmark-pinned-chip"
                title={`${q.docTitle} (L${q.fromLine}-L${q.toLine})\n${q.text}`}
              >
                <span
                  className="vmark-pinned-chip-jump"
                  onClick={() => {
                    if (q.filePath && !isSameDisplayPath(q.filePath, snapshot?.filePath)) {
                      void transportRef.current?.openFile(q.filePath);
                    }
                  }}
                >
                  #{q.index} L{q.fromLine}-{q.toLine} “{snippet}
                  {q.text.length > 14 ? '…' : ''}”
                </span>
                <button
                  type="button"
                  className="vmark-pinned-chip-del"
                  onClick={() => handleRemovePin(q.id)}
                  title="移除此条固定引用"
                >
                  <X size={10} />
                </button>
              </span>
            );
          })}
        </div>
        <button
          type="button"
          className="vmark-btn"
          style={{ height: 20, fontSize: 11, flexShrink: 0 }}
          onClick={handleClearPins}
        >
          清空引用
        </button>
      </div>
    );
  };

  const activeSettings: AmarkSettings = snapshot?.settings ?? DEFAULT_AMARK_SETTINGS;

  if (!snapshot) {
    return (
      <div className="vmark-shell">
        <div className="vmark-loading">正在连接 Amark 工作区...</div>
      </div>
    );
  }

  if (settingsOpen) {
    return (
      <div className="vmark-shell" data-font-size={activeSettings.editorFontSize}>
        {errorBanner && <div className="vmark-alert-warn">⚠️ {errorBanner}</div>}
        <SettingsPanel
          settings={activeSettings}
          effectiveTheme={effectiveTheme}
          workspaceRoot={snapshot.workspace.workspaceRoot}
          transportKind={transportKind}
          updateStatus={snapshot.updateStatus ?? null}
          onClose={() => setSettingsOpen(false)}
          onUpdateSettings={handleUpdateSettings}
          onPluginUpdate={(action) => void transportRef.current?.runPluginUpdate(action, true)}
        />
        {renderPinnedBar()}
      </div>
    );
  }

  if (!snapshot.hasActiveDocument) {
    return (
      <div className="vmark-shell" data-font-size={activeSettings.editorFontSize}>
        {errorBanner && <div className="vmark-alert-warn">⚠️ {errorBanner}</div>}
        <WorkspaceHome
          workspace={snapshot.workspace}
          recentFiles={snapshot.recentFiles}
          externalRecentFiles={snapshot.externalRecentFiles ?? []}
          lastHostFile={lastHostFile}
          transportKind={transportKind}
          settingsOpen={settingsOpen}
          hasUpdate={Boolean(snapshot.updateStatus?.hasUpdate)}
          latestVersion={snapshot.updateStatus?.latestVersion}
          onToggleSettings={() => setSettingsOpen((v) => !v)}
          onBrowseDir={(dirPath) => void transportRef.current?.browseDir(dirPath)}
          onOpenFile={(filePath) => void transportRef.current?.openFile(filePath)}
          onReopenHostFile={(hf) => void openHostFileDescriptor(hf)}
          onCreateFile={(fileName, dirPath) =>
            void transportRef.current?.createFile(fileName, dirPath)
          }
        />
        {renderPinnedBar()}
      </div>
    );
  }

  return (
    <div className="vmark-shell" data-font-size={activeSettings.editorFontSize}>
      <TopToolbar
        title={snapshot.title}
        filePath={snapshot.filePath}
        isExternalPath={snapshot.isExternalPath}
        revision={snapshot.revision}
        dirty={snapshot.dirty}
        saving={snapshot.saving}
        mode={mode}
        transportKind={transportKind}
        canRollbackCjk={canRollbackCjk}
        settingsOpen={settingsOpen}
        hasUpdate={Boolean(snapshot.updateStatus?.hasUpdate)}
        latestVersion={snapshot.updateStatus?.latestVersion}
        onToggleSettings={() => setSettingsOpen((v) => !v)}
        onModeChange={handleModeSwitch}
        onOptimizeCjk={handleOptimizeCjk}
        onRollbackCjk={handleRollbackCjk}
        onBackToWorkspace={handleBackToWorkspace}
        onSaveCopy={(targetPath) => void transportRef.current?.saveCopy(snapshot.docId, targetPath)}
      />

      {errorBanner && <div className="vmark-alert-warn">⚠️ {errorBanner}</div>}
      {roundtripGuardNotice && (
        <div className="vmark-guard-banner">
          <span>🛡️ 源码护栏：{roundtripGuardNotice}</span>
          <button
            type="button"
            className="vmark-btn"
            style={{ height: 20, fontSize: 10.5, padding: '0 6px' }}
            onClick={() => setRoundtripGuardNotice(null)}
          >
            知道了
          </button>
        </div>
      )}
      {!caps.canMessage && snapshot.pendingGlobalHandoff && (
        <div className="vmark-global-handoff-banner">
          <div style={{ minWidth: 0 }}>
            <strong>✦ 已打包左聊右写接力指令：</strong>
            <span>
              「{snapshot.pendingGlobalHandoff.promptPrefix}」（L
              {snapshot.pendingGlobalHandoff.fromLine}–L
              {snapshot.pendingGlobalHandoff.toLine}）— 现在点击左侧栏
              <strong>「新建对话」</strong>（或切入对话发任意消息），左侧将自动发起对话并在右侧滑出当前文章！
            </span>
          </div>
          <button
            type="button"
            className="vmark-btn"
            style={{ height: 22, fontSize: 11, flexShrink: 0 }}
            onClick={() => void transportRef.current?.clearGlobalHandoff()}
          >
            取消
          </button>
        </div>
      )}
      {(snapshot.diskConflict || snapshot.externalModified) && (
        <div className="vmark-conflict-banner">
          <div className="vmark-conflict-text">
            <strong>⚠️ 外部文件变更冲突保护（已暂停自动覆盖）：</strong>
            <span>
              {snapshot.diskConflict?.message ??
                '磁盘上的原文件已被外部工具修改，同时编辑器内有未保存修改。请选择处理方式：'}
            </span>
          </div>
          <div className="vmark-conflict-actions">
            <button
              type="button"
              className="vmark-btn vmark-btn-primary"
              onClick={() =>
                void transportRef.current?.resolveDiskConflict(snapshot.docId, 'keep_local')
              }
            >
              保留编辑器版本
            </button>
            <button
              type="button"
              className="vmark-btn"
              onClick={() =>
                void transportRef.current?.resolveDiskConflict(snapshot.docId, 'load_disk')
              }
            >
              加载磁盘新版
            </button>
            <button
              type="button"
              className="vmark-btn"
              onClick={() =>
                void transportRef.current?.saveCopy(
                  snapshot.docId,
                  `${snapshot.title.replace(/\.[^.]+$/, '')}-冲突备份.md`
                )
              }
            >
              另存副本
            </button>
          </div>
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
            fullMarkdown={localContent}
            bodyMarkdown={fmSplit.body}
            cjkVisualSpacing={activeSettings.cjkVisualSpacing}
            onBodyChange={handleBodyChange}
            onSelectionChange={handleSelectionChange}
            onPinSelection={handlePinSelection}
            onQuickAiAction={handleQuickAiAction}
          />
        ) : (
          <SourceCanvas
            docId={snapshot.docId}
            fullMarkdown={localContent}
            onFullChange={handleFullContentUpdate}
            onSelectionChange={handleSelectionChange}
            onPinSelection={handlePinSelection}
            onQuickAiAction={handleQuickAiAction}
          />
        )}
      </div>

      {renderPinnedBar()}

      {hasLiveSelection && selection && (
        <div className="vmark-live-glow-wrap">
          <div
            className="vmark-live-glow-pill"
            title="实时动态框选：不可固定，随光标实时变化；左侧发消息时后台自动注入给 Agent，松开选区即消失"
          >
            <span className="vmark-live-orb" />
            <span className="vmark-live-tag">实时框选</span>
            <span className="vmark-live-meta">
              L{selection.fromLine}–L{selection.toLine} · {selection.text.trim().length} 字
            </span>
            <span className="vmark-live-preview">
              “{selection.text.replace(/\s+/g, ' ').trim().slice(0, 28)}
              {selection.text.trim().length > 28 ? '…' : ''}”
            </span>
            <button
              type="button"
              className="vmark-live-pin-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handlePinSelection(selection)}
              title="将当前文字另存一条固定引用胶囊到左侧对话框"
            >
              <Pin size={10} />
              <span>+ 固定引用</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
