import crypto from 'node:crypto';
import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { DocumentStore } from './documentStore.js';
import type { WsClientMessage, WsServerMessage } from '../shared/protocol.js';
import { resolvePreviewCanvas, resolvePreviewMedia } from './mediaResolver.js';
import { loadMermaidVendorAssetAsync } from './vendorAssets.js';

export class WsBridgeServer {
  private readonly store: DocumentStore;
  private readonly uiDir?: string;
  private readonly token: string;
  private readonly mediaToken: string;
  private readonly httpServer: http.Server;
  private readonly wss: WebSocketServer;
  private readonly clientSessions = new Map<WebSocket, string>();
  private readonly clientIds = new Map<WebSocket, string>();
  private unsubscribe?: () => void;
  private unsubscribeTakeover?: () => void;
  private port = 0;

  constructor(store: DocumentStore, options?: { uiDir?: string }) {
    this.store = store;
    this.uiDir = options?.uiDir;
    this.token = crypto.randomBytes(32).toString('hex');
    this.mediaToken = crypto.randomBytes(32).toString('hex');
    this.httpServer = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.wss = new WebSocketServer({ server: this.httpServer });
  }

  private constantTimeEquals(candidate: string | null, expected: string): boolean {
    if (!candidate || candidate.length !== expected.length) return false;
    try {
      return crypto.timingSafeEqual(
        Buffer.from(candidate, 'utf8'),
        Buffer.from(expected, 'utf8')
      );
    } catch {
      return false;
    }
  }

  private isValidMediaOrWsToken(candidate: string | null): boolean {
    return (
      this.constantTimeEquals(candidate, this.mediaToken) ||
      this.constantTimeEquals(candidate, this.token)
    );
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const commonCorsHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
    };

