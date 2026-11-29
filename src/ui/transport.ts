import type { App } from '@modelcontextprotocol/ext-apps';
import type {
  AmarkSettings,
  BootConfig,
  DocumentSnapshot,
  SelectionInfo,
  TransportKind,
  WsClientMessage,
  WsServerMessage,
} from '../shared/protocol.js';

export interface TransportCallbacks {
  onSnapshot: (snapshot: DocumentSnapshot) => void;
  onTransportKind: (kind: TransportKind) => void;
  onError: (message: string) => void;
}

export class AdaptiveEditorTransport {
  private readonly app: App;
  private readonly boot: BootConfig;
  private readonly cb: TransportCallbacks;

  private sessionId: string | undefined;
  private ws: WebSocket | null = null;
  private wsReady = false;
  private destroyed = false;

  private inFlightRpc = 0;
  private pendingSyncArgs: {
    sessionId?: string;
    docId: string;
    content: string;
    expectedRevision?: string;
    selection?: SelectionInfo | null;
    nativeContextActive?: boolean;
  } | null = null;
  private syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(app: App, boot: BootConfig, initialSessionId: string | undefined, cb: TransportCallbacks) {
    this.app = app;
    this.boot = boot;
    this.sessionId = initialSessionId || boot.defaultSessionId;
    this.cb = cb;
  }

  getSessionId(): string | undefined {
    return this.sessionId;
  }

  bindSession(nextSessionId: string): void {
    if (!nextSessionId || nextSessionId === this.sessionId) return;
    this.sessionId = nextSessionId;
    if (!this.sendWs({ type: 'bind_session', sessionId: nextSessionId })) {
      void this.fetchStateViaRpc();
    }
  }

  async start(): Promise<void> {
    if (this.boot.wsPort && this.boot.wsToken) {
      const wsConnected = await this.tryConnectWs(this.boot.wsPort, this.boot.wsToken);
      if (wsConnected) {
        return;
      }
    }

    this.cb.onTransportKind('rpc');
    await this.fetchStateViaRpc();
  }

