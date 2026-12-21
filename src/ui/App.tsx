import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquarePlus, Pin, RefreshCw, X } from 'lucide-react';
import { z } from 'zod';
import { applyDocumentTheme, applyHostFonts, type App } from '@modelcontextprotocol/ext-apps';
import { joinFrontmatter, splitFrontmatter } from '../shared/frontmatter.js';
import { optimizeCjkTypography } from '../shared/cjkTransform.js';
import { detectWindowsClient, isSameDisplayPath } from '../shared/displayPaths.js';
import { assessWysiwygCompatibility } from '../shared/markdownCodec.js';
import {
  DEFAULT_AMARK_SETTINGS,
  resolveActiveAppearance,
  isHostSkinCurrentlySynced,
  type AmarkSettings,
  type BootConfig,
  type DocumentSnapshot,
  type EditorMode,
  type HostFileDescriptor,
  type LocaleId,
  type PendingHookDirective,
  type PinnedQuote,
  type QuickAiActionKind,
  type RefinedDeliveryChoice,
  type RefinedStyleId,
  type SelectionInfo,
  type TranslateTargetLang,
  type TransportKind,
} from '../shared/protocol.js';
import {
  buildQuickAiChatMessage,
  formatMsg,
  getMessages,
  resolveActionLockedSuffix,
  resolveEffectiveLocale,
  stripLegacyAmarkEditTail,
  summarizeSelectionHeadTail,
} from '../shared/i18n/index.js';
import { buildRefinedTranslateVisibleMessage } from '../shared/translatePresets.js';
import { I18nProvider } from './i18n.js';
import {
  AdaptiveEditorTransport,
  type SnapshotDeliveryMeta,
  type SyncAckInfo,
} from './transport.js';
import type { BootstrapBridge, BootstrapBridgeState } from './bootstrapBridge.js';
import type { HostConnector } from './hostConnector.js';
import { TopToolbar } from './components/TopToolbar.js';
import { WorkspaceHome } from './components/WorkspaceHome.js';
import { SettingsPanel } from './components/SettingsPanel.js';
import { FrontmatterBar } from './components/FrontmatterBar.js';
import { ReviewBanner } from './components/ReviewBanner.js';
import { WysiwygCanvas, type TocJumpRequest } from './components/WysiwygCanvas.js';
import { SourceCanvas } from './components/SourceCanvas.js';
import { TocOutlinePanel } from './components/TocOutlinePanel.js';
import { EditorStatusBar } from './components/EditorStatusBar.js';
import {
  computeDocumentStats,
  countTextUnits,
  extractMarkdownToc,
  findActiveTocIndexByLine,
  type DocumentStats,
  type TocHeadingItem,
} from '../shared/documentStatsAndToc.js';
import {
  TranslateConfirmModal,
  type PendingRefinedRequest,
} from './components/TranslateConfirmModal.js';
import {
  StartConversationModal,
  type StartConversationTarget,
} from './components/StartConversationModal.js';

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
  bootstrapBridge?: BootstrapBridge;
  hostConnector?: HostConnector;
  initialSnapshot?: DocumentSnapshot | null;
  initialHostFile?: HostFileDescriptor | null;
}

