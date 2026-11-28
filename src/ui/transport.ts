import type { App } from '@modelcontextprotocol/ext-apps';
import type {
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

  private ws: WebSocket | null = null;
  private wsReady = false;
  private destroyed = false;

  // Bounded RPC queue (Antigravity enforces <= 4 in-flight serverTools calls; we keep <= 2)
  private inFlightRpc = 0;
  private pendingSyncArgs: {
    docId: string;
    content: string;
    expectedRevision?: string;
    selection?: SelectionInfo | null;
  } | null = null;
  private syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(app: App, boot: BootConfig, cb: TransportCallbacks) {
    this.app = app;
    this.boot = boot;
    this.cb = cb;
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
        socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`);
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
      const result = await this.app.callServerTool({ name, arguments: args });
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
    if (this.sendWs({ type: 'get_state' })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_state',
      filePath ? { filePath } : {}
    );
    if (snap && snap.workspace) {
      this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
    }
  }

  scheduleSync(params: {
    docId: string;
    content: string;
    expectedRevision?: string;
    selection?: SelectionInfo | null;
  }): void {
    if (!params.docId) return;
    this.pendingSyncArgs = params;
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
        docId: payload.docId,
        content: payload.content,
        expectedRevision: payload.expectedRevision,
        selection: payload.selection,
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
    if (this.sendWs({ type: 'save', docId })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_save',
      { docId }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async saveCopy(docId: string, targetPath: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'save_copy', docId, targetPath })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'save_copy', docId, targetPath }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async openFile(filePath: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'open_file', filePath })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_open_file',
      { filePath }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async browseDir(dirPath?: string, setAsWorkspace = false): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'browse_dir', dirPath, setAsWorkspace })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'browse_dir', ...(dirPath ? { dirPath } : {}), setAsWorkspace }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async createFile(fileName: string, dirPath?: string): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'create_file', dirPath, fileName })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'create_file', ...(dirPath ? { dirPath } : {}), fileName }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async closeToWorkspace(): Promise<void> {
    await this.flushPendingSync();
    if (this.sendWs({ type: 'close_to_workspace' })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_workspace',
      { action: 'close_to_workspace' }
    );
    if (snap && snap.workspace) this.cb.onSnapshot(snap as unknown as DocumentSnapshot);
  }

  async reviewProposal(docId: string, decision: 'accept' | 'reject'): Promise<void> {
    if (this.sendWs({ type: 'review', docId, decision })) return;
    const snap = await this.callAppTool<DocumentSnapshot & Record<string, unknown>>(
      'amark_app_review',
      { docId, decision }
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
