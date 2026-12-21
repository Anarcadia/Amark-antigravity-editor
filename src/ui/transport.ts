import { z } from 'zod';
import type { App } from '@modelcontextprotocol/ext-apps';
import type {
  AmarkSettings,
  BootConfig,
  DocumentSnapshot,
  NativeNewConversationPrepared,
  PathProbeResult,
  PendingHookDirective,
  SelectionInfo,
  StartConversationResult,
  StartupDiagnosticPayload,
  TransportKind,
  WorkspaceProjectPreview,
  WsClientMessage,
  WsServerMessage,
} from '../shared/protocol.js';

export interface SnapshotDeliveryMeta {
  isSelfEcho?: boolean;
}

export interface SyncAckInfo {
  docId: string;
  revision: string;
  dirty: boolean;
}

export interface TransportCallbacks {
  onSnapshot: (snapshot: DocumentSnapshot, meta?: SnapshotDeliveryMeta) => void;
  onSyncAck?: (ack: SyncAckInfo) => void;
  onTransportKind: (kind: TransportKind) => void;
  onError: (message: string) => void;
}

function makeClientId(): string {
  return `cli_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
}

function parseRevisionNumber(rev?: string | null): number | null {
  if (!rev) return null;
  const m = /^rev-(\d+)$/.exec(rev.trim());
  return m ? Number(m[1]) : null;
}

interface WsSyncAckResolution {
  ok: boolean;
  conflict?: boolean;
  revision?: string;
  dirty?: boolean;
  snapshot?: DocumentSnapshot;
}

export class AdaptiveEditorTransport {
  private readonly app: App;
  private readonly boot: BootConfig;
  private readonly cb: TransportCallbacks;
  private readonly clientId: string = makeClientId();

  private sessionId: string | undefined;
  private explicitSessionBound = false;
  private connectingWs = false;
  private startPromise: Promise<void> | null = null;
  private ws: WebSocket | null = null;
  private wsReady = false;
  private destroyed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private wsConnectMs = 0;
  private initialWsFailed = false;
  private readonly isHostConnected?: () => boolean;
  private pendingStartupDiag: StartupDiagnosticPayload | null = null;

  private readonly lastKnownRevisions = new Map<string, string>();
  private readonly selfAuthoredRevisions = new Set<string>();
  private readonly inFlightSyncCounts = new Map<string, number>();
  private readonly pendingWsAckResolvers = new Map<
    string,
    (res: WsSyncAckResolution) => void
  >();
  private readonly pendingWsRpcResolvers = new Map<
    string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private syncDrainInFlight = false;
  private syncDrainPromise: Promise<void> | null = null;
  private pendingSyncArgs: {
    sessionId?: string;
    docId: string;
    content?: string;
    expectedRevision?: string;
    selection?: SelectionInfo | null;
    nativeContextActive?: boolean;
    forceSelectionInject?: boolean;
    pendingDirective?: PendingHookDirective | null;
  } | null = null;
  private syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private activeMediaRpcCount = 0;
  private mediaRpcQueue: Array<() => void> = [];

  constructor(
    app: App,
    boot: BootConfig,
    initialSessionId: string | undefined,
    cb: TransportCallbacks,
    opts?: { isHostConnected?: () => boolean }
  ) {
    this.app = app;
    this.boot = boot;
    this.explicitSessionBound = Boolean(initialSessionId);
    this.sessionId = initialSessionId || boot.defaultSessionId;
    this.cb = cb;
    this.isHostConnected = opts?.isHostConnected;
  }

  getStartupTransportMeta(): { wsConnectMs: number; initialWsFailed: boolean } {
    return {
      wsConnectMs: this.wsConnectMs,
      initialWsFailed: this.initialWsFailed,
    };
  }

  reportStartupDiagnostic(diagnostic: StartupDiagnosticPayload): void {
    if (this.destroyed) return;
    if (this.sendWs({ type: 'startup_diag', diagnostic })) {
      this.pendingStartupDiag = null;
      return;
    }
    this.pendingStartupDiag = diagnostic;
  }

  getClientId(): string {
    return this.clientId;
  }

  getSessionId(): string | undefined {
    return this.sessionId;
  }

  hasUnsentSyncFor(docId: string): boolean {
    if (!docId) return false;
    if (this.pendingSyncArgs && this.pendingSyncArgs.docId === docId) {
      return true;
    }
    return (this.inFlightSyncCounts.get(docId) ?? 0) > 0;
  }

  private incrementInFlightSync(docId: string): void {
    if (!docId) return;
    this.inFlightSyncCounts.set(docId, (this.inFlightSyncCounts.get(docId) ?? 0) + 1);
  }

  private decrementInFlightSync(docId: string): void {
    if (!docId) return;
    const next = (this.inFlightSyncCounts.get(docId) ?? 0) - 1;
    if (next <= 0) {
      this.inFlightSyncCounts.delete(docId);
    } else {
      this.inFlightSyncCounts.set(docId, next);
    }
  }

  private markSelfAuthoredRevision(docId: string, revision: string): void {
    if (!docId || !revision) return;
    const key = `${docId}:${revision}`;
    this.selfAuthoredRevisions.add(key);
    if (this.selfAuthoredRevisions.size > 256) {
      const oldest = this.selfAuthoredRevisions.values().next().value;
      if (oldest !== undefined) {
        this.selfAuthoredRevisions.delete(oldest);
      }
    }
  }

  private isSelfAuthoredRevision(docId: string, revision: string): boolean {
    if (!docId || !revision) return false;
    return this.selfAuthoredRevisions.has(`${docId}:${revision}`);
  }

  private recordSnapshotRevision(snap: DocumentSnapshot): void {
    if (snap.hasActiveDocument && snap.docId && snap.revision) {
      this.lastKnownRevisions.set(snap.docId, snap.revision);
    }
  }

  private deliverSnapshot(snap: DocumentSnapshot, meta?: SnapshotDeliveryMeta): void {
    if (
      this.explicitSessionBound &&
      this.sessionId &&
      snap.sessionId &&
      snap.sessionId !== this.sessionId
    ) {
      // Ignore stale snapshots emitted from a superseded defaultSessionId socket before bind_session completes
      return;
    }
    if (!this.explicitSessionBound && snap.sessionId) {
      this.sessionId = snap.sessionId;
    }
    if (snap.deferredContent) {
      // Never apply an empty truncated trajectory snapshot to the editor canvas; fetch full state!
      void this.fetchStateViaRpc(snap.filePath ?? undefined);
      return;
    }

    const isKnownSelfRev = Boolean(
      snap.hasActiveDocument &&
        snap.docId &&
        snap.revision &&
        this.isSelfAuthoredRevision(snap.docId, snap.revision)
    );
    const effectiveMeta: SnapshotDeliveryMeta | undefined =
      meta?.isSelfEcho || isKnownSelfRev ? { ...meta, isSelfEcho: true } : meta;

    // Guard against out-of-order stale snapshots (e.g. delayed RPC poll or pre-save broadcast arriving
    // after a newer revision has already been acknowledged/adopted for the same document).
    if (snap.hasActiveDocument && snap.docId && snap.revision) {
      const knownRev = this.lastKnownRevisions.get(snap.docId);
      const incomingNum = parseRevisionNumber(snap.revision);
      const knownNum = parseRevisionNumber(knownRev);
      if (incomingNum !== null && knownNum !== null && incomingNum < knownNum) {
        return;
      }
    }

    // Only advance `lastKnownRevisions` when this snapshot's content is actually adopted (or self-echo);
    // if local unsent edits are pending, keep the base revision so `syncFromUi` triggers 3-way merge instead of clobbering!
    if (effectiveMeta?.isSelfEcho || !this.hasUnsentSyncFor(snap.docId)) {
      this.recordSnapshotRevision(snap);
    }
    this.cb.onSnapshot(snap, effectiveMeta);
  }

  bindSession(nextSessionId: string, opts?: { suppressFetch?: boolean }): void {
    if (!nextSessionId) return;
    const changed = nextSessionId !== this.sessionId;
    this.explicitSessionBound = true;
    this.sessionId = nextSessionId;
    if (!changed && this.wsReady) return;
    if (this.sendWs({ type: 'bind_session', sessionId: nextSessionId })) {
      return;
    }
    if (!opts?.suppressFetch && !this.connectingWs) {
      void this.fetchStateViaRpc();
    }
  }

  start(opts?: { skipInitialFetch?: boolean }): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = this.runStart(opts?.skipInitialFetch ?? false);
    }
    return this.startPromise;
  }

  async waitUntilStarted(): Promise<void> {
    if (this.startPromise) {
      await this.startPromise;
    }
  }

  private async runStart(skipInitialFetch: boolean): Promise<void> {
    if (this.boot.wsPort && this.boot.wsToken) {
      const wsStart = Date.now();
      const wsConnected = await this.tryConnectWs(this.boot.wsPort, this.boot.wsToken, 3500);
      this.wsConnectMs = Math.max(0, Date.now() - wsStart);
      if (wsConnected) {
        return;
      }
      this.initialWsFailed = true;
      // Critical: schedule background WS reconnect even when the initial cold-start connect fails!
      this.scheduleWsReconnect();
    }

    this.cb.onTransportKind('rpc');
    if (!skipInitialFetch) {
      await this.fetchStateViaRpc();
    }
  }

  async retryConnect(): Promise<void> {
    if (this.destroyed) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;

    if (this.wsReady) {
      this.sendWs({ type: 'get_state', sessionId: this.sessionId });
      return;
    }

    if (this.boot.wsPort && this.boot.wsToken && !this.connectingWs) {
      const wsConnected = await this.tryConnectWs(this.boot.wsPort, this.boot.wsToken, 3500);
      if (wsConnected) {
        return;
      }
      this.scheduleWsReconnect();
    }

    if (!this.isHostConnected || this.isHostConnected()) {
      await this.fetchStateViaRpc();
    }
  }

  private scheduleWsReconnect(): void {
    if (this.destroyed || this.reconnectTimer || !this.boot.wsPort || !this.boot.wsToken) {
      return;
    }
    const delays = [1500, 2500, 4000, 5000];
    const delay = delays[Math.min(this.reconnectAttempts, delays.length - 1)];
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed && !this.wsReady && this.boot.wsPort && this.boot.wsToken) {
        void this.tryConnectWs(this.boot.wsPort, this.boot.wsToken, 3500).then((ok) => {
          if (!ok && !this.destroyed && !this.wsReady) {
            this.scheduleWsReconnect();
          }
        });
      }
    }, delay);
  }

  private tryConnectWs(port: number, token: string, timeoutMs = 3500): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.destroyed) {
        resolve(false);
        return;
      }

      this.connectingWs = true;
      this.cb.onTransportKind('connecting');
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        this.connectingWs = false;
        resolve(ok);
      };

      let socket: WebSocket;
      try {
        const sidParam = this.sessionId ? `&sessionId=${encodeURIComponent(this.sessionId)}` : '';
        const cidParam = `&clientId=${encodeURIComponent(this.clientId)}`;
        socket = new WebSocket(
          `ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}${sidParam}${cidParam}`
        );
      } catch {
        finish(false);
        return;
      }

      const timeout = setTimeout(() => {
        try {
          socket.close();
        } catch {
          // ignore
        }
        finish(false);
      }, timeoutMs);

      socket.onopen = () => {
        this.ws = socket;
      };

      socket.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as WsServerMessage;
          if (msg.type === 'auth_ok') {
            clearTimeout(timeout);
            this.reconnectAttempts = 0;
            if (!this.sessionId && msg.sessionId) {
              this.sessionId = msg.sessionId;
            }
            this.wsReady = true;
            if (this.explicitSessionBound && this.sessionId && msg.sessionId !== this.sessionId) {
              this.sendWs({ type: 'bind_session', sessionId: this.sessionId });
            }
            if (this.pendingStartupDiag) {
              const diag = this.pendingStartupDiag;
              this.pendingStartupDiag = null;
              this.sendWs({ type: 'startup_diag', diagnostic: diag });
            }
            this.cb.onTransportKind('ws');
            finish(true);
            return;
          }
          if (msg.type === 'auth_error') {
            clearTimeout(timeout);
            this.wsReady = false;
            finish(false);
            return;
          }
          if (msg.type === 'state') {
            const isSelfEcho = Boolean(
              msg.originClientId && msg.originClientId === this.clientId
            );
            this.deliverSnapshot(msg.snapshot, { isSelfEcho });
            if (msg.requestId) {
              const p = this.pendingWsRpcResolvers.get(msg.requestId);
              if (p) {
                this.pendingWsRpcResolvers.delete(msg.requestId);
                p.resolve(msg.snapshot);
              }
            }
            return;
          }
          if (msg.type === 'session_rebound') {
            this.explicitSessionBound = true;
            this.sessionId = msg.sessionId;
            this.deliverSnapshot(msg.snapshot, { isSelfEcho: false });
            return;
          }
          if (msg.type === 'sync_ack') {
            if (msg.requestId) {
              const resolveAck = this.pendingWsAckResolvers.get(msg.requestId);
              if (resolveAck) {
                this.pendingWsAckResolvers.delete(msg.requestId);
                resolveAck({
                  ok: true,
                  conflict: msg.conflict,
                  revision: msg.revision,
                  dirty: msg.dirty,
                  snapshot: msg.snapshot,
                });
                return;
              }
            }
            if (msg.conflict && msg.snapshot) {
              this.deliverSnapshot(msg.snapshot, { isSelfEcho: false });
            } else if (msg.revision) {
              if (msg.docId) {
                this.lastKnownRevisions.set(msg.docId, msg.revision);
              }
              this.cb.onSyncAck?.({
                docId: msg.docId ?? '',
                revision: msg.revision,
                dirty: msg.dirty,
              });
            }
            return;
          }
          if (msg.type === 'workspace_preview') {
            if (msg.requestId) {
              const p = this.pendingWsRpcResolvers.get(msg.requestId);
              if (p) {
                this.pendingWsRpcResolvers.delete(msg.requestId);
                p.resolve(msg.preview);
              }
            }
            return;
          }
          if (msg.type === 'path_probe_result') {
            if (msg.requestId) {
              const p = this.pendingWsRpcResolvers.get(msg.requestId);
              if (p) {
                this.pendingWsRpcResolvers.delete(msg.requestId);
                p.resolve(msg.probe);
              }
            }
            return;
          }
          if (msg.type === 'native_new_prepared') {
            if (msg.requestId) {
              const p = this.pendingWsRpcResolvers.get(msg.requestId);
              if (p) {
                this.pendingWsRpcResolvers.delete(msg.requestId);
                p.resolve(msg.prepared);
              }
            }
            return;
          }
          if (msg.type === 'conversation_started') {
            if (msg.snapshot) {
              this.deliverSnapshot(msg.snapshot, { isSelfEcho: false });
            }
            if (msg.requestId) {
              const p = this.pendingWsRpcResolvers.get(msg.requestId);
              if (p) {
                this.pendingWsRpcResolvers.delete(msg.requestId);
                p.resolve(msg.result);
              }
            }
            return;
          }
          if (msg.type === 'error') {
            if (msg.requestId) {
              const resolveAck = this.pendingWsAckResolvers.get(msg.requestId);
              if (resolveAck) {
                this.pendingWsAckResolvers.delete(msg.requestId);
                resolveAck({ ok: false });
              }
              const pendingRpc = this.pendingWsRpcResolvers.get(msg.requestId);
              if (pendingRpc) {
                this.pendingWsRpcResolvers.delete(msg.requestId);
                pendingRpc.reject(new Error(msg.message));
                return;
              }
            }
            this.cb.onError(msg.message);
          }
        } catch {
          // ignore malformed frames
        }
      };

      socket.onerror = () => {
        clearTimeout(timeout);
        this.wsReady = false;
        finish(false);
      };

      socket.onclose = () => {
        clearTimeout(timeout);
        for (const fn of this.pendingWsAckResolvers.values()) {
          fn({ ok: false });
        }
        this.pendingWsAckResolvers.clear();
        const wasReady = this.wsReady;
        this.wsReady = false;
        this.ws = null;
        if (!settled) {
          finish(false);
        } else if (wasReady && !this.destroyed) {
          this.cb.onTransportKind('rpc');
          this.scheduleWsReconnect();
        }
      };
    });
  }

  private sendWs(msg: WsClientMessage): boolean {
    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  private async callAppTool<T extends Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
    opts?: { timeoutMs?: number; silentIfUnconnected?: boolean }
  ): Promise<T | null> {
    if (this.destroyed) return null;
    if (opts?.silentIfUnconnected && this.isHostConnected && !this.isHostConnected()) {
      return null;
    }
    try {
      const fullArgs = this.sessionId ? { sessionId: this.sessionId, ...args } : args;
      const result = await this.app.callServerTool(
        { name, arguments: fullArgs },
        opts?.timeoutMs ? { timeout: opts.timeoutMs } : undefined
      );
      if (result.isError) {
        const errText = result.content
          ?.map((c) => ('text' in c ? c.text : ''))
          .filter(Boolean)
          .join(' ');
        if (errText) this.cb.onError(errText);
        return null;
      }
      return (result.structuredContent as T | undefined) ?? null;
    } catch (err) {
      if (!this.destroyed) {
        this.cb.onError(err instanceof Error ? err.message : String(err));
      }
      return null;
    }
  }

  async fetchStateViaRpc(filePath?: string): Promise<void> {
    if (!filePath && this.sendWs({ type: 'get_state', sessionId: this.sessionId })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_state',
      filePath ? { filePath } : {},
      { timeoutMs: 8000, silentIfUnconnected: true }
    );
    if (snap && snap.workspace) {
      this.deliverSnapshot(snap as unknown as DocumentSnapshot, { isSelfEcho: false });
    }
  }

  scheduleSync(params: {
    docId: string;
    content?: string;
    expectedRevision?: string;
    selection?: SelectionInfo | null;
    nativeContextActive?: boolean;
    forceSelectionInject?: boolean;
    pendingDirective?: PendingHookDirective | null;
  }): void {
    if (!params.docId) return;
    const samePendingDoc = this.pendingSyncArgs?.docId === params.docId;
    const latestRev = this.lastKnownRevisions.get(params.docId) ?? params.expectedRevision;
    const preserveForce = Boolean(
      params.forceSelectionInject || (samePendingDoc && this.pendingSyncArgs?.forceSelectionInject)
    );
    const preserveDirective =
      params.pendingDirective !== undefined
        ? params.pendingDirective
        : samePendingDoc
          ? this.pendingSyncArgs?.pendingDirective
          : undefined;
    const effectiveContent =
      params.content !== undefined
        ? params.content
        : samePendingDoc
          ? this.pendingSyncArgs?.content
          : undefined;
    const effectiveSelection =
      params.selection !== undefined
        ? params.selection
        : samePendingDoc
          ? this.pendingSyncArgs?.selection
          : undefined;
    this.pendingSyncArgs = {
      ...params,
      content: effectiveContent,
      ...(effectiveSelection !== undefined ? { selection: effectiveSelection } : {}),
      forceSelectionInject: preserveForce || undefined,
      ...(preserveDirective !== undefined ? { pendingDirective: preserveDirective } : {}),
      expectedRevision: latestRev,
      sessionId: this.sessionId,
    };
    if (this.syncDebounceTimer) {
      clearTimeout(this.syncDebounceTimer);
    }
    const delay = this.wsReady ? 80 : 200;
    this.syncDebounceTimer = setTimeout(() => {
      void this.flushPendingSync();
    }, delay);
  }

  async flushPendingSync(): Promise<void> {
    if (this.syncDebounceTimer) {
      clearTimeout(this.syncDebounceTimer);
      this.syncDebounceTimer = null;
    }
    if (!this.pendingSyncArgs && !this.syncDrainInFlight) {
      return;
    }

    // Strictly serialize both WebSocket and RPC sync frames so `expectedRevision` always advances
    // monotonically and `hasUnsentSyncFor(docId)` stays true throughout the entire wire round-trip!
    if (this.syncDrainInFlight && this.syncDrainPromise) {
      await this.syncDrainPromise;
      return;
    }

    this.syncDrainInFlight = true;
    this.syncDrainPromise = (async () => {
      try {
        while (this.pendingSyncArgs && !this.destroyed) {
          const batch = this.pendingSyncArgs;
          this.pendingSyncArgs = null;
          const docId = batch.docId;
          this.incrementInFlightSync(docId);
          let conflictSnapToDeliver: DocumentSnapshot | null = null;

          try {
            const effectiveExpectedRev =
              this.lastKnownRevisions.get(docId) ?? batch.expectedRevision;
            let handledViaWs = false;

            if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
              const reqId = `sync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
              const timeoutMs = batch.pendingDirective ? 3500 : 1200;
              const wsRes = await new Promise<WsSyncAckResolution>((resolve) => {
                const ackTimer = setTimeout(() => {
                  this.pendingWsAckResolvers.delete(reqId);
                  resolve({ ok: false });
                }, timeoutMs);
                this.pendingWsAckResolvers.set(reqId, (res) => {
                  clearTimeout(ackTimer);
                  resolve(res);
                });
                const sent = this.sendWs({
                  type: 'sync',
                  requestId: reqId,
                  clientId: this.clientId,
                  sessionId: batch.sessionId ?? this.sessionId,
                  docId,
                  ...(batch.content !== undefined ? { content: batch.content } : {}),
                  expectedRevision: effectiveExpectedRev,
                  selection: batch.selection,
                  nativeContextActive: batch.nativeContextActive,
                  forceSelectionInject: batch.forceSelectionInject,
                  pendingDirective: batch.pendingDirective,
                });
                if (!sent) {
                  clearTimeout(ackTimer);
                  this.pendingWsAckResolvers.delete(reqId);
                  resolve({ ok: false });
                }
              });

              if (wsRes.ok) {
                handledViaWs = true;
                if (wsRes.conflict && wsRes.snapshot) {
                  conflictSnapToDeliver = wsRes.snapshot;
                } else if (wsRes.revision) {
                  this.lastKnownRevisions.set(docId, wsRes.revision);
                  if (batch.content !== undefined) {
                    this.markSelfAuthoredRevision(docId, wsRes.revision);
                  }
                  this.cb.onSyncAck?.({
                    docId,
                    revision: wsRes.revision,
                    dirty: Boolean(wsRes.dirty),
                  });
                }
              } else if (!batch.pendingDirective && this.wsReady && this.ws?.readyState === WebSocket.OPEN) {
                // Open socket timed out without critical directive: avoid duplicate fallback write
                handledViaWs = true;
              }
            }

            if (!handledViaWs) {
              const revForBatch =
                this.lastKnownRevisions.get(docId) ?? batch.expectedRevision;
              const res = await this.callAppTool<{
                accepted?: boolean;
                conflict?: boolean;
                revision?: string;
                dirty?: boolean;
                snapshot?: DocumentSnapshot;
              }>('amark_app_sync', {
                ...batch,
                clientId: this.clientId,
                expectedRevision: revForBatch,
              });

              if (res?.conflict && res.snapshot) {
                conflictSnapToDeliver = res.snapshot;
              } else if (res?.accepted && res.revision) {
                this.lastKnownRevisions.set(docId, res.revision);
                if (batch.content !== undefined) {
                  this.markSelfAuthoredRevision(docId, res.revision);
                }
                this.cb.onSyncAck?.({
                  docId,
                  revision: res.revision,
                  dirty: Boolean(res.dirty),
                });
              }
            }
          } finally {
            this.decrementInFlightSync(docId);
          }

          if (conflictSnapToDeliver) {
            this.deliverSnapshot(conflictSnapToDeliver, { isSelfEcho: false });
            const queuedAfterAwait = this.pendingSyncArgs as typeof batch | null;
            if (queuedAfterAwait?.docId !== docId) {
              break;
            }
          }
        }
      } finally {
        this.syncDrainInFlight = false;
        this.syncDrainPromise = null;
      }
    })();

    await this.syncDrainPromise;
  }

  async save(docId: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'save', sessionId: this.sessionId, docId })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_save',
      { docId }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async saveCopy(docId: string, targetPath: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'save_copy', sessionId: this.sessionId, docId, targetPath })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'save_copy', docId, targetPath }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async openFile(filePath: string, opts?: { grantExternal?: boolean }): Promise<void> {
    await this.flushPendingSync();
    if (
      this.sendWs({
        type: 'open_file',
        sessionId: this.sessionId,
        filePath,
        ...(opts?.grantExternal ? { grantExternal: true } : {}),
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_open_file',
      { filePath, ...(opts?.grantExternal ? { grantExternal: true } : {}) }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async probePathInput(rawInput: string): Promise<PathProbeResult | null> {
    if (this.destroyed) return null;
    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      const requestId = `probe_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      try {
        return await new Promise<PathProbeResult>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingWsRpcResolvers.delete(requestId);
            reject(new Error('probe_path_input timed out'));
          }, 3000);
          this.pendingWsRpcResolvers.set(requestId, {
            resolve: (val) => {
              clearTimeout(timer);
              resolve(val as PathProbeResult);
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          });
          if (
            !this.sendWs({
              type: 'probe_path_input',
              requestId,
              sessionId: this.sessionId,
              rawInput,
            })
          ) {
            clearTimeout(timer);
            this.pendingWsRpcResolvers.delete(requestId);
            reject(new Error('WS send failed'));
          }
        });
      } catch {
        // Fall through to RPC tool fallback
      }
    }

    const res = await this.callAppTool<{ probe?: PathProbeResult }>(
      'amark_app_workspace',
      { action: 'probe_path', rawInput }
    );
    return res?.probe ?? null;
  }

  async mountHostFile(
    resourceUri: string,
    name: string,
    content: string,
    explicitSessionId?: string
  ): Promise<void> {
    if (explicitSessionId) {
      this.bindSession(explicitSessionId, { suppressFetch: true });
    }
    await this.flushPendingSync();
    if (
      this.sendWs({
        type: 'mount_host_file',
        sessionId: this.sessionId,
        resourceUri,
        name,
        content,
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_mount_host_file',
      { resourceUri, name, content }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async browseDir(dirPath?: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'browse_dir', sessionId: this.sessionId, dirPath })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'browse_dir', ...(dirPath ? { dirPath } : {}) }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async setGlobalWorkspace(opts: {
    workspacePath?: string;
    pinMode?: 'keep' | 'pin' | 'unpin';
  }): Promise<void> {
    await this.flushPendingSync();
    if (
      this.sendWs({
        type: 'set_global_workspace',
        sessionId: this.sessionId,
        ...(opts.workspacePath ? { workspacePath: opts.workspacePath } : {}),
        ...(opts.pinMode ? { pinMode: opts.pinMode } : {}),
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      {
        action: 'set_global_workspace',
        ...(opts.workspacePath ? { workspacePath: opts.workspacePath } : {}),
        ...(opts.pinMode ? { pinMode: opts.pinMode } : {}),
      }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async createFile(fileName: string, dirPath?: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'create_file', sessionId: this.sessionId, dirPath, fileName })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'create_file', ...(dirPath ? { dirPath } : {}), fileName }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async closeToWorkspace(): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'close_to_workspace', sessionId: this.sessionId })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'close_to_workspace' }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async reviewProposal(
    docId: string,
    decision: 'accept' | 'reject' | 'undo_ai' | 'dismiss_ai_undo'
  ): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'review', sessionId: this.sessionId, docId, decision })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_review',
      { docId, decision }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async resolveDiskConflict(
    docId: string,
    resolution: 'keep_local' | 'load_disk'
  ): Promise<void> {
    await this.flushPendingSync();
    if (
      this.sendWs({
        type: 'resolve_disk_conflict',
        sessionId: this.sessionId,
        docId,
        resolution,
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_review',
      { docId, decision: resolution }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async addPin(selection: SelectionInfo, nativeContextActive: boolean): Promise<void> {
    await this.flushPendingSync();
    if (
      this.sendWs({
        type: 'pin_add',
        sessionId: this.sessionId,
        selection,
        nativeContextActive,
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_pin',
      { action: 'add', selection, nativeContextActive }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async removePin(pinId: string, nativeContextActive: boolean): Promise<void> {
    if (
      this.sendWs({
        type: 'pin_remove',
        sessionId: this.sessionId,
        pinId,
        nativeContextActive,
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_pin',
      { action: 'remove', pinId, nativeContextActive }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async clearPins(nativeContextActive: boolean): Promise<void> {
    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      const requestId = `pin_clr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingWsRpcResolvers.delete(requestId);
            reject(new Error('pin_clear timed out'));
          }, 2000);
          this.pendingWsRpcResolvers.set(requestId, {
            resolve: () => {
              clearTimeout(timer);
              resolve();
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          });
          if (
            !this.sendWs({
              type: 'pin_clear',
              requestId,
              sessionId: this.sessionId,
              nativeContextActive,
            })
          ) {
            clearTimeout(timer);
            this.pendingWsRpcResolvers.delete(requestId);
            reject(new Error('WS send failed'));
          }
        });
        return;
      } catch {
        // Fall through to RPC tool fallback
      }
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_pin',
      { action: 'clear', nativeContextActive }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async updatePinComposer(
    params: {
      leadNote?: string;
      notesById?: Record<string, string>;
      orderedPinIds?: string[];
    },
    opts?: { awaitAck?: boolean }
  ): Promise<void> {
    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (opts?.awaitAck) {
        const requestId = `pin_cmp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        try {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              this.pendingWsRpcResolvers.delete(requestId);
              reject(new Error('pin_update_composer timed out'));
            }, 2000);
            this.pendingWsRpcResolvers.set(requestId, {
              resolve: () => {
                clearTimeout(timer);
                resolve();
              },
              reject: (err) => {
                clearTimeout(timer);
                reject(err);
              },
            });
            if (
              !this.sendWs({
                type: 'pin_update_composer',
                requestId,
                sessionId: this.sessionId,
                ...params,
              })
            ) {
              clearTimeout(timer);
              this.pendingWsRpcResolvers.delete(requestId);
              reject(new Error('WS send failed'));
            }
          });
          return;
        } catch {
          // Fall through to RPC tool fallback
        }
      } else if (
        this.sendWs({
          type: 'pin_update_composer',
          sessionId: this.sessionId,
          ...params,
        })
      ) {
        return;
      }
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_pin',
      { action: 'update_composer', ...params }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async updateSettings(patch: Partial<AmarkSettings>): Promise<void> {
    if (
      this.sendWs({
        type: 'update_settings',
        sessionId: this.sessionId,
        patch,
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_settings',
      patch as Record<string, unknown>
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async queueGlobalHandoff(
    promptPrefix: string,
    selection: SelectionInfo,
    pendingDirective?: PendingHookDirective | null
  ): Promise<void> {
    await this.flushPendingSync();
    if (
      this.sendWs({
        type: 'queue_global_handoff',
        sessionId: this.sessionId,
        promptPrefix,
        selection,
        ...(pendingDirective ? { pendingDirective } : {}),
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_handoff',
      {
        action: 'queue',
        promptPrefix,
        selection,
        ...(pendingDirective ? { pendingDirective } : {}),
      }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async clearGlobalHandoff(): Promise<void> {
    if (
      this.sendWs({
        type: 'clear_global_handoff',
        sessionId: this.sessionId,
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_handoff',
      { action: 'clear' }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  async runPluginUpdate(
    action: 'check' | 'install' | 'rollback',
    force = true
  ): Promise<void> {
    if (action !== 'check') {
      await this.flushPendingSync();
    }
    if (
      this.sendWs({
        type: 'plugin_update',
        sessionId: this.sessionId,
        action,
        force,
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_update',
      { action, force }
    );
    if (snap && snap.workspace) this.deliverSnapshot(snap as unknown as DocumentSnapshot);
  }

  private async withMediaRpcPermit<T>(isRemoteHttp: boolean, task: () => Promise<T>): Promise<T> {
    const MAX_CONCURRENT_MEDIA_RPC = 2;
    if (this.activeMediaRpcCount >= MAX_CONCURRENT_MEDIA_RPC) {
      await new Promise<void>((resolve) => {
        // Prioritize fast local disk images ahead of potentially slow external `https://` fetches
        if (isRemoteHttp) {
          this.mediaRpcQueue.push(resolve);
        } else {
          this.mediaRpcQueue.unshift(resolve);
        }
      });
    }
    this.activeMediaRpcCount += 1;
    try {
      return await task();
    } finally {
      this.activeMediaRpcCount = Math.max(0, this.activeMediaRpcCount - 1);
      const next = this.mediaRpcQueue.shift();
      if (next) next();
    }
  }

  async readMediaFallback(params: {
    docId?: string;
    docPath?: string | null;
    src: string;
  }): Promise<{
    ok: boolean;
    mimeType?: string;
    base64?: string;
    blobUrl?: string;
    error?: string;
  }> {
    if (this.destroyed) return { ok: false, error: 'Transport destroyed' };
    const isRemoteHttp = /^https?:\/\//i.test(String(params.src || '').trim());
    // When `this.wsReady` is true, loopback `/amark-media` on `boot.wsPort` is proven alive —
    // so an `https://` image error means the remote host itself timed out / 404'd (e.g. direct network
    // without VPN). Skip a redundant second 12s timeout over RPC!
    if (isRemoteHttp && this.wsReady && Boolean(this.boot.wsPort)) {
      return { ok: false, error: 'Remote image unreachable' };
    }
    return this.withMediaRpcPermit(isRemoteHttp, async () => {
      if (this.destroyed) return { ok: false, error: 'Transport destroyed' };
      try {
        const baseArgs: Record<string, unknown> = {
          ...(this.sessionId ? { sessionId: this.sessionId } : {}),
          ...(params.docId ? { docId: params.docId } : {}),
          ...(params.docPath ? { docPath: params.docPath } : {}),
          src: params.src,
        };
        const firstRes = await this.app.callServerTool({
          name: 'amark_app_read_media',
          arguments: { ...baseArgs, chunkIndex: 0 },
        });
        const firstSc = (firstRes.structuredContent ?? {}) as {
          ok?: boolean;
          mimeType?: string;
          base64?: string;
          chunkIndex?: number;
          totalChunks?: number;
          error?: string;
        };
        if (!firstSc.ok || !firstSc.base64 || !firstSc.mimeType) {
          return { ok: false, error: firstSc.error || 'Media read failed' };
        }

        const totalChunks = firstSc.totalChunks ?? 1;
        if (totalChunks <= 1) {
          return { ok: true, mimeType: firstSc.mimeType, base64: firstSc.base64 };
        }

        const decodeB64 = (b64: string): Uint8Array => {
          const bin = atob(b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
          return arr;
        };

        const chunks: BlobPart[] = [decodeB64(firstSc.base64) as unknown as BlobPart];
        for (let idx = 1; idx < totalChunks; idx += 1) {
          if (this.destroyed) return { ok: false, error: 'Transport destroyed' };
          const partRes = await this.app.callServerTool({
            name: 'amark_app_read_media',
            arguments: { ...baseArgs, chunkIndex: idx },
          });
          const partSc = (partRes.structuredContent ?? {}) as {
            ok?: boolean;
            base64?: string;
            error?: string;
          };
          if (!partSc.ok || !partSc.base64) {
            return { ok: false, error: partSc.error || `Media chunk ${idx} failed` };
          }
          chunks.push(decodeB64(partSc.base64) as unknown as BlobPart);
        }

        const blobUrl = URL.createObjectURL(new Blob(chunks, { type: firstSc.mimeType }));
        return { ok: true, mimeType: firstSc.mimeType, blobUrl };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
  }

  async readCanvasFallback(params: {
    docId?: string;
    docPath?: string | null;
    src: string;
  }): Promise<{
    ok: boolean;
    displayPath?: string;
    rawJson?: string;
    canvas?: import('../shared/jsonCanvas.js').NormalizedJsonCanvas;
    error?: string;
  }> {
    if (this.destroyed) return { ok: false, error: 'Transport destroyed' };
    try {
      const fullArgs: Record<string, unknown> = {
        ...(this.sessionId ? { sessionId: this.sessionId } : {}),
        ...(params.docId ? { docId: params.docId } : {}),
        ...(params.docPath ? { docPath: params.docPath } : {}),
        src: params.src,
      };
      const result = await this.app.callServerTool({
        name: 'amark_app_read_canvas',
        arguments: fullArgs,
      });
      const sc = (result.structuredContent ?? {}) as {
        ok?: boolean;
        displayPath?: string;
        rawJson?: string;
        canvas?: import('../shared/jsonCanvas.js').NormalizedJsonCanvas;
        error?: string;
      };
      if (sc.ok && sc.canvas) {
        return {
          ok: true,
          displayPath: sc.displayPath,
          rawJson: sc.rawJson,
          canvas: sc.canvas,
        };
      }
      return { ok: false, error: sc.error || 'Canvas read failed' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async readVendorChunkFallback(
    asset: 'mermaid',
    chunkIndex: number
  ): Promise<{
    ok: boolean;
    chunkIndex?: number;
    totalChunks?: number;
    gzipBase64?: string;
    error?: string;
  }> {
    if (this.destroyed) return { ok: false, error: 'Transport destroyed' };
    try {
      const result = await this.app.callServerTool({
        name: 'amark_app_read_vendor',
        arguments: { asset, chunkIndex },
      });
      const sc = (result.structuredContent ?? {}) as {
        ok?: boolean;
        chunkIndex?: number;
        totalChunks?: number;
        gzipBase64?: string;
        error?: string;
      };
      if (sc.ok && typeof sc.gzipBase64 === 'string' && typeof sc.totalChunks === 'number') {
        return {
          ok: true,
          chunkIndex: sc.chunkIndex ?? chunkIndex,
          totalChunks: sc.totalChunks,
          gzipBase64: sc.gzipBase64,
        };
      }
      return { ok: false, error: sc.error || 'Vendor bundle read failed' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async previewConversationWorkspace(filePath: string): Promise<WorkspaceProjectPreview | null> {
    if (this.destroyed) return null;
    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      try {
        return await new Promise<WorkspaceProjectPreview>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingWsRpcResolvers.delete(requestId);
            reject(new Error('Workspace preview timed out'));
          }, 4000);
          this.pendingWsRpcResolvers.set(requestId, {
            resolve: (val) => {
              clearTimeout(timer);
              resolve(val as WorkspaceProjectPreview);
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          });
          if (
            !this.sendWs({
              type: 'preview_conversation_workspace',
              requestId,
              sessionId: this.sessionId,
              filePath,
            })
          ) {
            clearTimeout(timer);
            this.pendingWsRpcResolvers.delete(requestId);
            reject(new Error('WS send failed'));
          }
        });
      } catch {
        // Fall through to RPC tool fallback
      }
    }

    const res = await this.callAppTool<{ preview?: WorkspaceProjectPreview }>(
      'amark_app_conversation',
      { action: 'preview', filePath }
    );
    return res?.preview ?? null;
  }

  private async prepareNativeNewConversation(params: {
    filePath?: string;
    prompt?: string;
    selection?: SelectionInfo | null;
    pendingDirective?: PendingHookDirective | null;
  }): Promise<NativeNewConversationPrepared | null> {
    if (this.destroyed) return null;
    const reqId = `prep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      let wsTransmitted = false;
      try {
        return await new Promise<NativeNewConversationPrepared>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingWsRpcResolvers.delete(reqId);
            reject(new Error('prepare_native_new timed out'));
          }, 8000);
          this.pendingWsRpcResolvers.set(reqId, {
            resolve: (val) => {
              clearTimeout(timer);
              resolve(val as NativeNewConversationPrepared);
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          });
          if (
            this.sendWs({
              type: 'prepare_native_new_conversation',
              requestId: reqId,
              sessionId: this.sessionId,
              ...(params.filePath ? { filePath: params.filePath } : {}),
              ...(params.prompt !== undefined ? { prompt: params.prompt } : {}),
              ...(params.selection ? { selection: params.selection } : {}),
              ...(params.pendingDirective ? { pendingDirective: params.pendingDirective } : {}),
            })
          ) {
            wsTransmitted = true;
          } else {
            clearTimeout(timer);
            this.pendingWsRpcResolvers.delete(reqId);
            reject(new Error('WS send failed'));
          }
        });
      } catch (err) {
        if (wsTransmitted) throw err;
      }
    }

    const res = await this.callAppTool<{ prepared?: NativeNewConversationPrepared }>(
      'amark_app_conversation',
      {
        action: 'prepare_native_new',
        ...(params.filePath ? { filePath: params.filePath } : {}),
        ...(params.prompt !== undefined ? { prompt: params.prompt } : {}),
        ...(params.selection ? { selection: params.selection } : {}),
        ...(params.pendingDirective ? { pendingDirective: params.pendingDirective } : {}),
      }
    );
    return res?.prepared ?? null;
  }

  private async commitNativeNewConversation(params: {
    handoffId: string;
    conversationId: string;
    filePath?: string;
    selection?: SelectionInfo | null;
  }): Promise<StartConversationResult | null> {
    if (this.destroyed) return null;
    const reqId = `commit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      let wsTransmitted = false;
      try {
        return await new Promise<StartConversationResult>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingWsRpcResolvers.delete(reqId);
            reject(new Error('commit_native_new timed out'));
          }, 8000);
          this.pendingWsRpcResolvers.set(reqId, {
            resolve: (val) => {
              clearTimeout(timer);
              resolve(val as StartConversationResult);
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          });
          if (
            this.sendWs({
              type: 'commit_native_new_conversation',
              requestId: reqId,
              sessionId: this.sessionId,
              handoffId: params.handoffId,
              conversationId: params.conversationId,
              ...(params.filePath ? { filePath: params.filePath } : {}),
              ...(params.selection ? { selection: params.selection } : {}),
            })
          ) {
            wsTransmitted = true;
          } else {
            clearTimeout(timer);
            this.pendingWsRpcResolvers.delete(reqId);
            reject(new Error('WS send failed'));
          }
        });
      } catch (err) {
        if (wsTransmitted) throw err;
      }
    }

    const res = await this.callAppTool<{
      result?: StartConversationResult;
      snapshot?: DocumentSnapshot;
    }>('amark_app_conversation', {
      action: 'commit_native_new',
      handoffId: params.handoffId,
      conversationId: params.conversationId,
      ...(params.filePath ? { filePath: params.filePath } : {}),
      ...(params.selection ? { selection: params.selection } : {}),
    });
    if (res?.snapshot && res.snapshot.workspace) {
      this.deliverSnapshot(res.snapshot);
    }
    return res?.result ?? null;
  }

  private async abortNativeNewConversation(handoffId: string): Promise<void> {
    if (!handoffId || this.destroyed) return;
    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (
        this.sendWs({
          type: 'abort_native_new_conversation',
          sessionId: this.sessionId,
          handoffId,
        })
      ) {
        return;
      }
    }
    try {
      await this.callAppTool('amark_app_conversation', {
        action: 'abort_native_new',
        handoffId,
      });
    } catch {
      // ignore cleanup error
    }
  }

  async startConversation(params: {
    filePath?: string;
    prompt?: string;
    title?: string;
    model?: string;
    selection?: SelectionInfo | null;
    pendingDirective?: PendingHookDirective | null;
    isCrossWorkspace?: boolean;
  }): Promise<StartConversationResult | null> {
    if (this.destroyed) return null;
    await this.flushPendingSync();

    // Primary Sanctioned Path (macOS & Windows):
    // When running in a chat-owned pane (`hostCapabilities.message` present), same workspace/project,
    // and non-empty prompt, invoke Antigravity's native `ui/message` with
    // `_meta: { "com.google.antigravity/message": { "target": "new" } }`.
    // Requires zero LS HTTP port or CSRF env vars!
    const cleanPrompt = params.prompt?.trim() ?? '';
    const canHostMessage = Boolean(this.app.getHostCapabilities()?.message);
    if (canHostMessage && !params.isCrossWorkspace && cleanPrompt.length > 0) {
      const prepared = await this.prepareNativeNewConversation({
        filePath: params.filePath,
        prompt: cleanPrompt,
        selection: params.selection,
        pendingDirective: params.pendingDirective,
      });
      if (prepared?.ok && prepared.handoffId) {
        try {
          const msgRes = await this.app.request(
            {
              method: 'ui/message',
              params: {
                role: 'user',
                content: [{ type: 'text', text: cleanPrompt }],
                _meta: {
                  'com.google.antigravity/message': { target: 'new' },
                },
              },
            },
            z
              .object({
                isError: z.boolean().optional(),
                _meta: z.record(z.string(), z.unknown()).optional(),
              })
              .passthrough()
          );
          const agMeta = msgRes?._meta?.['com.google.antigravity/message'] as
            | { conversationId?: unknown }
            | undefined;
          const newCid =
            !msgRes?.isError && typeof agMeta?.conversationId === 'string'
              ? agMeta.conversationId.trim()
              : '';
          if (newCid) {
            const committed = await this.commitNativeNewConversation({
              handoffId: prepared.handoffId,
              conversationId: newCid,
              filePath: params.filePath,
              selection: params.selection,
            });
            if (committed) {
              return committed;
            }
          }
          await this.abortNativeNewConversation(prepared.handoffId);
          // If host accepted `ui/message` (`!isError`) without returning `conversationId` (older host
          // that routed to the owning chat), do NOT double-submit or create a duplicate handoff!
          if (!msgRes?.isError) {
            return null;
          }
        } catch {
          await this.abortNativeNewConversation(prepared.handoffId);
          // Fall through to ConversationBridge / fallback handoff if `filePath` is available
        }
      }
      if (!params.filePath) {
        return null;
      }
    }

    if (!params.filePath) {
      return null;
    }

    const idempotencyKey = `conv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    if (this.wsReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
      let wsTransmitted = false;
      try {
        return await new Promise<StartConversationResult>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingWsRpcResolvers.delete(idempotencyKey);
            reject(new Error('Conversation creation timed out'));
          }, 28_000);
          this.pendingWsRpcResolvers.set(idempotencyKey, {
            resolve: (val) => {
              clearTimeout(timer);
              resolve(val as StartConversationResult);
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          });
          if (
            this.sendWs({
              type: 'start_conversation',
              requestId: idempotencyKey,
              idempotencyKey,
              sessionId: this.sessionId,
              ...(params.filePath ? { filePath: params.filePath } : {}),
              ...(params.prompt !== undefined ? { prompt: params.prompt } : {}),
              ...(params.title ? { title: params.title } : {}),
              ...(params.model ? { model: params.model } : {}),
              ...(params.selection ? { selection: params.selection } : {}),
              ...(params.pendingDirective ? { pendingDirective: params.pendingDirective } : {}),
            })
          ) {
            wsTransmitted = true;
          } else {
            clearTimeout(timer);
            this.pendingWsRpcResolvers.delete(idempotencyKey);
            reject(new Error('WS send failed'));
          }
        });
      } catch (err) {
        // NEVER blindly retry a mutating `create` over RPC if WS already transmitted the request!
        if (wsTransmitted) {
          throw err;
        }
      }
    }

    const res = await this.callAppTool<{
      result?: StartConversationResult;
      snapshot?: DocumentSnapshot;
    }>('amark_app_conversation', {
      action: 'create',
      idempotencyKey,
      ...(params.filePath ? { filePath: params.filePath } : {}),
      ...(params.prompt !== undefined ? { prompt: params.prompt } : {}),
      ...(params.title ? { title: params.title } : {}),
      ...(params.model ? { model: params.model } : {}),
      ...(params.selection ? { selection: params.selection } : {}),
      ...(params.pendingDirective ? { pendingDirective: params.pendingDirective } : {}),
    });
    if (res?.snapshot && res.snapshot.workspace) {
      this.deliverSnapshot(res.snapshot);
    }
    return res?.result ?? null;
  }

  destroy(): void {
    if (this.pendingSyncArgs && !this.destroyed) {
      void this.flushPendingSync();
    }
    this.destroyed = true;
    if (this.syncDebounceTimer) clearTimeout(this.syncDebounceTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
