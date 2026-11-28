import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import type { DocumentStore } from './documentStore.js';
import type { WsClientMessage, WsServerMessage } from '../shared/protocol.js';

export class WsBridgeServer {
  private readonly store: DocumentStore;
  private readonly token: string;
  private readonly wss: WebSocketServer;
  private readonly authedClients = new Set<WebSocket>();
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

    this.unsubscribe = this.store.subscribe((snapshot) => {
      this.broadcast({ type: 'state', snapshot });
    });

    this.wss.on('connection', (ws, req) => {
      let authed = false;
      try {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (reqUrl.searchParams.get('token') === this.token) {
          authed = true;
          this.authedClients.add(ws);
          this.send(ws, { type: 'auth_ok' });
          this.send(ws, { type: 'state', snapshot: this.store.getSnapshot() });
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
            this.authedClients.add(ws);
            this.send(ws, { type: 'auth_ok' });
            this.send(ws, { type: 'state', snapshot: this.store.getSnapshot() });
          } else {
            this.send(ws, { type: 'auth_error', message: 'Invalid token' });
            ws.close(4003, 'Invalid token');
          }
          return;
        }

        this.handleClientMessage(ws, msg);
      });

      ws.on('close', () => {
        if (authTimer) clearTimeout(authTimer);
        this.authedClients.delete(ws);
        // Zero-Teardown safety: flush any buffered edits to disk immediately on pane close
        this.store.flushAllDirtyToDisk();
      });
    });

    return this.port;
  }

  private handleClientMessage(ws: WebSocket, msg: WsClientMessage): void {
    try {
      switch (msg.type) {
        case 'ping':
          this.send(ws, { type: 'pong' });
          break;
        case 'get_state':
          this.send(ws, { type: 'state', snapshot: this.store.getSnapshot() });
          break;
        case 'sync': {
          const res = this.store.syncFromUi({
            docId: msg.docId,
            content: msg.content,
            expectedRevision: msg.expectedRevision,
            selection: msg.selection,
          });
          this.send(ws, {
            type: 'sync_ack',
            requestId: msg.requestId,
            revision: res.snapshot.revision,
            dirty: res.snapshot.dirty,
            conflict: res.conflict,
            snapshot: res.conflict ? res.snapshot : undefined,
          });
          break;
        }
        case 'save': {
          const snapshot = this.store.saveDocument(msg.docId, msg.saveAsPath);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'save_copy': {
          const snapshot = this.store.saveCopy(msg.docId, msg.targetPath);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'open_file': {
          const snapshot = this.store.openFile(msg.filePath);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'browse_dir': {
          const snapshot = this.store.browseDirectory(msg.dirPath, Boolean(msg.setAsWorkspace));
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'create_file': {
          const snapshot = this.store.createFileInDir({
            dirPath: msg.dirPath,
            fileName: msg.fileName,
            initialContent: msg.initialContent,
          });
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'close_to_workspace': {
          const snapshot = this.store.closeToWorkspace();
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'review': {
          const snapshot = this.store.resolveProposal(msg.docId, msg.decision);
          this.send(ws, { type: 'state', snapshot });
          break;
        }
      }
    } catch (err) {
      this.send(ws, {
        type: 'error',
        requestId: 'requestId' in msg ? msg.requestId : undefined,
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private send(ws: WebSocket, msg: WsServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private broadcast(msg: WsServerMessage): void {
    const raw = JSON.stringify(msg);
    for (const ws of this.authedClients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
  }

  async stop(): Promise<void> {
    this.store.flushAllDirtyToDisk();
    this.unsubscribe?.();
    for (const ws of this.authedClients) {
      ws.close();
    }
    this.authedClients.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