export const AppRoot: React.FC<AppRootProps> = ({
  mcpApp,
  bootConfig,
  bootstrapBridge,
  hostConnector,
  initialSnapshot = null,
  initialHostFile = null,
}) => {
  const resolveSafeModeForContent = (
    preferred: EditorMode,
    content: string,
    loc?: LocaleId
  ): { effectiveMode: EditorMode; guardReason: string | null } => {
    if (preferred !== 'wysiwyg') {
      return { effectiveMode: 'source', guardReason: null };
    }
    const check = assessWysiwygCompatibility(content, loc);
    if (!check.safe) {
      const msg = getMessages(loc);
      return {
        effectiveMode: 'source',
        guardReason: check.reason ?? msg.app.guardDefaultOpenReason,
      };
    }
    return { effectiveMode: 'wysiwyg', guardReason: null };
  };

  const initialModeEval = useMemo(
    () =>
      initialSnapshot?.hasActiveDocument
        ? resolveSafeModeForContent(
            initialSnapshot.settings?.defaultMode ?? 'wysiwyg',
            initialSnapshot.content,
            initialSnapshot.settings?.locale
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
  const [dismissedAiUndoId, setDismissedAiUndoId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
      : false
  );
  const [hostTheme, setHostTheme] = useState<'light' | 'dark' | null>(() => {
    const t = mcpApp.getHostContext()?.theme;
    return t === 'dark' || t === 'light' ? t : null;
  });
  const [transportKind, setTransportKind] = useState<TransportKind>('connecting');
  const [loadingSlow, setLoadingSlow] = useState(false);
  const [retryingConnect, setRetryingConnect] = useState(false);
  const [selection, setSelection] = useState<SelectionInfo | null>(null);
  const selectionRef = useRef<SelectionInfo | null>(null);
  selectionRef.current = selection;
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [lastHostFile, setLastHostFile] = useState<HostFileDescriptor | null>(initialHostFile);
  const [lastClosedFilePath, setLastClosedFilePath] = useState<string | null>(null);
  const [caps, setCaps] = useState<{ canMessage: boolean; canContext: boolean }>({
    canMessage: false,
    canContext: false,
  });
  const [hostChuanbanFont, setHostChuanbanFont] = useState<boolean>(false);
  const [cjkRollback, setCjkRollback] = useState<{
    docId: string;
    beforeContent: string;
    afterContent: string;
  } | null>(null);
  const [pendingRefinedModal, setPendingRefinedModal] = useState<
    (PendingRefinedRequest & {
      docId?: string;
      selection?: SelectionInfo;
      forceNewConversation?: boolean;
      targetFilePath?: string | null;
      targetFileName?: string;
      targetIsCrossWorkspace?: boolean;
    }) | null
  >(null);
  const [startChatTarget, setStartChatTarget] = useState<StartConversationTarget | null>(null);
  const startChatTargetRef = useRef<StartConversationTarget | null>(null);
  startChatTargetRef.current = startChatTarget;
  const [startingChat, setStartingChat] = useState(false);
  const [activatedChatBanner, setActivatedChatBanner] = useState<string | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [tocPinned, setTocPinned] = useState(false);
  const [tocJumpRequest, setTocJumpRequest] = useState<TocJumpRequest | null>(null);
  const [wysiwygActiveHeadingIdx, setWysiwygActiveHeadingIdx] = useState<number>(-1);
  const [sourceViewportLine, setSourceViewportLine] = useState<number>(1);
  const [derivedDocMeta, setDerivedDocMeta] = useState<{
    docId: string;
    stats: DocumentStats;
    toc: TocHeadingItem[];
  }>(() => ({
    docId: initialSnapshot?.docId ?? '',
    stats: computeDocumentStats(initialSnapshot?.content ?? ''),
    toc: extractMarkdownToc(initialSnapshot?.content ?? ''),
  }));

  const tocPinnedRef = useRef<boolean>(tocPinned);
  tocPinnedRef.current = tocPinned;
  const tocJumpSeqRef = useRef<number>(0);
  const lastStatsDocIdRef = useRef<string>(initialSnapshot?.docId ?? '');
  const pendingOpenLineAnchorRef = useRef<{
    filePath: string;
    startLine: number;
  } | null>(null);
  const startingChatInFlightRef = useRef<boolean>(false);

  const transportRef = useRef<AdaptiveEditorTransport | null>(null);
  const snapshotRef = useRef<DocumentSnapshot | null>(snapshot);
  snapshotRef.current = snapshot;
  const localContentRef = useRef<string>(localContent);
  localContentRef.current = localContent;
  const cjkRollbackRef = useRef(cjkRollback);
  cjkRollbackRef.current = cjkRollback;
  const lastDocIdForModeRef = useRef<string>(initialSnapshot?.docId ?? '');
  const startupDiagReportedRef = useRef<boolean>(false);
  const mountStartMsRef = useRef<number>(Date.now());
  const transportKindRef = useRef<TransportKind>('connecting');
  transportKindRef.current = transportKind;
  const pendingHostWriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingHostWritePayloadRef = useRef<{ uri: string; text: string } | null>(null);
  const mountingHostCountRef = useRef<number>(0);
  const lastHostMountCompletedAtRef = useRef<number>(0);
  const cachedDocMetaComputationRef = useRef<{
    content: string;
    stats: DocumentStats;
    toc: TocHeadingItem[];
  } | null>(null);
  const lastHandledHostLaunchKeyRef = useRef<string>('');
  const lastHandledToolSnapSeqRef = useRef<number>(0);

  const computeStatsAndTocMemoized = useCallback((content: string) => {
    const cached = cachedDocMetaComputationRef.current;
    if (cached && cached.content === content) {
      return { stats: cached.stats, toc: cached.toc };
    }
    const stats = computeDocumentStats(content);
    const toc = extractMarkdownToc(content);
    if (content.length <= 600_000) {
      cachedDocMetaComputationRef.current = { content, stats, toc };
    }
    return { stats, toc };
  }, []);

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
    async (hf: HostFileDescriptor, targetSessionId?: string | null) => {
      mountingHostCountRef.current += 1;
      await flushHostResourceWrite();
      setLastHostFile(hf);
      setSettingsOpen(false);

      const readOnceWithTimeout = async (): Promise<string> => {
        const res = await Promise.race([
          mcpApp.readServerResource({ uri: hf.resourceUri }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Host resource read timed out')), 4500)
          ),
        ]);
        const item = res.contents?.[0] as { text?: string; blob?: string } | undefined;
        if (typeof item?.text === 'string') return item.text;
        if (typeof item?.blob === 'string') return decodeBase64Utf8(item.blob);
        return '';
      };

      const readWithFreshFileRetry = async (): Promise<string> => {
        try {
          const first = await readOnceWithTimeout();
          if (first.length > 0) return first;
        } catch {
          // Retry once below (handles Windows/OneDrive transient lock right after AI writes a new file)
        }
        await new Promise((r) => setTimeout(r, 160));
        return readOnceWithTimeout();
      };

      try {
        if (targetSessionId) {
          transportRef.current?.bindSession(targetSessionId, { suppressFetch: true });
        }
        const [decoded] = await Promise.all([
          readWithFreshFileRetry(),
          transportRef.current?.waitUntilStarted() ?? Promise.resolve(),
        ]);
        if (targetSessionId) {
          transportRef.current?.bindSession(targetSessionId, { suppressFetch: true });
        }
        await transportRef.current?.mountHostFile(
          hf.resourceUri,
          hf.name,
          decoded,
          targetSessionId ?? undefined
        );
        lastHostMountCompletedAtRef.current = Date.now();
        setErrorBanner(null);
      } catch (err) {
        const msg = getMessages(snapshotRef.current?.settings?.locale);
        setErrorBanner(
          formatMsg(msg.app.readHostFileError, {
            error: err instanceof Error ? err.message : String(err),
          })
        );
      } finally {
        mountingHostCountRef.current = Math.max(0, mountingHostCountRef.current - 1);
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
      const hasUnmountedHostFile =
        mountingHostCountRef.current > 0 || Boolean(bootstrapBridge?.getState().pendingHostFile);
      const withinRecentHostMountWindow =
        Date.now() - lastHostMountCompletedAtRef.current < 1200;

      // Guard: never let a late empty workspace snapshot (`hasActiveDocument: false`) from WS auth
      // or `bind_session` overwrite an active document while a host file launch is in-flight or just settled!
      if (
        !next.hasActiveDocument &&
        (hasUnmountedHostFile || withinRecentHostMountWindow) &&
        prevSnap?.hasActiveDocument
      ) {
        return;
      }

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
        const evalRes = resolveSafeModeForContent(preferred, next.content, next.settings?.locale);
        setMode(evalRes.effectiveMode);
        setRoundtripGuardNotice(evalRes.guardReason);
      } else if (!next.hasActiveDocument) {
        lastDocIdForModeRef.current = '';
        setRoundtripGuardNotice(null);
      }

      setSnapshot(next);
      if (!startupDiagReportedRef.current) {
        startupDiagReportedRef.current = true;
        const hostDiag = hostConnector?.getDiagnostics();
        const wsMeta = transportRef.current?.getStartupTransportMeta();
        const bootStart = hostDiag?.bootStartMs ?? mountStartMsRef.current;
        const firstSnapshotMs = Math.max(0, Date.now() - bootStart);
        const shouldReport =
          firstSnapshotMs >= 2500 ||
          Boolean(hostDiag && (!hostDiag.hostConnectOk || hostDiag.hostConnectRecoveredLater)) ||
          Boolean(wsMeta?.initialWsFailed);
        if (shouldReport) {
          transportRef.current?.reportStartupDiagnostic({
            clientOs: detectWindowsClient() ? 'win32' : 'darwin',
            hostConnectMs: hostDiag?.hostConnectMs ?? 0,
            hostConnectOk: hostDiag?.hostConnectOk ?? true,
            hostConnectAttempts: hostDiag?.hostConnectAttempts ?? 1,
            hostConnectRecoveredLater: hostDiag?.hostConnectRecoveredLater ?? false,
            ...(hostDiag?.hostConnectError ? { hostConnectError: hostDiag.hostConnectError } : {}),
            wsConnectMs: wsMeta?.wsConnectMs ?? 0,
            initialWsFailed: wsMeta?.initialWsFailed ?? false,
            firstSnapshotMs,
            transportKind: transportKindRef.current,
            recordedAt: new Date().toISOString(),
          });
        }
      }
      if (!suppressContentOverwrite) {
        const contentChanged = next.content !== localContentRef.current;
        const docChanged = !next.hasActiveDocument || next.docId !== prevSnap?.docId;
        if (contentChanged || docChanged) {
          localContentRef.current = next.content;
          setLocalContent(next.content);
        }
        if (docChanged || (contentChanged && !next.selection)) {
          setSelection(null);
        }
      }
      // Only clear error banners when an active document snapshot succeeds (never wipe readHostFileError on empty state!)
      if (next.hasActiveDocument) {
        setErrorBanner(null);
      }
    },
    [bootstrapBridge, hostConnector]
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
      const curLocale = snapshotRef.current?.settings?.locale;
      const check = assessWysiwygCompatibility(localContentRef.current, curLocale);
      if (!check.safe) {
        const msg = getMessages(curLocale);
        setRoundtripGuardNotice(
          formatMsg(msg.app.guardKeepSourceNotice, {
            reason: check.reason ?? msg.app.guardDefaultOpenReason,
          })
        );
        setMode('source');
        return;
      }
    }
    setRoundtripGuardNotice(null);
    setMode(targetMode);
  }, []);

  // Fallback RPC polling (`P2-4`): when WebSocket is unavailable (`transportKind === 'rpc'`),
  // poll server state every 2.5s while visible so direct `amark_edit` changes still appear seamlessly!
  useEffect(() => {
    if (transportKind !== 'rpc') return;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const curDocId = snapshotRef.current?.docId ?? '';
      if (curDocId && transportRef.current?.hasUnsentSyncFor(curDocId)) return;
      void transportRef.current?.fetchStateViaRpc();
    }, 2500);
    return () => clearInterval(timer);
  }, [transportKind]);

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
  const skinPreset = snapshot?.settings?.skinPreset ?? DEFAULT_AMARK_SETTINGS.skinPreset;
  const syncHostSkin = snapshot?.settings?.syncHostSkin ?? DEFAULT_AMARK_SETTINGS.syncHostSkin;
  const liveHostThemeState = snapshot?.hostThemeState ?? bootConfig.hostThemeState ?? null;
  const systemOrHostPolarity: 'light' | 'dark' = hostTheme ?? (systemDark ? 'dark' : 'light');
  const { effectiveTheme, effectiveSkin } = resolveActiveAppearance(
    themeMode,
    skinPreset,
    systemOrHostPolarity,
    {
      hostThemeState: liveHostThemeState,
      syncHostSkin,
    }
  );
  const hostSynced = isHostSkinCurrentlySynced(
    themeMode,
    effectiveTheme,
    liveHostThemeState,
    syncHostSkin
  );

  const isChuanbanThemeActive = Boolean(
    snapshot?.chuanbanThemeActive ?? bootConfig.chuanbanThemeActive ?? hostChuanbanFont
  ) || hostChuanbanFont;

  useEffect(() => {
    applyDocumentTheme(effectiveTheme);
    document.documentElement.dataset.theme = effectiveTheme;
    document.documentElement.dataset.skin = effectiveSkin;
    document.documentElement.classList.toggle('dark', effectiveTheme === 'dark');
  }, [effectiveTheme, effectiveSkin]);

  useEffect(() => {
    document.documentElement.dataset.clientOs = detectWindowsClient() ? 'win32' : 'darwin';
    document.documentElement.dataset.chuanbanTheme = isChuanbanThemeActive ? 'on' : 'off';
  }, [isChuanbanThemeActive]);

  useEffect(() => {
    if (snapshot) {
      setLoadingSlow(false);
      return;
    }
    const timer = setTimeout(() => {
      setLoadingSlow(true);
    }, 3500);
    return () => clearTimeout(timer);
  }, [snapshot]);

  const handleRetryConnect = useCallback(() => {
    if (retryingConnect) return;
    setRetryingConnect(true);
    setErrorBanner(null);
    void (async () => {
      try {
        await Promise.allSettled([
          hostConnector?.retryNow() ?? Promise.resolve(true),
          transportRef.current?.retryConnect() ?? Promise.resolve(),
        ]);
      } finally {
        setRetryingConnect(false);
      }
    })();
  }, [hostConnector, retryingConnect]);

  useEffect(() => {
    const syncHostContext = () => {
      const hostCaps = mcpApp.getHostCapabilities();
      setCaps({
        canMessage: Boolean(hostCaps?.message),
        canContext: Boolean(hostCaps?.updateModelContext),
      });
      const hostCtx = mcpApp.getHostContext();
      if (hostCtx?.theme === 'dark' || hostCtx?.theme === 'light') {
        setHostTheme(hostCtx.theme);
      }
      if (hostCtx?.styles?.css?.fonts) {
        applyHostFonts(hostCtx.styles.css.fonts);
      }
      const hostFontSans = String(hostCtx?.styles?.variables?.['--font-sans'] ?? '');
      setHostChuanbanFont(/Sarasa|AgSarasaUI|Anthropic/i.test(hostFontSans));
    };

    syncHostContext();

    const onCtxChanged = () => syncHostContext();
    mcpApp.addEventListener('hostcontextchanged', onCtxChanged);

    const initialBridgeState = bootstrapBridge?.getState();
    const startSessionId =
      initialBridgeState?.latestSessionId ?? initialSnapshot?.sessionId ?? undefined;
    const hasBootHostFile = Boolean(initialBridgeState?.pendingHostFile || initialHostFile);

    const transport = new AdaptiveEditorTransport(
      mcpApp,
      bootConfig,
      startSessionId,
      {
        onSnapshot: applyServerSnapshot,
        onSyncAck: handleSyncAck,
        onTransportKind: setTransportKind,
        onError: setErrorBanner,
      },
      {
        isHostConnected: hostConnector ? () => hostConnector.isConnected() : undefined,
      }
    );
    transportRef.current = transport;

    const unsubHostConnected = hostConnector
      ? hostConnector.subscribeConnected(() => {
          syncHostContext();
          if (!snapshotRef.current) {
            void transport.retryConnect();
          }
        })
      : null;

    let deferredHostMountTimer: ReturnType<typeof setTimeout> | null = null;
    const clearDeferredTimer = () => {
      if (deferredHostMountTimer) {
        clearTimeout(deferredHostMountTimer);
        deferredHostMountTimer = null;
      }
    };

    const processBridgeState = (bState: BootstrapBridgeState) => {
      if (bState.latestSessionId) {
        transport.bindSession(bState.latestSessionId, {
          suppressFetch: Boolean(bState.pendingHostFile),
        });
      }

      if (bState.pendingHostFile) {
        const pending = bState.pendingHostFile;
        const effectiveSid = pending.sessionId ?? bState.latestSessionId;

        // If `toolinput` arrived first without `sessionId`, wait up to 600ms for `toolresult`
        // to supply the authoritative conversation `sessionId` (avoids premature fallback to `default` on slow OneDrive)!
        if (!effectiveSid) {
          clearDeferredTimer();
          deferredHostMountTimer = setTimeout(() => {
            deferredHostMountTimer = null;
            const latest = bootstrapBridge?.getState();
            if (!latest?.pendingHostFile || latest.pendingHostFile.seq !== pending.seq) return;
            const fallbackSid = latest.pendingHostFile.sessionId ?? latest.latestSessionId;
            const key = `${pending.seq}:${fallbackSid ?? ''}`;
            if (lastHandledHostLaunchKeyRef.current === key) return;
            lastHandledHostLaunchKeyRef.current = key;
            bootstrapBridge?.consumePendingHostFile(pending.seq);
            void openHostFileDescriptor(pending.file, fallbackSid);
          }, 600);
          return;
        }

        clearDeferredTimer();
        const key = `${pending.seq}:${effectiveSid}`;
        if (lastHandledHostLaunchKeyRef.current === key) {
          return;
        }
        lastHandledHostLaunchKeyRef.current = key;

        // Seed workspace/settings shell from `latestToolSnapshot` if we don't have one yet
        if (
          !snapshotRef.current &&
          bState.latestToolSnapshot &&
          bState.latestToolSnapshot.workspace &&
          !bState.latestToolSnapshot.deferredContent
        ) {
          applyServerSnapshot(bState.latestToolSnapshot);
          lastHandledToolSnapSeqRef.current = bState.toolSnapshotSeq;
        }

        bootstrapBridge?.consumePendingHostFile(pending.seq);
        void openHostFileDescriptor(pending.file, effectiveSid);
        return;
      }

      if (
        bState.latestToolSnapshot &&
        bState.toolSnapshotSeq > lastHandledToolSnapSeqRef.current
      ) {
        lastHandledToolSnapSeqRef.current = bState.toolSnapshotSeq;
        bootstrapBridge?.consumeToolSnapshot(bState.toolSnapshotSeq);
        const sc = bState.latestToolSnapshot;
        if (sc.deferredContent) {
          void transport.fetchStateViaRpc(sc.filePath ?? undefined);
        } else {
          applyServerSnapshot(sc);
        }
      }
    };

    const unsubBridge = bootstrapBridge ? bootstrapBridge.subscribe(processBridgeState) : null;

    void (async () => {
      await transport.start({ skipInitialFetch: hasBootHostFile });
      if (bootstrapBridge) {
        processBridgeState(bootstrapBridge.getState());
      } else if (initialHostFile) {
        await openHostFileDescriptor(initialHostFile, startSessionId);
      }
    })();

    return () => {
      clearDeferredTimer();
      unsubBridge?.();
      unsubHostConnected?.();
      void flushHostResourceWrite();
      mcpApp.removeEventListener('hostcontextchanged', onCtxChanged);
      transport.destroy();
      transportRef.current = null;
    };
  }, [
    mcpApp,
    bootConfig,
    bootstrapBridge,
    hostConnector,
    initialSnapshot?.sessionId,
    initialHostFile,
    applyServerSnapshot,
    handleSyncAck,
    openHostFileDescriptor,
    flushHostResourceWrite,
  ]);

  const handleFullContentUpdate = useCallback(
    (nextContent: string) => {
      setCjkRollback(null);
      if (snapshotRef.current?.lastAiEdit?.id) {
        setDismissedAiUndoId(snapshotRef.current.lastAiEdit.id);
      }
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
        nativeContextActive: false,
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
        nativeContextActive: false,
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
      nativeContextActive: false,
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
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'KeyO') {
        e.preventDefault();
        setTocOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleOptimizeCjk]);

  // Zero-typing-lag stats & TOC computation: immediate on doc switch, 180ms debounced during edits
  useEffect(() => {
    if (!snapshot?.hasActiveDocument) return;
    const curDocId = snapshot.docId;
    if (lastStatsDocIdRef.current !== curDocId) {
      lastStatsDocIdRef.current = curDocId;
      const computed = computeStatsAndTocMemoized(localContent);
      setDerivedDocMeta({
        docId: curDocId,
        stats: computed.stats,
        toc: computed.toc,
      });
      setWysiwygActiveHeadingIdx(-1);
      setSourceViewportLine(1);
      setTocJumpRequest(null);
      if (!tocPinnedRef.current) {
        setTocOpen(false);
      }
      return;
    }

    const timer = window.setTimeout(() => {
      const computed = computeStatsAndTocMemoized(localContent);
      setDerivedDocMeta({
        docId: curDocId,
        stats: computed.stats,
        toc: computed.toc,
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [snapshot?.hasActiveDocument, snapshot?.docId, localContent, computeStatsAndTocMemoized]);

  useEffect(() => {
    if (!snapshot?.hasActiveDocument || !snapshot.filePath) return;
    const pending = pendingOpenLineAnchorRef.current;
    if (!pending) return;
    if (!isSameDisplayPath(snapshot.filePath, pending.filePath)) return;

    pendingOpenLineAnchorRef.current = null;
    const curDocId = snapshot.docId;
    const lines = localContent.split(/\r?\n/);
    const clampedLine = Math.min(Math.max(1, pending.startLine), Math.max(1, lines.length));
    let snippet = (lines[clampedLine - 1] ?? '').trim();
    if (!snippet) {
      for (let delta = 1; delta <= 3 && !snippet; delta++) {
        snippet =
          (lines[clampedLine - 1 + delta] ?? '').trim() ||
          (lines[clampedLine - 1 - delta] ?? '').trim();
      }
    }
    const timer = window.setTimeout(() => {
      tocJumpSeqRef.current += 1;
      setTocJumpRequest({
        seq: tocJumpSeqRef.current,
        docId: curDocId,
        lineNumber: clampedLine,
        lineSnippet: snippet,
        totalLines: lines.length,
      });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [snapshot?.hasActiveDocument, snapshot?.docId, snapshot?.filePath, localContent]);

  const handleSelectTocHeading = useCallback((item: TocHeadingItem) => {
    const curDocId = snapshotRef.current?.docId ?? '';
    if (!curDocId) return;
    tocJumpSeqRef.current += 1;
    setTocJumpRequest({ seq: tocJumpSeqRef.current, docId: curDocId, item });
  }, []);

  const handleTocJumpHandled = useCallback(() => {
    setTocJumpRequest(null);
  }, []);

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

  // Scheme A: Fixed quotes are managed exclusively in the right-pane pinned strip
  // and injected via PreInvocation hook (eliminating one-way host pill resurrection).
  // Clear any leftover host pending context pills once when connected.
  useEffect(() => {
    if (!caps.canContext) return;
    void mcpApp.updateModelContext({ content: [] }).catch(() => undefined);
  }, [caps.canContext, mcpApp]);

  const handleSelectionChange = useCallback(
    (sel: SelectionInfo) => {
      setSelection(sel);
      const cur = snapshotRef.current;
      if (cur && cur.hasActiveDocument && cur.docId) {
        // Selection-only sync: omit `content` whenever server advertises `supportsSelectionOnlySync`
        // (gracefully falls back to full payload if talking to a pre-reload in-memory server process)
        transportRef.current?.scheduleSync({
          docId: cur.docId,
          ...(bootConfig.supportsSelectionOnlySync ? {} : { content: localContentRef.current }),
          expectedRevision: cur.revision,
          selection: sel,
          nativeContextActive: false,
        });
      }
    },
    [caps.canContext, bootConfig.supportsSelectionOnlySync]
  );

  const handlePinSelection = useCallback((sel: SelectionInfo) => {
    if (sel.isEmpty || !sel.text.trim()) return;
    void transportRef.current?.addPin(sel, false);
  }, []);

  const handleRemovePin = useCallback((pinId: string) => {
    void transportRef.current?.removePin(pinId, false);
  }, []);

  const handleClearPins = useCallback(() => {
    void transportRef.current?.clearPins(false);
  }, []);

  const handleJumpToPinnedQuote = useCallback((q: PinnedQuote) => {
    const cur = snapshotRef.current;
    if (q.filePath && !isSameDisplayPath(q.filePath, cur?.filePath)) {
      pendingOpenLineAnchorRef.current = {
        filePath: q.filePath,
        startLine: q.fromLine,
      };
      void transportRef.current?.openFile(q.filePath, { grantExternal: true });
      return;
    }
    if (!cur?.hasActiveDocument || !cur.docId) return;
    const lines = localContentRef.current.split(/\r?\n/);
    const clampedLine = Math.min(Math.max(1, q.fromLine), Math.max(1, lines.length));
    let snippet = (lines[clampedLine - 1] ?? '').trim();
    if (!snippet) {
      for (let delta = 1; delta <= 3 && !snippet; delta++) {
        snippet =
          (lines[clampedLine - 1 + delta] ?? '').trim() ||
          (lines[clampedLine - 1 - delta] ?? '').trim();
      }
    }
    tocJumpSeqRef.current += 1;
    setTocJumpRequest({
      seq: tocJumpSeqRef.current,
      docId: cur.docId,
      lineNumber: clampedLine,
      lineSnippet: snippet,
      totalLines: lines.length,
    });
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<AmarkSettings>) => {
    if (patch.defaultMode) {
      setMode(patch.defaultMode);
    }
    if (patch.locale) {
      setRoundtripGuardNotice((prev) => {
        if (!prev) return null;
        const check = assessWysiwygCompatibility(localContentRef.current, patch.locale);
        return check.safe ? null : (check.reason ?? getMessages(patch.locale).app.guardDefaultOpenReason);
      });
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

  const handleOpenStartChatModal = useCallback(
    (filePath: string | null, fileName: string, attachedSelection?: SelectionInfo | null) => {
      const cur = snapshotRef.current;
      if (cur?.hasActiveDocument && filePath && cur.filePath === filePath && cur.diskConflict) {
        setErrorBanner(cur.diskConflict.message);
        return;
      }
      const cleanSel =
        attachedSelection && !attachedSelection.isEmpty && attachedSelection.text.trim()
          ? attachedSelection
          : null;
      setStartChatTarget({
        filePath,
        fileName,
        preview: cur?.filePath === filePath ? (cur?.activeDocWorkspace ?? null) : null,
        selection: cleanSel,
      });
      if (filePath) {
        void transportRef.current
          ?.previewConversationWorkspace(filePath)
          .then((preview) => {
            if (!preview) return;
            setStartChatTarget((prev) =>
              prev && prev.filePath === filePath ? { ...prev, preview } : prev
            );
          })
          .catch(() => undefined);
      }
    },
    []
  );

  const handleRequestNewChatAsk = useCallback(
    (sel: SelectionInfo) => {
      const cur = snapshotRef.current;
      if (cur?.diskConflict) {
        setErrorBanner(cur.diskConflict.message);
        return;
      }
      const curLocale = cur?.settings?.locale ?? 'zh-CN';
      const msgDict = getMessages(curLocale);
      handleOpenStartChatModal(
        cur?.filePath ?? null,
        cur?.title || msgDict.app.currentDocFallback,
        sel
      );
    },
    [handleOpenStartChatModal]
  );

  const notifyOuterConversationActivated = useCallback(
    (conversationId?: string, openAuxPane = true) => {
      if (!conversationId) return;
      const payload = {
        type: 'amark:activated-conversation',
        conversationId,
        openAuxPane,
      };
      try {
        window.parent?.postMessage(payload, '*');
      } catch {
        // ignore sandbox postMessage restriction
      }
      try {
        if (window.top && window.top !== window.parent) {
          window.top.postMessage(payload, '*');
        }
      } catch {
        // ignore sandbox postMessage restriction
      }
    },
    []
  );

  const notifyOuterCreateConversation = useCallback(
    (req: {
      requestId?: string;
      workspaceName?: string;
      prompt?: string;
      autoSubmit?: boolean;
      openAuxPane?: boolean;
    }) => {
      const payload = {
        type: 'amark:create-conversation',
        ...(req.requestId ? { requestId: req.requestId } : {}),
        ...(req.workspaceName ? { workspaceName: req.workspaceName } : {}),
        prompt: req.prompt ?? '',
        autoSubmit: req.autoSubmit !== false,
        openAuxPane: req.openAuxPane !== false,
      };
      try {
        window.parent?.postMessage(payload, '*');
      } catch {
        // ignore sandbox postMessage restriction
      }
      try {
        if (window.top && window.top !== window.parent) {
          window.top.postMessage(payload, '*');
        }
      } catch {
        // ignore sandbox postMessage restriction
      }
    },
    []
  );

  const handleSubmitStartChatModal = useCallback(
    (filePath: string | null, prompt: string, modalSelection?: SelectionInfo | null) => {
      if (startingChatInFlightRef.current) return;
      startingChatInFlightRef.current = true;
      setStartingChat(true);
      const modalIsCrossWorkspace = startChatTargetRef.current?.preview?.isCrossWorkspace;
      void (async () => {
        try {
          const cur = snapshotRef.current;
          const curLocale = cur?.settings?.locale ?? 'zh-CN';
          const effectiveSel =
            modalSelection && !modalSelection.isEmpty && modalSelection.text.trim()
              ? modalSelection
              : null;
          const trimmedPrompt = prompt.trim();
          const finalPrompt =
            effectiveSel && trimmedPrompt
              ? `${stripLegacyAmarkEditTail(trimmedPrompt)} ${resolveActionLockedSuffix(
                  'ask',
                  curLocale
                )}`.trim()
              : trimmedPrompt;
          const isCrossWs = Boolean(
            modalIsCrossWorkspace ??
              (cur?.activeDocWorkspace?.isCrossWorkspace && !cur?.isArtifactFile)
          );

          if (cur && cur.hasActiveDocument && cur.docId && effectiveSel) {
            transportRef.current?.scheduleSync({
              docId: cur.docId,
              content: localContentRef.current,
              expectedRevision: cur.revision,
              selection: effectiveSel,
              nativeContextActive: false,
            });
            await transportRef.current?.flushPendingSync();
          }

          if (filePath || (caps.canMessage && finalPrompt.length > 0)) {
            const res = await transportRef.current?.startConversation({
              ...(filePath ? { filePath } : {}),
              prompt: finalPrompt,
              selection: effectiveSel,
              isCrossWorkspace: isCrossWs,
            });
            if (res) {
              setStartChatTarget(null);
              if (res.ok && res.conversationId) {
                notifyOuterConversationActivated(res.conversationId);
              } else if (res.ok && res.mode === 'theme_bridge') {
                notifyOuterCreateConversation({
                  requestId: res.themeCreateRequestId,
                  workspaceName: res.workspaceName,
                  prompt: finalPrompt,
                  autoSubmit: finalPrompt.length > 0,
                });
              }
              if (res.mode === 'fallback_handoff') {
                if (finalPrompt) {
                  try {
                    void navigator.clipboard?.writeText(finalPrompt);
                  } catch {
                    // clipboard optional
                  }
                }
                setActivatedChatBanner(
                  snapshotRef.current?.pendingGlobalHandoff ? null : res.message
                );
              } else if (res.message) {
                setActivatedChatBanner(res.message);
              }
              return;
            }
          }

          if (effectiveSel) {
            // Unmapped virtual buffer fallback (`antigravity-file://` outside workspace when host message unavailable)
            if (finalPrompt) {
              try {
                void navigator.clipboard?.writeText(finalPrompt);
              } catch {
                // clipboard optional
              }
            }
            await transportRef.current?.queueGlobalHandoff(
              finalPrompt || cur?.title || getMessages(curLocale).app.currentDocFallback,
              effectiveSel
            );
            setStartChatTarget(null);
          }
        } catch (err) {
          setErrorBanner(err instanceof Error ? err.message : String(err));
        } finally {
          startingChatInFlightRef.current = false;
          setStartingChat(false);
        }
      })();
    },
    [caps.canContext, caps.canMessage, notifyOuterConversationActivated, notifyOuterCreateConversation]
  );

  const handleQuickAiAction = useCallback(
    (
      actionKind: QuickAiActionKind,
      promptPrefix: string,
      sel: SelectionInfo,
      forceNewConversation?: boolean
    ) => {
      const cur = snapshotRef.current;
      if (cur?.diskConflict) {
        setErrorBanner(cur.diskConflict.message);
        return;
      }
      const curLocale = cur?.settings?.locale ?? 'zh-CN';
      const msgDict = getMessages(curLocale);
      const docLabel = cur?.filePath ?? cur?.title ?? msgDict.app.currentDocFallback;
      const quickTranslateDirective: PendingHookDirective | undefined =
        actionKind === 'quick_translate'
          ? {
              id: `dir_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
              kind: 'quick_translate',
              uiLocale: curLocale,
              targetLang: resolveEffectiveLocale(curLocale),
              createdAt: new Date().toISOString(),
            }
          : undefined;

      // Scheme B + Locked Button Tail (or invisible PreInvocation postscript for `quick_translate`):
      const msg = buildQuickAiChatMessage({
        actionKind,
        promptPrefix,
        doc: docLabel,
        fromLine: sel.fromLine,
        toLine: sel.toLine,
        revision: cur?.revision ?? 'rev-1',
        locale: curLocale,
      });

      const reverseActivate = Boolean(
        forceNewConversation ||
          !caps.canMessage ||
          (cur?.activeDocWorkspace?.isCrossWorkspace && !cur?.isArtifactFile)
      );

      if (!reverseActivate && caps.canMessage) {
        void (async () => {
          if (cur && cur.hasActiveDocument && cur.docId) {
            transportRef.current?.scheduleSync({
              docId: cur.docId,
              content: localContentRef.current,
              expectedRevision: cur.revision,
              selection: sel,
              nativeContextActive: false,
              forceSelectionInject: true,
              ...(quickTranslateDirective ? { pendingDirective: quickTranslateDirective } : {}),
            });
            await transportRef.current?.flushPendingSync();
          }
          await mcpApp.sendMessage({ role: 'user', content: [{ type: 'text', text: msg }] });
        })().catch((err) => setErrorBanner(err instanceof Error ? err.message : String(err)));
        return;
      }

      const handoffPrompt =
        actionKind === 'quick_translate'
          ? msg
          : `${stripLegacyAmarkEditTail(promptPrefix)} ${resolveActionLockedSuffix(
              actionKind,
              curLocale
            )}`.trim();

      const isCrossWs = Boolean(cur?.activeDocWorkspace?.isCrossWorkspace && !cur?.isArtifactFile);

      // Reverse-activate a workspace-matched new conversation via native `ui/message(target="new")` or ConversationBridge
      if (cur?.filePath || caps.canMessage) {
        if (startingChatInFlightRef.current) return;
        startingChatInFlightRef.current = true;
        void (async () => {
          try {
            if (cur && cur.hasActiveDocument && cur.docId) {
              transportRef.current?.scheduleSync({
                docId: cur.docId,
                content: localContentRef.current,
                expectedRevision: cur.revision,
                selection: sel,
                nativeContextActive: false,
              });
              await transportRef.current?.flushPendingSync();
            }
            const res = await transportRef.current?.startConversation({
              ...(cur?.filePath ? { filePath: cur.filePath } : {}),
              prompt: handoffPrompt,
              selection: sel,
              pendingDirective: quickTranslateDirective,
              isCrossWorkspace: isCrossWs,
            });
            if (res) {
              if (res.ok && res.conversationId) {
                notifyOuterConversationActivated(res.conversationId);
              } else if (res.ok && res.mode === 'theme_bridge') {
                notifyOuterCreateConversation({
                  requestId: res.themeCreateRequestId,
                  workspaceName: res.workspaceName,
                  prompt: handoffPrompt,
                  autoSubmit: handoffPrompt.length > 0,
                  openAuxPane: true,
                });
              }
              if (res.mode === 'fallback_handoff') {
                try {
                  void navigator.clipboard?.writeText(handoffPrompt);
                } catch {
                  // clipboard optional
                }
                setActivatedChatBanner(
                  snapshotRef.current?.pendingGlobalHandoff ? null : res.message
                );
              } else if (res.message) {
                setActivatedChatBanner(res.message);
              }
              return;
            }
            if (!cur?.filePath) {
              try {
                void navigator.clipboard?.writeText(handoffPrompt);
              } catch {
                // clipboard optional
              }
              await transportRef.current?.queueGlobalHandoff(
                handoffPrompt,
                sel,
                quickTranslateDirective
              );
            }
          } finally {
            startingChatInFlightRef.current = false;
          }
        })().catch((err) => setErrorBanner(err instanceof Error ? err.message : String(err)));
        return;
      }

      // Unmapped virtual buffer fallback:
      try {
        void navigator.clipboard?.writeText(handoffPrompt);
      } catch {
        // clipboard optional
      }
      void transportRef.current?.queueGlobalHandoff(handoffPrompt, sel, quickTranslateDirective);
    },
    [
      caps.canMessage,
      caps.canContext,
      mcpApp,
      notifyOuterConversationActivated,
      notifyOuterCreateConversation,
    ]
  );

  const handleRequestRefinedSelection = useCallback(
    (
      targetLang: TranslateTargetLang,
      styleId: RefinedStyleId,
      sel: SelectionInfo,
      forceNewConversation?: boolean
    ) => {
      const cur = snapshotRef.current;
      if (cur?.diskConflict || cur?.pendingProposal) {
        setErrorBanner(
          cur.diskConflict
            ? cur.diskConflict.message
            : getMessages(cur.settings?.locale).review.bannerTitle.replace(/\{[^}]+\}/g, '').trim()
        );
        return;
      }
      setPendingRefinedModal({
        scope: 'selection',
        targetLang,
        styleId,
        docId: cur?.docId,
        selection: sel,
        forceNewConversation,
      });
    },
    []
  );

  const handleRequestRefinedDocument = useCallback(
    (targetLang: TranslateTargetLang, styleId: RefinedStyleId) => {
      const cur = snapshotRef.current;
      if (cur?.diskConflict || cur?.pendingProposal) {
        setErrorBanner(
          cur.diskConflict
            ? cur.diskConflict.message
            : getMessages(cur.settings?.locale).review.bannerTitle.replace(/\{[^}]+\}/g, '').trim()
        );
        return;
      }
      setPendingRefinedModal({
        scope: 'document',
        targetLang,
        styleId,
        docId: cur?.docId,
      });
    },
    []
  );

  const handleRequestRefinedFromStartChatModal = useCallback(
    (
      target: StartConversationTarget,
      targetLang: TranslateTargetLang,
      styleId: RefinedStyleId,
      modalSelection?: SelectionInfo | null
    ) => {
      const cur = snapshotRef.current;
      const isTargetCurrentDoc = Boolean(
        cur?.hasActiveDocument && (!target.filePath || cur.filePath === target.filePath)
      );
      if (isTargetCurrentDoc && (cur?.diskConflict || cur?.pendingProposal)) {
        setErrorBanner(
          cur.diskConflict
            ? cur.diskConflict.message
            : getMessages(cur.settings?.locale).review.bannerTitle.replace(/\{[^}]+\}/g, '').trim()
        );
        return;
      }
      const cleanSel =
        modalSelection && !modalSelection.isEmpty && modalSelection.text.trim()
          ? modalSelection
          : null;
      setStartChatTarget(null);
      setPendingRefinedModal({
        scope: cleanSel ? 'selection' : 'document',
        targetLang,
        styleId,
        ...(isTargetCurrentDoc && cur?.docId ? { docId: cur.docId } : {}),
        ...(cleanSel ? { selection: cleanSel } : {}),
        forceNewConversation: true,
        targetFilePath: target.filePath,
        targetFileName: target.fileName,
        ...(typeof target.preview?.isCrossWorkspace === 'boolean'
          ? { targetIsCrossWorkspace: target.preview.isCrossWorkspace }
          : {}),
      });
    },
    []
  );

  const handleConfirmRefinedTranslate = useCallback(
    (choice: RefinedDeliveryChoice) => {
      const req = pendingRefinedModal;
      setPendingRefinedModal(null);
      if (!req) return;

      const cur = snapshotRef.current;
      const isTargetCurrentDoc = Boolean(
        cur?.hasActiveDocument && (!req.targetFilePath || cur.filePath === req.targetFilePath)
      );
      if (isTargetCurrentDoc) {
        if (!cur) return;
        if (req.docId && cur.docId !== req.docId) return;
        if (cur.diskConflict || cur.pendingProposal) return;
      } else if (!req.targetFilePath) {
        return;
      }

      const curLocale = cur?.settings?.locale ?? 'zh-CN';
      const msgDict = getMessages(curLocale);
      const effectiveFilePath = isTargetCurrentDoc
        ? (cur?.filePath ?? req.targetFilePath ?? null)
        : (req.targetFilePath ?? null);
      const docLabel = isTargetCurrentDoc
        ? (cur?.filePath ?? cur?.title ?? req.targetFileName ?? msgDict.app.currentDocFallback)
        : (req.targetFilePath ?? req.targetFileName ?? msgDict.app.currentDocFallback);
      const sel = req.selection;
      const currentRev = isTargetCurrentDoc ? (cur?.revision ?? 'rev-1') : 'rev-1';

      const directive: PendingHookDirective = {
        id: `dir_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        kind: req.scope === 'selection' ? 'refined_selection' : 'refined_document',
        targetSessionId: cur?.sessionId ?? 'default',
        baseRevision: currentRev,
        uiLocale: curLocale,
        targetLang: req.targetLang,
        styleId: req.styleId,
        deliveryChoice: choice,
        ...(cur?.settings?.translateGlossary?.trim()
          ? { customGlossary: cur.settings.translateGlossary.trim() }
          : {}),
        createdAt: new Date().toISOString(),
      };

      const msg = buildRefinedTranslateVisibleMessage({
        scope: req.scope,
        targetLang: req.targetLang,
        styleId: req.styleId,
        deliveryChoice: choice,
        doc: docLabel,
        fromLine: sel?.fromLine,
        toLine: sel?.toLine,
        revision: currentRev,
        uiLocale: curLocale,
      });

      const isCrossWs = Boolean(
        req.targetIsCrossWorkspace ??
          (isTargetCurrentDoc && cur?.activeDocWorkspace?.isCrossWorkspace && !cur?.isArtifactFile)
      );

      const reverseActivate = Boolean(
        req.forceNewConversation || !isTargetCurrentDoc || !caps.canMessage || isCrossWs
      );

      if (!reverseActivate && caps.canMessage && isTargetCurrentDoc && cur) {
        void (async () => {
          if (cur.hasActiveDocument && cur.docId) {
            transportRef.current?.scheduleSync({
              docId: cur.docId,
              content: localContentRef.current,
              expectedRevision: cur.revision,
              ...(req.scope === 'selection' && sel
                ? { selection: sel, forceSelectionInject: true }
                : {}),
              nativeContextActive: false,
              pendingDirective: directive,
            });
            await transportRef.current?.flushPendingSync();
          }
          await mcpApp.sendMessage({ role: 'user', content: [{ type: 'text', text: msg }] });
        })().catch((err) => setErrorBanner(err instanceof Error ? err.message : String(err)));
        return;
      }

      const fallbackSel: SelectionInfo = sel ?? {
        text: '',
        isEmpty: true,
        fromLine: 1,
        toLine: isTargetCurrentDoc
          ? Math.max(1, localContentRef.current.split('\n').length)
          : 1,
        mode,
      };

      if (effectiveFilePath || caps.canMessage) {
        if (startingChatInFlightRef.current) return;
        startingChatInFlightRef.current = true;
        void (async () => {
          try {
            if (isTargetCurrentDoc && cur?.hasActiveDocument && cur.docId) {
              transportRef.current?.scheduleSync({
                docId: cur.docId,
                content: localContentRef.current,
                expectedRevision: cur.revision,
                ...(req.scope === 'selection' && sel ? { selection: sel } : {}),
                nativeContextActive: false,
              });
              await transportRef.current?.flushPendingSync();
            }
            const res = await transportRef.current?.startConversation({
              ...(effectiveFilePath ? { filePath: effectiveFilePath } : {}),
              prompt: msg,
              selection: fallbackSel,
              pendingDirective: directive,
              isCrossWorkspace: isCrossWs,
            });
            if (res) {
              if (res.ok && res.conversationId) {
                notifyOuterConversationActivated(res.conversationId);
              } else if (res.ok && res.mode === 'theme_bridge') {
                notifyOuterCreateConversation({
                  requestId: res.themeCreateRequestId,
                  workspaceName: res.workspaceName,
                  prompt: msg,
                  autoSubmit: msg.length > 0,
                  openAuxPane: true,
                });
              }
              if (res.mode === 'fallback_handoff') {
                try {
                  void navigator.clipboard?.writeText(msg);
                } catch {
                  // clipboard optional
                }
                setActivatedChatBanner(
                  snapshotRef.current?.pendingGlobalHandoff ? null : res.message
                );
              } else if (res.message) {
                setActivatedChatBanner(res.message);
              }
              return;
            }
            if (!effectiveFilePath) {
              try {
                void navigator.clipboard?.writeText(msg);
              } catch {
                // clipboard optional
              }
              await transportRef.current?.queueGlobalHandoff(msg, fallbackSel, directive);
            }
          } finally {
            startingChatInFlightRef.current = false;
          }
        })().catch((err) => setErrorBanner(err instanceof Error ? err.message : String(err)));
        return;
      }

      try {
        void navigator.clipboard?.writeText(msg);
      } catch {
        // clipboard optional
      }
      void transportRef.current?.queueGlobalHandoff(msg, fallbackSel, directive);
    },
    [
      pendingRefinedModal,
      caps.canMessage,
      caps.canContext,
      mcpApp,
      mode,
      notifyOuterConversationActivated,
      notifyOuterCreateConversation,
    ]
  );

  const handleBackToWorkspace = useCallback(() => {
    lastHostMountCompletedAtRef.current = 0;
    const closingPath = snapshotRef.current?.filePath ?? null;
    setLastClosedFilePath(closingPath);
    void flushHostResourceWrite();
    setSelection(null);
    setCjkRollback(null);
    void transportRef.current?.closeToWorkspace();
  }, [flushHostResourceWrite]);

  const handleToggleSettings = useCallback(() => {
    setSettingsOpen((v) => !v);
  }, []);

  const handleToggleToc = useCallback(() => {
    setTocOpen((v) => !v);
  }, []);

  const handleToggleTocPin = useCallback(() => {
    setTocPinned((v) => !v);
  }, []);

  const handleCloseToc = useCallback(() => {
    setTocOpen(false);
  }, []);

  const handleOpenFileFromToolbar = useCallback((targetFilePath: string) => {
    void transportRef.current?.openFile(targetFilePath);
  }, []);

  const handleSaveCopyFromToolbar = useCallback((targetPath: string) => {
    const docId = snapshotRef.current?.docId;
    if (docId) {
      void transportRef.current?.saveCopy(docId, targetPath);
    }
  }, []);

  const handleStartChatFromToolbar = useCallback(() => {
    const cur = snapshotRef.current;
    if (!cur?.filePath) return;
    const sel = selectionRef.current;
    const liveSel = sel && !sel.isEmpty && sel.text.trim() ? sel : null;
    handleOpenStartChatModal(cur.filePath, cur.title, liveSel);
  }, [handleOpenStartChatModal]);

  const emptyArtifactsRef = useRef<NonNullable<DocumentSnapshot['sessionArtifacts']>>([]);

  const canRollbackCjk = Boolean(
    cjkRollback &&
      snapshot?.hasActiveDocument &&
      cjkRollback.docId === snapshot.docId &&
      localContent === cjkRollback.afterContent
  );

  const canUndoAiEdit = Boolean(
    snapshot?.hasActiveDocument &&
      snapshot.lastAiEdit &&
      snapshot.lastAiEdit.id !== dismissedAiUndoId &&
      snapshot.revision === snapshot.lastAiEdit.afterRevision &&
      !snapshot.pendingProposal
  );

  const pinnedQuotes = snapshot?.pinnedQuotes ?? [];
  const hasLiveSelection = Boolean(selection && !selection.isEmpty && selection.text.trim());

  const currentSyncedDocMeta = useMemo(() => {
    const activeDocId = snapshot?.hasActiveDocument ? snapshot.docId : '';
    if (!activeDocId) {
      return { stats: computeDocumentStats(''), toc: [] as TocHeadingItem[] };
    }
    if (derivedDocMeta.docId === activeDocId) {
      return { stats: derivedDocMeta.stats, toc: derivedDocMeta.toc };
    }
    // Zero-frame-flash fallback on the initial render of a newly opened document (memo-shared with useEffect)
    return computeStatsAndTocMemoized(localContent);
  }, [snapshot?.hasActiveDocument, snapshot?.docId, derivedDocMeta, localContent, computeStatsAndTocMemoized]);

  const liveStats = useMemo<DocumentStats>(() => {
    if (!selection || selection.isEmpty || !selection.text.trim()) {
      return currentSyncedDocMeta.stats;
    }
    const cappedSel =
      selection.text.length > 200_000 ? selection.text.slice(0, 200_000) : selection.text;
    const selCounts = countTextUnits(cappedSel);
    return {
      ...currentSyncedDocMeta.stats,
      selectionUnits: selCounts.totalUnits,
      selectionNonWhitespaceChars: selCounts.nonWhitespaceChars,
    };
  }, [currentSyncedDocMeta.stats, selection]);

  const tocItems = currentSyncedDocMeta.toc;
  const activeTocIndex = useMemo(() => {
    if (tocItems.length === 0) return -1;
    if (mode === 'wysiwyg') {
      if (wysiwygActiveHeadingIdx >= 0 && wysiwygActiveHeadingIdx < tocItems.length) {
        return wysiwygActiveHeadingIdx;
      }
      if (selection && !selection.isEmpty && selection.fromLine > 1) {
        return findActiveTocIndexByLine(tocItems, selection.fromLine);
      }
      return -1;
    }
    return findActiveTocIndexByLine(tocItems, sourceViewportLine);
  }, [tocItems, mode, wysiwygActiveHeadingIdx, selection, sourceViewportLine]);

  const activeHeadingText = activeTocIndex >= 0 ? tocItems[activeTocIndex]?.text ?? null : null;

  const activeSettings: AmarkSettings = snapshot?.settings ?? DEFAULT_AMARK_SETTINGS;
  const m = getMessages(activeSettings.locale);

  const renderPinnedBar = () => {
    if (pinnedQuotes.length === 0) return null;
    return (
      <div className="vmark-pinned-strip">
        <div className="vmark-pinned-list">
          <span className="vmark-pinned-head" title={m.app.pinnedStripTitle}>
            <Pin size={11} />
            <span>{formatMsg(m.app.pinnedStripHead, { count: pinnedQuotes.length })}</span>
          </span>
          {pinnedQuotes.map((q) => {
            const normalized = q.text.replace(/\s+/g, ' ');
            const snippet = normalized.slice(0, 18);
            return (
              <span
                key={q.id}
                className="vmark-pinned-chip"
                title={`${q.docTitle} (L${q.fromLine}-L${q.toLine})\n${q.text}`}
              >
                <span
                  className="vmark-pinned-chip-jump"
                  onClick={() => handleJumpToPinnedQuote(q)}
                >
                  #{q.index} L{q.fromLine}-{q.toLine} “{snippet}
                  {normalized.length > 18 ? '…' : ''}”
                </span>
                <button
                  type="button"
                  className="vmark-pinned-chip-del"
                  onClick={() => handleRemovePin(q.id)}
                  title={m.app.removePinTitle}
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
          {m.app.clearPinsBtn}
        </button>
      </div>
    );
  };

  if (!snapshot) {
    return (
      <I18nProvider
        locale={activeSettings.locale}
        deAiPrompt={activeSettings.deAiPrompt}
        expandPrompt={activeSettings.expandPrompt}
        reformatPresetId={activeSettings.reformatPresetId}
      >
        <div className="vmark-shell">
          <div className="vmark-loading">
            <div>{m.app.connectingWorkspace}</div>
            {loadingSlow && (
              <>
                <div className="vmark-loading-hint">{m.app.connectingSlowHint}</div>
                {errorBanner && <div className="vmark-loading-error">{errorBanner}</div>}
                <button
                  type="button"
                  className="vmark-btn"
                  disabled={retryingConnect}
                  onClick={handleRetryConnect}
                >
                  <RefreshCw size={12} />
                  <span>
                    {retryingConnect ? m.app.connectingRetryingBtn : m.app.connectingRetryBtn}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </I18nProvider>
    );
  }

  if (settingsOpen) {
    return (
      <I18nProvider
        locale={activeSettings.locale}
        deAiPrompt={activeSettings.deAiPrompt}
        expandPrompt={activeSettings.expandPrompt}
        reformatPresetId={activeSettings.reformatPresetId}
      >
        <div className="vmark-shell" data-font-size={activeSettings.editorFontSize}>
          {errorBanner && <div className="vmark-alert-warn">⚠️ {errorBanner}</div>}
          <SettingsPanel
            settings={activeSettings}
            effectiveTheme={effectiveTheme}
            effectiveSkin={effectiveSkin}
            chuanbanThemeActive={isChuanbanThemeActive}
            hostSkinSynced={hostSynced}
            workspaceRoot={snapshot.workspace.workspaceRoot}
            transportKind={transportKind}
            updateStatus={snapshot.updateStatus ?? null}
            onClose={() => setSettingsOpen(false)}
            onUpdateSettings={handleUpdateSettings}
            onPluginUpdate={(action) => void transportRef.current?.runPluginUpdate(action, true)}
          />
          {renderPinnedBar()}
        </div>
      </I18nProvider>
    );
  }

  if (!snapshot.hasActiveDocument) {
    return (
      <I18nProvider
        locale={activeSettings.locale}
        deAiPrompt={activeSettings.deAiPrompt}
        expandPrompt={activeSettings.expandPrompt}
        reformatPresetId={activeSettings.reformatPresetId}
      >
        <div className="vmark-shell" data-font-size={activeSettings.editorFontSize}>
          {errorBanner && <div className="vmark-alert-warn">⚠️ {errorBanner}</div>}
          {activatedChatBanner && (
            <div className="vmark-global-handoff-banner">
              <div style={{ minWidth: 0 }}>
                <span>✦ {activatedChatBanner}</span>
              </div>
              <button
                type="button"
                className="vmark-btn"
                style={{ height: 22, fontSize: 11, flexShrink: 0 }}
                onClick={() => setActivatedChatBanner(null)}
              >
                <X size={11} />
              </button>
            </div>
          )}
          {snapshot.pendingGlobalHandoff && (
            <div className="vmark-global-handoff-banner">
              <div style={{ minWidth: 0 }}>
                <strong>{m.app.handoffTitle}</strong>
                <span>
                  {formatMsg(m.app.handoffBodyPrefix, {
                    prompt: snapshot.pendingGlobalHandoff.promptPrefix,
                    from: snapshot.pendingGlobalHandoff.fromLine,
                    to: snapshot.pendingGlobalHandoff.toLine,
                  })}
                  <strong>{m.app.handoffBodyNewChat}</strong>
                  {m.app.handoffBodySuffix}
                </span>
              </div>
              <button
                type="button"
                className="vmark-btn"
                style={{ height: 22, fontSize: 11, flexShrink: 0 }}
                onClick={() => void transportRef.current?.clearGlobalHandoff()}
              >
                {m.toolbar.cancelBtn}
              </button>
            </div>
          )}
          <WorkspaceHome
            workspace={snapshot.workspace}
            recentFiles={snapshot.recentFiles}
            externalRecentFiles={snapshot.externalRecentFiles ?? []}
            sessionArtifacts={snapshot.sessionArtifacts ?? []}
            lastHostFile={lastHostFile}
            lastClosedFilePath={lastClosedFilePath}
            transportKind={transportKind}
            settingsOpen={settingsOpen}
            hasUpdate={Boolean(snapshot.updateStatus?.hasUpdate)}
            latestVersion={snapshot.updateStatus?.latestVersion}
            onToggleSettings={() => setSettingsOpen((v) => !v)}
            onBrowseDir={(dirPath) => {
              setLastClosedFilePath(null);
              void transportRef.current?.browseDir(dirPath);
            }}
            onSetGlobalWorkspace={(opts) => {
              setLastClosedFilePath(null);
              void transportRef.current?.setGlobalWorkspace(opts);
            }}
            onProbePath={(rawInput) =>
              transportRef.current
                ? transportRef.current.probePathInput(rawInput)
                : Promise.resolve(null)
            }
            onOpenFile={(filePath, opts) => {
              setLastClosedFilePath(null);
              if (opts?.lineAnchor?.startLine) {
                pendingOpenLineAnchorRef.current = {
                  filePath,
                  startLine: opts.lineAnchor.startLine,
                };
              } else {
                pendingOpenLineAnchorRef.current = null;
              }
              void transportRef.current?.openFile(filePath, {
                grantExternal: opts?.grantExternal,
              });
            }}
            onReopenHostFile={(hf) => void openHostFileDescriptor(hf)}
            onCreateFile={(fileName, dirPath) =>
              void transportRef.current?.createFile(fileName, dirPath)
            }
            onRequestStartChat={handleOpenStartChatModal}
          />
          <TranslateConfirmModal
            request={pendingRefinedModal}
            onConfirm={handleConfirmRefinedTranslate}
            onCancel={() => setPendingRefinedModal(null)}
          />
          <StartConversationModal
            target={startChatTarget}
            submitting={startingChat}
            canHostMessage={caps.canMessage}
            canBridgeCreate={Boolean(snapshot.canCreateConversation)}
            canThemeBridgeCreate={Boolean(snapshot.themeBridgeCreateReady)}
            canRefinedTranslate={Boolean(startChatTarget?.filePath)}
            onSubmit={handleSubmitStartChatModal}
            onRequestRefinedTranslate={handleRequestRefinedFromStartChatModal}
            onCancel={() => setStartChatTarget(null)}
          />
          {renderPinnedBar()}
        </div>
      </I18nProvider>
    );
  }

  return (
    <I18nProvider
      locale={activeSettings.locale}
      deAiPrompt={activeSettings.deAiPrompt}
      expandPrompt={activeSettings.expandPrompt}
      reformatPresetId={activeSettings.reformatPresetId}
    >
      <div className="vmark-shell" data-font-size={activeSettings.editorFontSize}>
        <TopToolbar
          title={snapshot.title}
          filePath={snapshot.filePath}
          isExternalPath={snapshot.isExternalPath}
          isArtifactFile={snapshot.isArtifactFile}
          sessionArtifacts={snapshot.sessionArtifacts ?? emptyArtifactsRef.current}
          revision={snapshot.revision}
          dirty={snapshot.dirty}
          saving={snapshot.saving}
          mode={mode}
          transportKind={transportKind}
          canRollbackCjk={canRollbackCjk}
          canRefinedTranslate={!snapshot.diskConflict && !snapshot.pendingProposal}
          settingsOpen={settingsOpen}
          hasUpdate={Boolean(snapshot.updateStatus?.hasUpdate)}
          latestVersion={snapshot.updateStatus?.latestVersion}
          onToggleSettings={handleToggleSettings}
          onModeChange={handleModeSwitch}
          onOptimizeCjk={handleOptimizeCjk}
          onRollbackCjk={handleRollbackCjk}
          onRequestRefinedDocument={handleRequestRefinedDocument}
          onBackToWorkspace={handleBackToWorkspace}
          onOpenFile={handleOpenFileFromToolbar}
          onSaveCopy={handleSaveCopyFromToolbar}
          onRequestStartChat={snapshot.filePath ? handleStartChatFromToolbar : undefined}
          onToggleToc={handleToggleToc}
        />

        {renderPinnedBar()}

        {errorBanner && <div className="vmark-alert-warn">⚠️ {errorBanner}</div>}
        {activatedChatBanner && (
          <div className="vmark-global-handoff-banner">
            <div style={{ minWidth: 0 }}>
              <span>✦ {activatedChatBanner}</span>
            </div>
            <button
              type="button"
              className="vmark-btn"
              style={{ height: 22, fontSize: 11, flexShrink: 0 }}
              onClick={() => setActivatedChatBanner(null)}
            >
              <X size={11} />
            </button>
          </div>
        )}
        {roundtripGuardNotice && (
          <div className="vmark-guard-banner">
            <span>{formatMsg(m.app.guardBannerPrefix, { reason: roundtripGuardNotice })}</span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {mode === 'source' && (
                <button
                  type="button"
                  className="vmark-btn"
                  style={{ height: 20, fontSize: 10.5, padding: '0 6px' }}
                  onClick={() => {
                    setRoundtripGuardNotice(null);
                    setMode('wysiwyg');
                  }}
                >
                  {m.app.guardSwitchAnywayBtn}
                </button>
              )}
              <button
                type="button"
                className="vmark-btn"
                style={{ height: 20, fontSize: 10.5, padding: '0 6px' }}
                onClick={() => setRoundtripGuardNotice(null)}
              >
                {m.app.guardDismissBtn}
              </button>
            </div>
          </div>
        )}
        {canUndoAiEdit && snapshot.lastAiEdit && (
          <div className="vmark-ai-undo-strip">
            <span className="vmark-ai-undo-text">
              {formatMsg(m.review.aiAppliedNotice, { summary: snapshot.lastAiEdit.summary })}
            </span>
            <div className="vmark-ai-undo-actions">
              <button
                type="button"
                className="vmark-btn vmark-btn-primary"
                style={{ height: 22, fontSize: 11, padding: '0 8px' }}
                title={m.review.aiUndoTip}
                onClick={() =>
                  void transportRef.current?.reviewProposal(snapshot.docId, 'undo_ai')
                }
              >
                ↩ {m.review.aiUndoBtn}
              </button>
              <button
                type="button"
                className="vmark-btn"
                style={{ height: 22, width: 22, padding: 0, justifyContent: 'center' }}
                onClick={() =>
                  void transportRef.current?.reviewProposal(snapshot.docId, 'dismiss_ai_undo')
                }
                aria-label={m.toolbar.cancelBtn}
              >
                <X size={11} />
              </button>
            </div>
          </div>
        )}
        {snapshot.pendingGlobalHandoff && (
          <div className="vmark-global-handoff-banner">
            <div style={{ minWidth: 0 }}>
              <strong>{m.app.handoffTitle}</strong>
              <span>
                {formatMsg(m.app.handoffBodyPrefix, {
                  prompt: snapshot.pendingGlobalHandoff.promptPrefix,
                  from: snapshot.pendingGlobalHandoff.fromLine,
                  to: snapshot.pendingGlobalHandoff.toLine,
                })}
                <strong>{m.app.handoffBodyNewChat}</strong>
                {m.app.handoffBodySuffix}
              </span>
            </div>
            <button
              type="button"
              className="vmark-btn"
              style={{ height: 22, fontSize: 11, flexShrink: 0 }}
              onClick={() => void transportRef.current?.clearGlobalHandoff()}
            >
              {m.toolbar.cancelBtn}
            </button>
          </div>
        )}
        {(snapshot.diskConflict || snapshot.externalModified) && (
          <div className="vmark-conflict-banner">
            <div className="vmark-conflict-text">
              <strong>{m.app.conflictTitle}</strong>
              <span>{snapshot.diskConflict?.message ?? m.app.conflictDefaultBody}</span>
            </div>
            <div className="vmark-conflict-actions">
              <button
                type="button"
                className="vmark-btn vmark-btn-primary"
                onClick={() =>
                  void transportRef.current?.resolveDiskConflict(snapshot.docId, 'keep_local')
                }
              >
                {m.app.conflictKeepLocalBtn}
              </button>
              <button
                type="button"
                className="vmark-btn"
                onClick={() =>
                  void transportRef.current?.resolveDiskConflict(snapshot.docId, 'load_disk')
                }
              >
                {m.app.conflictLoadDiskBtn}
              </button>
              <button
                type="button"
                className="vmark-btn"
                onClick={() =>
                  void transportRef.current?.saveCopy(
                    snapshot.docId,
                    `${snapshot.title.replace(/\.[^.]+$/, '')}${m.app.conflictBackupSuffix}`
                  )
                }
              >
                {m.app.conflictSaveCopyBtn}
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

        <div className="vmark-stage-frame">
          {hasLiveSelection && selection && (
            <div className="vmark-live-glow-wrap">
              <div className="vmark-live-glow-pill" title={m.app.liveSelectionTitle}>
                <span className="vmark-live-orb" />
                <span className="vmark-live-tag">
                  {caps.canMessage ? m.app.liveSelectionTag : m.app.liveSelectionStandaloneTag}
                </span>
                <span className="vmark-live-preview">
                  "{summarizeSelectionHeadTail(selection.text, 12)}"
                </span>
                <span className="vmark-live-meta">
                  {formatMsg(
                    caps.canMessage ? m.app.liveSelectionMeta : m.app.liveSelectionStandaloneMeta,
                    {
                      count: liveStats.selectionUnits || selection.text.trim().length,
                    }
                  )}
                </span>
                {caps.canMessage ? (
                  <button
                    type="button"
                    className="vmark-live-pin-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handlePinSelection(selection)}
                    title={m.app.livePinTitle}
                  >
                    <Pin size={10} />
                    <span>{m.floatingAi.pinButton}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="vmark-live-pin-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleRequestNewChatAsk(selection)}
                    title={m.startChat.askNewWindowTip}
                  >
                    <MessageSquarePlus size={10} />
                    <span>+ {m.startChat.askNewWindowBadge}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          <div
            className="vmark-editor-stage"
            data-typo-template={activeSettings.cjkTemplateId ?? 'vmark-default'}
            lang={
              activeSettings.cjkTemplateId === 'ja-standard' ||
              activeSettings.cjkTemplateId === 'ja-novel'
                ? 'ja'
                : activeSettings.cjkTemplateId === 'english-prose'
                  ? 'en'
                  : undefined
            }
          >
            {mode === 'wysiwyg' ? (
              <WysiwygCanvas
                key={snapshot.docId}
                docId={snapshot.docId}
                filePath={snapshot.filePath}
                sessionId={snapshot.sessionId}
                wsPort={bootConfig.wsPort}
                mediaToken={bootConfig.mediaToken}
                wsToken={bootConfig.wsToken}
                fullMarkdown={localContent}
                bodyMarkdown={fmSplit.body}
                cjkVisualSpacing={activeSettings.cjkVisualSpacing}
                tocItems={tocItems}
                jumpRequest={tocJumpRequest}
                onJumpHandled={handleTocJumpHandled}
                onActiveHeadingIndexChange={setWysiwygActiveHeadingIdx}
                onReadMediaFallback={(params) =>
                  transportRef.current
                    ? transportRef.current.readMediaFallback(params)
                    : Promise.resolve({ ok: false, error: 'Transport not ready' })
                }
                onReadCanvasFallback={(params) =>
                  transportRef.current
                    ? transportRef.current.readCanvasFallback(params)
                    : Promise.resolve({ ok: false, error: 'Transport not ready' })
                }
                onReadVendorChunkFallback={(asset, chunkIndex) =>
                  transportRef.current
                    ? transportRef.current.readVendorChunkFallback(asset, chunkIndex)
                    : Promise.resolve({ ok: false, error: 'Transport not ready' })
                }
                onBodyChange={handleBodyChange}
                onSelectionChange={handleSelectionChange}
                canPinSelection={caps.canMessage}
                onPinSelection={handlePinSelection}
                onQuickAiAction={handleQuickAiAction}
                onRequestRefinedSelection={handleRequestRefinedSelection}
                onRequestNewChatAsk={handleRequestNewChatAsk}
              />
            ) : (
              <SourceCanvas
                docId={snapshot.docId}
                fullMarkdown={localContent}
                jumpRequest={tocJumpRequest}
                onJumpHandled={handleTocJumpHandled}
                onViewportLineChange={setSourceViewportLine}
                onFullChange={handleFullContentUpdate}
                onSelectionChange={handleSelectionChange}
                canPinSelection={caps.canMessage}
                onPinSelection={handlePinSelection}
                onQuickAiAction={handleQuickAiAction}
                onRequestRefinedSelection={handleRequestRefinedSelection}
                onRequestNewChatAsk={handleRequestNewChatAsk}
              />
            )}
          </div>
        </div>

        <TocOutlinePanel
          open={tocOpen}
          pinned={tocPinned}
          items={tocItems}
          activeIndex={activeTocIndex}
          onTogglePin={handleToggleTocPin}
          onClose={handleCloseToc}
          onSelectHeading={handleSelectTocHeading}
        />

        <TranslateConfirmModal
          request={pendingRefinedModal}
          onConfirm={handleConfirmRefinedTranslate}
          onCancel={() => setPendingRefinedModal(null)}
        />

        <StartConversationModal
          target={startChatTarget}
          submitting={startingChat}
          canHostMessage={caps.canMessage}
          canBridgeCreate={Boolean(snapshot.canCreateConversation)}
          canThemeBridgeCreate={Boolean(snapshot.themeBridgeCreateReady)}
          canRefinedTranslate={
            startChatTarget?.filePath && startChatTarget.filePath !== snapshot.filePath
              ? true
              : !snapshot.diskConflict && !snapshot.pendingProposal
          }
          onSubmit={handleSubmitStartChatModal}
          onRequestRefinedTranslate={handleRequestRefinedFromStartChatModal}
          onCancel={() => setStartChatTarget(null)}
        />

        <EditorStatusBar
          stats={liveStats}
          tocCount={tocItems.length}
          tocOpen={tocOpen}
          activeHeadingText={activeHeadingText}
          onToggleToc={handleToggleToc}
        />
      </div>
    </I18nProvider>
  );
};