    if (req.method === 'OPTIONS') {
      res.writeHead(204, commonCorsHeaders);
      res.end();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, commonCorsHeaders);
      res.end('Method Not Allowed');
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(req.url ?? '/', `http://127.0.0.1:${this.port || 80}`);
    } catch {
      res.writeHead(400, commonCorsHeaders);
      res.end('Bad Request');
      return;
    }

    const reqToken = parsed.searchParams.get('token');
    if (parsed.pathname === '/amark-health') {
      if (!this.constantTimeEquals(reqToken, this.token)) {
        res.writeHead(403, { ...commonCorsHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      res.writeHead(200, {
        ...commonCorsHeaders,
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(
        JSON.stringify({
          ok: true,
          wsPort: this.port,
          activeClients: this.clientSessions.size,
        })
      );
      return;
    }

    if (!this.isValidMediaOrWsToken(reqToken)) {
      res.writeHead(403, { ...commonCorsHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (parsed.pathname === '/amark-media') {
      const src = parsed.searchParams.get('src') ?? '';
      const sessionId = parsed.searchParams.get('sessionId') ?? undefined;
      const docId = parsed.searchParams.get('docId') ?? undefined;
      const docPath = parsed.searchParams.get('docPath') ?? undefined;

      const media = await resolvePreviewMedia(this.store, {
        sessionId,
        docId,
        docPath,
        src,
      });

      if (!media.ok) {
        res.writeHead(media.status, {
          ...commonCorsHeaders,
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(media.error);
        return;
      }

      if (media.etag && req.headers['if-none-match'] === media.etag) {
        res.writeHead(304, {
          ...commonCorsHeaders,
          ETag: media.etag,
          'Cache-Control': 'private, max-age=300',
        });
        res.end();
        return;
      }

      const headers: Record<string, string | number> = {
        ...commonCorsHeaders,
        'Content-Type': media.mimeType,
        'Content-Length': media.buffer.byteLength,
        'Cache-Control': 'private, max-age=300',
      };
      if (media.etag) {
        headers.ETag = media.etag;
      }
      if (media.isSvg) {
        headers['Content-Security-Policy'] =
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:";
      }

      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(media.buffer);
      }
      return;
    }

    if (parsed.pathname === '/amark-canvas') {
      const src = parsed.searchParams.get('src') ?? '';
      const sessionId = parsed.searchParams.get('sessionId') ?? undefined;
      const docId = parsed.searchParams.get('docId') ?? undefined;
      const docPath = parsed.searchParams.get('docPath') ?? undefined;

      const resolved = resolvePreviewCanvas(this.store, {
        sessionId,
        docId,
        docPath,
        src,
      });

      if (!resolved.ok) {
        res.writeHead(resolved.status, {
          ...commonCorsHeaders,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ ok: false, error: resolved.error }));
        return;
      }

      if (resolved.etag && req.headers['if-none-match'] === resolved.etag) {
        res.writeHead(304, {
          ...commonCorsHeaders,
          ETag: resolved.etag,
          'Cache-Control': 'private, max-age=30',
        });
        res.end();
        return;
      }

      const payloadBuf = Buffer.from(
        JSON.stringify({
          ok: true,
          displayPath: resolved.displayPath,
          rawJson: resolved.rawJson,
          canvas: resolved.canvas,
        }),
        'utf8'
      );
      res.writeHead(200, {
        ...commonCorsHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': payloadBuf.byteLength,
        ETag: resolved.etag,
        'Cache-Control': 'private, max-age=30',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(payloadBuf);
      }
      return;
    }

    if (parsed.pathname === '/amark-vendor/mermaid.js') {
      const asset = await loadMermaidVendorAssetAsync(this.uiDir);
      if (!asset) {
        res.writeHead(404, { ...commonCorsHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Mermaid vendor bundle not found');
        return;
      }
      if (req.headers['if-none-match'] === asset.etag) {
        res.writeHead(304, {
          ...commonCorsHeaders,
          ETag: asset.etag,
          'Cache-Control': 'private, max-age=86400',
        });
        res.end();
        return;
      }
      const acceptEnc = String(req.headers['accept-encoding'] ?? '');
      const useGzip = /\bgzip\b/i.test(acceptEnc);
      if (useGzip) {
        res.writeHead(200, {
          ...commonCorsHeaders,
          'Content-Type': 'application/javascript; charset=utf-8',
          'Content-Length': asset.gzipBuffer.byteLength,
          'Content-Encoding': 'gzip',
          'Cache-Control': 'private, max-age=86400',
          ETag: asset.etag,
          Vary: 'Accept-Encoding',
        });
        if (req.method === 'HEAD') {
          res.end();
        } else {
          res.end(asset.gzipBuffer);
        }
        return;
      }

      const fsPromises = await import('node:fs/promises');
      const rawBuf = await fsPromises.readFile(asset.filePath);
      res.writeHead(200, {
        ...commonCorsHeaders,
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': rawBuf.byteLength,
        'Cache-Control': 'private, max-age=86400',
        ETag: asset.etag,
        Vary: 'Accept-Encoding',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(rawBuf);
      }
      return;
    }

    res.writeHead(404, commonCorsHeaders);
    res.end('Not Found');
  }

  getPort(): number {
    return this.port;
  }

  getToken(): string {
    return this.token;
  }

  getMediaToken(): string {
    return this.mediaToken;
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(0, '127.0.0.1', () => {
        const addr = this.httpServer.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
          resolve();
        } else {
          reject(new Error('Failed to bind local HTTP/WebSocket port'));
        }
      });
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

    // When an explicit conversation document open (`<cid>.preload.json` or `amark_open(filePath)`)
    // targets `targetSid`, and Antigravity reused the single live side-pane WebView from an older
    // conversation (`nonDefaultOpenClients.length === 1` and `0` clients currently on `targetSid`),
    // rebind that reused side-pane socket so the new document appears on the 1st click without cross-window hijack!
    this.unsubscribeTakeover = this.store.subscribeSessionTakeover((targetSid, snapshot) => {
      let hasTargetClient = false;
      const nonDefaultOpenClients: WebSocket[] = [];
      for (const [ws, clientSid] of this.clientSessions.entries()) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        if (clientSid === targetSid) {
          hasTargetClient = true;
          break;
        }
        if (clientSid !== 'default') {
          nonDefaultOpenClients.push(ws);
        }
      }
      if (!hasTargetClient && nonDefaultOpenClients.length === 1) {
        const ws = nonDefaultOpenClients[0];
        this.clientSessions.set(ws, targetSid);
        this.send(ws, {
          type: 'session_rebound',
          sessionId: targetSid,
          snapshot,
        });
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
          if (sid === 'default') {
            this.store.onGlobalEntryOpened();
          } else {
            this.store.syncGlobalFromSession(sid);
          }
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
            revision: res.revision,
            dirty: res.dirty,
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
          this.send(ws, { type: 'state', snapshot, requestId: msg.requestId });
          break;
        }
        case 'pin_remove': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.removePinnedQuote(
            msg.pinId,
            sid,
            msg.nativeContextActive
          );
          this.send(ws, { type: 'state', snapshot, requestId: msg.requestId });
          break;
        }
        case 'pin_clear': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.clearPinnedQuotes(sid, msg.nativeContextActive);
          this.send(ws, { type: 'state', snapshot, requestId: msg.requestId });
          break;
        }
        case 'pin_update_composer': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.updatePinnedComposer({
            sessionId: sid,
            leadNote: msg.leadNote,
            notesById: msg.notesById,
            orderedPinIds: msg.orderedPinIds,
          });
          this.send(ws, { type: 'state', snapshot, requestId: msg.requestId });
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
          const snapshot = this.store.openFile(msg.filePath, {
            sessionId: sid,
            allowOutsideWorkspace: Boolean(msg.grantExternal),
          });
          this.send(ws, { type: 'state', snapshot });
          break;
        }
        case 'probe_path_input': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const probe = this.store.probePathInput(msg.rawInput, sid);
          this.send(ws, {
            type: 'path_probe_result',
            requestId: msg.requestId,
            probe,
          });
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
        case 'set_global_workspace': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const snapshot = this.store.setGlobalWorkspace({
            sessionId: sid,
            workspacePath: msg.workspacePath,
            pinMode: msg.pinMode,
          });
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
        case 'preview_conversation_workspace': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const preview = await this.store.previewConversationWorkspace(msg.filePath, sid);
          this.send(ws, {
            type: 'workspace_preview',
            requestId: msg.requestId,
            preview,
          });
          break;
        }
        case 'start_conversation': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const { result, snapshot } = await this.store.startConversationForFile({
            idempotencyKey: msg.idempotencyKey ?? msg.requestId,
            sessionId: sid,
            filePath: msg.filePath,
            prompt: msg.prompt,
            title: msg.title,
            model: msg.model,
            selection: msg.selection,
            pendingDirective: msg.pendingDirective,
          });
          this.send(ws, {
            type: 'conversation_started',
            requestId: msg.requestId,
            result,
            snapshot,
          });
          break;
        }
        case 'prepare_native_new_conversation': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const prepared = this.store.prepareNativeNewConversation({
            sessionId: sid,
            filePath: msg.filePath,
            prompt: msg.prompt,
            selection: msg.selection,
            pendingDirective: msg.pendingDirective,
          });
          this.send(ws, {
            type: 'native_new_prepared',
            requestId: msg.requestId,
            prepared,
          });
          break;
        }
        case 'commit_native_new_conversation': {
          const sid = this.resolveMsgSession(ws, msg.sessionId);
          const { result, snapshot } = this.store.commitNativeNewConversation({
            sessionId: sid,
            handoffId: msg.handoffId,
            conversationId: msg.conversationId,
            filePath: msg.filePath,
            selection: msg.selection,
          });
          this.send(ws, {
            type: 'conversation_started',
            requestId: msg.requestId,
            result,
            snapshot,
          });
          break;
        }
        case 'abort_native_new_conversation': {
          this.store.abortNativeNewConversation(msg.handoffId);
          break;
        }
        case 'startup_diag': {
          this.store.recordStartupDiagnostic(msg.diagnostic);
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
    this.unsubscribeTakeover?.();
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
      this.wss.close(() => {
        this.httpServer.close(() => resolve());
      });
    });
  }
}