  private tryConnectWs(port: number, token: string): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.destroyed) {
        resolve(false);
        return;
      }

      this.cb.onTransportKind('connecting');
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      let socket: WebSocket;
      try {
        const sidParam = this.sessionId ? `&sessionId=${encodeURIComponent(this.sessionId)}` : '';
        socket = new WebSocket(
          `ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}${sidParam}`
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
      }, 1600);

      socket.onopen = () => {
        this.ws = socket;
      };

      socket.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as WsServerMessage;
          if (msg.type === 'auth_ok') {
            clearTimeout(timeout);
            if (!this.sessionId && msg.sessionId) {
              this.sessionId = msg.sessionId;
            }
            this.wsReady = true;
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
            if (msg.snapshot.sessionId) {
              this.sessionId = msg.snapshot.sessionId;
            }
            this.cb.onSnapshot(msg.snapshot);
            return;
          }
          if (msg.type === 'sync_ack') {
            if (msg.conflict && msg.snapshot) {
              this.cb.onSnapshot(msg.snapshot);
            }
            return;
          }
          if (msg.type === 'error') {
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
        const wasReady = this.wsReady;
        this.wsReady = false;
        this.ws = null;
        if (!settled) {
          finish(false);
        } else if (wasReady && !this.destroyed) {
          this.cb.onTransportKind('rpc');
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
    args: Record<string, unknown>
  ): Promise<T | null> {
    if (this.destroyed) return null;
    this.inFlightRpc += 1;
    try {
      const fullArgs = this.sessionId ? { sessionId: this.sessionId, ...args } : args;
      const result = await this.app.callServerTool({ name, arguments: fullArgs });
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
    } finally {
      this.inFlightRpc = Math.max(0, this.inFlightRpc - 1);
    }
  }

  async fetchStateViaRpc(filePath?: string): Promise<void> {
    if (this.sendWs({ type: 'get_state', sessionId: this.sessionId })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_state',
      filePath ? { filePath } : {}
    );
    if (snap && snap.workspace) {
      if (snap.sessionId) this.sessionId = snap.sessionId;
      this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
    }
  }

  scheduleSync(params: {
    docId: string;
    content: string;
    expectedRevision?: string;
    selection?: SelectionInfo | null;
    nativeContextActive?: boolean;
  }): void {
    if (!params.docId) return;
    this.pendingSyncArgs = { ...params, sessionId: this.sessionId };
    if (this.syncDebounceTimer) {
      clearTimeout(this.syncDebounceTimer);
    }
    const delay = this.wsReady ? 80 : 220;
    this.syncDebounceTimer = setTimeout(() => {
      void this.flushPendingSync();
    }, delay);
  }

  async flushPendingSync(): Promise<void> {
    if (this.syncDebounceTimer) {
      clearTimeout(this.syncDebounceTimer);
      this.syncDebounceTimer = null;
    }
    const payload = this.pendingSyncArgs;
    if (!payload) return;

    if (
      this.sendWs({
        type: 'sync',
        sessionId: payload.sessionId ?? this.sessionId,
        docId: payload.docId,
        content: payload.content,
        expectedRevision: payload.expectedRevision,
        selection: payload.selection,
        nativeContextActive: payload.nativeContextActive,
      })
    ) {
      this.pendingSyncArgs = null;
      return;
    }

    if (this.inFlightRpc >= 2) {
      this.syncDebounceTimer = setTimeout(() => void this.flushPendingSync(), 180);
      return;
    }

    this.pendingSyncArgs = null;
    const res = await this.callAppTool<{
      accepted?: boolean;
      conflict?: boolean;
      snapshot?: DocumentSnapshot;
    }>('amark_app_sync', payload as unknown as Record<string, unknown>);
    if (res?.conflict && res.snapshot) {
      this.cb.onSnapshot(res.snapshot);
    }
  }

  async save(docId: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'save', sessionId: this.sessionId, docId })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_save',
      { docId }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async saveCopy(docId: string, targetPath: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'save_copy', sessionId: this.sessionId, docId, targetPath })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'save_copy', docId, targetPath }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async openFile(filePath: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'open_file', sessionId: this.sessionId, filePath })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_open_file',
      { filePath }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async mountHostFile(resourceUri: string, name: string, content: string): Promise<void> {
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
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async browseDir(dirPath?: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'browse_dir', sessionId: this.sessionId, dirPath })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'browse_dir', ...(dirPath ? { dirPath } : {}) }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async createFile(fileName: string, dirPath?: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'create_file', sessionId: this.sessionId, dirPath, fileName })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'create_file', ...(dirPath ? { dirPath } : {}), fileName }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async closeToWorkspace(): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'close_to_workspace', sessionId: this.sessionId })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'close_to_workspace' }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async reviewProposal(docId: string, decision: 'accept' | 'reject'): Promise<void> {
    if (this.sendWs({ type: 'review', sessionId: this.sessionId, docId, decision })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_review',
      { docId, decision }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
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
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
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
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async clearPins(nativeContextActive: boolean): Promise<void> {
    if (
      this.sendWs({
        type: 'pin_clear',
        sessionId: this.sessionId,
        nativeContextActive,
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_pin',
      { action: 'clear', nativeContextActive }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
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
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async queueGlobalHandoff(promptPrefix: string, selection: SelectionInfo): Promise<void> {
    await this.flushPendingSync();
    if (
      this.sendWs({
        type: 'queue_global_handoff',
        sessionId: this.sessionId,
        promptPrefix,
        selection,
      })
    ) {
      return;
    }
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_handoff',
      { action: 'queue', promptPrefix, selection }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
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
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.syncDebounceTimer) clearTimeout(this.syncDebounceTimer);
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
