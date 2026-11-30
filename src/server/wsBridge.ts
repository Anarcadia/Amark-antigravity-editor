import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import type { DocumentStore } from './documentStore.js';
import type { WsClientMessage, WsServerMessage } from '../shared/protocol.js';

export class WsBridgeServer {
  private readonly store: DocumentStore;
  private readonly token: string;
  private readonly wss: WebSocketServer;
  private readonly clientSessions = new Map<WebSocket, string>();
  private readonly clientIds = new Map<WebSocket, string>();
  private unsubscribe?: () => void;
  private port = 0;

  constructor(store: DocumentStore) {
    this.store = store;
    this.token = crypto.randomBytes(32).toString('hex');
    this.wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  }

  getPort(): number {
    return this.port;
  }

  getToken(): string {
    return this.token;
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.wss.once('listening', () => {
        const addr = this.wss.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
          resolve();
        } else {
          reject(new Error('Failed to bind local WebSocket port'));
        }
      });
      this.wss.once('error', reject);
    });

    this.unsubscribe = this.store.subscribe((sessionId, snapshot, originClientId) => {
      for (const [ws, clientSid] of this.clientSessions.entries()) {
        if (clientSid === sessionId && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'state',
              snapshot,
              originClientId,
            } satisfies WsServerMessage)
          );
        }
      }
    });

    this.wss.on('connection', (ws, req) => {
      let authed = false;
      try {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (reqUrl.searchParams.get('token') === this.token) {
          authed = true;
          const sid = this.store.markSessionActive(
            reqUrl.searchParams.get('sessionId') ?? undefined
          );
          const cid = reqUrl.searchParams.get('clientId') ?? undefined;
          this.clientSessions.set(ws, sid);
          if (cid) this.clientIds.set(ws, cid);
          this.send(ws, { type: 'auth_ok', sessionId: sid });
          this.send(ws, { type: 'state', snapshot: this.store.getSnapshot(sid) });
        }
      } catch {
        // fallback to message-based auth
      }

      const authTimer = authed
        ? null
        : setTimeout(() => {
            if (!authed) {
              this.send(ws, { type: 'auth_error', message: 'Authentication timeout' });
              ws.close(4001, 'Auth timeout');
            }
          }, 3000);

      ws.on('message', (raw) => {
        let msg: WsClientMessage;
        try {
          msg = JSON.parse(raw.toString()) as WsClientMessage;
        } catch {
          this.send(ws, { type: 'error', code: 'BAD_JSON', message: 'Invalid JSON payload' });
          return;
        }

        if (!authed) {
          if (msg.type === 'auth' && msg.token === this.token) {
            authed = true;
            if (authTimer) clearTimeout(authTimer);
            const sid = this.store.markSessionActive(msg.sessionId);
            this.clientSessions.set(ws, sid);
            if (msg.clientId) this.clientIds.set(ws, msg.clientId);
            this.send(ws, { type: 'auth_ok', sessionId: sid });
            this.send(ws, { type: 'state', snapshot: this.store.getSnapshot(sid) });
          } else {
            this.send(ws, { type: 'auth_error', message: 'Invalid token' });
            ws.close(4003, 'Invalid token');
          }
          return;
        }

        void this.handleClientMessage(ws, msg);
      });

      ws.on('close', () => {
        if (authTimer) clearTimeout(authTimer);
        this.clientSessions.delete(ws);
        this.clientIds.delete(ws);
        this.store.flushAllDirtyToDisk();
      });
    });

    return this.port;
  }

  private resolveMsgSession(ws: WebSocket, explicitSid?: string): string {
    if (explicitSid && explicitSid.trim()) {
      const sid = this.store.markSessionActive(explicitSid);
      this.clientSessions.set(ws, sid);
      return sid;
    }
    return this.clientSessions.get(ws) ?? this.store.markSessionActive(undefined);
  }

  private async handleClientMessage(ws: WebSocket, msg: WsClientMessage): Promise<void> {
    const requestId = 'requestId' in msg ? msg.requestId : undefined;
    try {
      switch (msg.type) {
        case 'ping':
          this.send(ws, { type: 'pong' });
          break;
        case 'bind_session': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          this.send(ws, { type: 'state', snapshot: this.store.getSnapshot(sid) });
          break;
        }
        case 'get_state': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          this.send(ws, { type: 'state', snapshot: this.store.getSnapshot(sid) });
          break;
        }
        case 'sync': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const clientId = msg.clientId ?? this.clientIds.get(ws);
          if (clientId) this.clientIds.set(ws, clientId);
          const res = this.store.syncFromUi({
            sessionId: sid,
            clientId,
            docId: msg.docId,
            content: msg.content,
            expectedRevision: msg.expectedRevision,
            selection: msg.selection,
            nativeContextActive: msg.nativeContextActive,
            forceSelectionInject: msg.forceSelectionInject,
            pendingDirective: msg.pendingDirective,
          });
          this.send(ws, {
            type: 'sync_ack',
            requestId: msg.requestId,
            clientId,
            docId: msg.docId,
            revision: res.snapshot.revision,
            dirty: res.snapshot.dirty,
            conflict: res.conflict,
            snapshot: res.conflict ? res.snapshot : undefined,
          });
          break;
        }
        case 'pin_add': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.addPinnedQuote({
            sessionId: sid,
            selection: msg.selection,
            nativeContextActive: msg.nativeContextActive,
          });
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'pin_remove': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.removePinnedQuote(
            msg.pinId,
            sid,
            msg.nativeContextActive
          );
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'pin_clear': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.clearPinnedQuotes(sid, msg.nativeContextActive);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'update_settings': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.updateSettings(msg.patch, sid);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'queue_global_handoff': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.queueGlobalHandoff({
            sessionId: sid,
            promptPrefix: msg.promptPrefix,
            selection: msg.selection,
            pendingDirective: msg.pendingDirective,
          });
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'clear_global_handoff': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.clearGlobalHandoff(sid);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'save': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.saveDocument(msg.docId, msg.saveAsPath, sid);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'save_copy': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.saveCopy(msg.docId, msg.targetPath, sid);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'open_file': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.openFile(msg.filePath, { sessionId: sid });
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'mount_host_file': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.mountVirtualHostFile({
            sessionId: sid,
            resourceUri: msg.resourceUri,
            name: msg.name,
            content: msg.content,
          });
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'browse_dir': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.browseDirectory(msg.dirPath, sid);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'create_file': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.createFileInDir({
            sessionId: sid,
            dirPath: msg.dirPath,
            fileName: msg.fileName,
            initialContent: msg.initialContent,
          });
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'close_to_workspace': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.closeToWorkspace(sid);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'review': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.resolveProposal(msg.docId, msg.decision, sid);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'resolve_disk_conflict': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.resolveDiskConflict(msg.docId, msg.resolution, sid);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'plugin_update': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = await this.store.runPluginUpdate(msg.action, msg.force ?? true, sid);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
      }
    } catch (err) {
      this.send(ws, {
        type: 'error',
        requestId,
        code: 'OP_FAILED',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private send(ws: WebSocket, msg: WsServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.store.closeWatchers();
    for (const ws of this.clientSessions.keys()) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.clientSessions.clear();
    this.clientIds.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
