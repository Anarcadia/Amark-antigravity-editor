import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { parseHostFileUri } from './fsPlatform.js';
import { RootsListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { DocumentStore } from './documentStore.js';
import type { WsBridgeServer } from './wsBridge.js';
import { resolvePreviewCanvas, resolvePreviewMedia } from './mediaResolver.js';
import { readMermaidVendorGzipChunkAsync } from './vendorAssets.js';
import type {
  BootConfig,
  DocumentSnapshot,
  PendingHookDirective,
  SelectionInfo,
} from '../shared/protocol.js';
import { AMARK_VERSION } from '../shared/version.js';

export const APP_URI = 'ui://amark/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';
export { AMARK_VERSION };

const MAX_INLINE_SNAPSHOT_CHARS = 200_000;

export interface CreateMcpServerOptions {
  store: DocumentStore;
  wsBridge?: WsBridgeServer;
  uiDir?: string;
  resolveHtml: () => string;
}

const SELECTION_SCHEMA = z
  .object({
    text: z.string(),
    isEmpty: z.boolean(),
    fromLine: z.number(),
    toLine: z.number(),
    mode: z.enum(['wysiwyg', 'source']),
  })
  .nullable()
  .optional();

const PENDING_DIRECTIVE_SCHEMA = z
  .object({
    id: z.string().max(128),
    kind: z.enum(['quick_translate', 'refined_selection', 'refined_document']),
    targetSessionId: z.string().max(128).optional(),
    baseRevision: z.string().max(64).optional(),
    uiLocale: z.enum(['zh-CN', 'en', 'ja', 'ko']),
    targetLang: z.enum(['zh-CN', 'en', 'ja', 'ko']),
    styleId: z
      .enum([
        'storytelling',
        'elegant',
        'formal',
        'technical',
        'academic',
        'business',
        'conversational',
        'humorous',
        'literal',
      ])
      .optional(),
    deliveryChoice: z.enum(['overwrite', 'new_file']).optional(),
    customGlossary: z.string().max(8000).optional(),
    createdAt: z.string().max(64),
  })
  .nullable()
  .optional();

function extractSessionId(extra: unknown, explicitSessionId?: string): string | undefined {
  if (explicitSessionId && explicitSessionId.trim()) {
    return explicitSessionId.trim();
  }
  const meta = (extra as { _meta?: Record<string, unknown> } | undefined)?._meta;
  const cid =
    meta?.['antigravity.google/conversation_id'] ??
    meta?.['antigravity.google/root_conversation_id'];
  return typeof cid === 'string' && cid.trim() ? cid.trim() : undefined;
}

function injectBootConfig(html: string, config: BootConfig): string {
  const safeJson = JSON.stringify(config).replace(/</g, '\\u003c');
  const scriptTag = `<script>window.__AMARK_BOOT__=${safeJson};</script>`;
  if (html.includes('</head>')) {
    return html.replace('</head>', `${scriptTag}</head>`);
  }
  return `${scriptTag}${html}`;
}

function buildCompactStructuredSnapshot(snapshot: DocumentSnapshot): Record<string, unknown> {
  const tooLargeForTrajectory = snapshot.content.length > MAX_INLINE_SNAPSHOT_CHARS;
  return {
    ...snapshot,
    content: tooLargeForTrajectory ? '' : snapshot.content,
    deferredContent: tooLargeForTrajectory,
    contentChars: snapshot.content.length,
  };
}

export function loadHtmlFromDiskOrFallback(htmlPath: string): string {
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>Amark</title></head><body><p>Amark UI bundle not found at ${htmlPath}. Run <code>pnpm run build:ui</code>.</p></body></html>`;
}

export function createAmarkMcpServer(options: CreateMcpServerOptions): McpServer {
  const { store, wsBridge, resolveHtml } = options;

  const server = new McpServer(
    { name: 'amark', version: AMARK_VERSION },
    { capabilities: { resources: {}, tools: {} } }
  );

  const refreshHostRoots = async () => {
    try {
      const clientCaps = server.server.getClientCapabilities();
      if (!clientCaps?.roots) return;
      const res = await server.server.listRoots();
      const paths: string[] = [];
      for (const r of res.roots ?? []) {
        if (r.uri.startsWith('file://')) {
          try {
            paths.push(parseHostFileUri(r.uri));
          } catch {
            // ignore unparseable URI
          }
        }
      }
      if (paths.length > 0) {
        store.setHostWorkspaces(paths);
      }
    } catch {
      // Host may not implement roots/list despite capability; silently fall back
    }
  };

  server.server.oninitialized = () => {
    void refreshHostRoots();
  };

  server.server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
    await refreshHostRoots();
  });

  const wsPort = wsBridge?.getPort() ?? 0;
  const connectDomains =
    wsPort > 0 ? [`ws://127.0.0.1:${wsPort}`, `http://127.0.0.1:${wsPort}`] : [];
  const resourceDomains = wsPort > 0 ? [`http://127.0.0.1:${wsPort}`] : [];

  server.registerResource(
    'amark_ui',
    APP_URI,
    {
      title: 'Amark Editor UI',
      description:
        'Side-pane session-locked workspace WYSIWYG + Source collaborative Markdown editor UI for Antigravity.',
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
          ...(connectDomains.length > 0
            ? { csp: { connectDomains, resourceDomains } }
            : {}),
        },
      },
    },
    async () => {
      const rawHtml = resolveHtml();
      const port = wsBridge?.getPort() ?? 0;
      const token = wsBridge?.getToken() ?? '';
      const mediaToken = wsBridge?.getMediaToken() ?? '';
      const defaultSessionId = store.getLastSessionId();
      const chuanbanThemeActive = store.isChuanbanThemeActive();
      const hostThemeState = chuanbanThemeActive ? store.readHostThemeState() : null;
      const injected = injectBootConfig(
        rawHtml,
        port > 0
          ? {
              wsPort: port,
              wsToken: token,
              mediaToken,
              defaultSessionId,
              supportsSelectionOnlySync: true,
              chuanbanThemeActive,
              hostThemeState,
            }
          : {
              defaultSessionId,
              supportsSelectionOnlySync: true,
              chuanbanThemeActive,
              hostThemeState,
            }
      );
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME_TYPE,
            text: injected,
            _meta: {
              ui: {
                prefersBorder: false,
                ...(port > 0
                  ? {
                      csp: {
                        connectDomains: [`ws://127.0.0.1:${port}`, `http://127.0.0.1:${port}`],
                        resourceDomains: [`http://127.0.0.1:${port}`],
                      },
                    }
                  : {}),
              },
            },
          },
        ],
      };
    }
  );

  // 1. Model + Entrypoint tool: amark_open (supports empty {} args for side-pane "+" menu)
  server.registerTool(
    'amark_open',
    {
      title: 'Open Amark Editor',
      description:
        'Open the Amark side-pane collaborative Markdown editor locked to the current conversation workspace root. Pass {} to open the workspace file browser or active document, or pass filePath to open a file.',
      inputSchema: {
        filePath: z.string().optional().describe('Optional path to a Markdown/text file inside the workspace'),
        workspaceDir: z
          .string()
          .optional()
          .describe('Optional authoritative workspace root of the calling conversation'),
        createIfMissing: z
          .boolean()
          .optional()
          .describe('Create the file on disk if filePath does not exist yet'),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Amark' },
            { type: 'global', title: 'Amark' },
          ],
        },
      },
    },
    async (args, extra) => {
      try {
        const sessionId = store.markSessionActive(extractSessionId(extra));
        if (args.workspaceDir) {
          store.recordConversationWorkspace(sessionId, args.workspaceDir);
        }
        if (sessionId === 'default') {
          store.onGlobalEntryOpened();
        } else {
          store.syncGlobalFromSession(sessionId);
        }
        const snapshot = args.filePath
          ? store.openFile(args.filePath, {
              sessionId,
              createIfMissing: args.createIfMissing,
              allowOutsideWorkspace: true,
            })
          : store.getSnapshot(sessionId);
        if (args.filePath && sessionId !== 'default') {
          store.notifyExplicitSessionOpen(sessionId);
        }

        const summary = snapshot.hasActiveDocument
          ? [
              `Opened in Amark: ${snapshot.filePath}`,
              `Workspace root: ${snapshot.workspace.workspaceRoot}`,
              `Revision: ${snapshot.revision} | Auto-save dirty: ${snapshot.dirty}`,
              snapshot.pendingProposal
                ? `Pending AI review proposal: ${snapshot.pendingProposal.id} (${snapshot.pendingProposal.summary})`
                : null,
            ]
              .filter(Boolean)
              .join('\n')
          : `Opened Amark Workspace (${snapshot.workspace.workspaceRoot}, ${snapshot.workspace.entries.length} entries)`;

        return {
          content: [{ type: 'text', text: summary }],
          structuredContent: buildCompactStructuredSnapshot(snapshot),
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Failed to open: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }
    }
  );

  // 1b. Host-invoked Custom File Viewer/Editor for .md links in chat & file tree
  //     (Per https://antigravity.google/docs/mcp-apps: separate tool with `type: "file"`,
  //      hidden from model, receives `{ file: { name, resourceUri: "antigravity-file://..." } }`)
  server.registerTool(
    'amark_file_viewer',
    {
      title: 'Amark',
      description: 'Open Markdown documents directly in Amark collaborative side-pane editor.',
      inputSchema: {
        file: z
          .object({
            name: z.string(),
            resourceUri: z.string(),
          })
          .optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            {
              type: 'file',
              title: 'Amark',
              extensions: ['.md', '.markdown', '.mdown', '.mkd', '.mdx'],
            },
          ],
        },
      },
    },
    async (args, extra) => {
      const sessionId = store.markSessionActive(extractSessionId(extra));
      if (sessionId !== 'default') {
        store.syncGlobalFromSession(sessionId);
      }
      const snapshot = store.getSnapshot(sessionId);
      const fileName = args.file?.name ?? 'Markdown';
      return {
        content: [{ type: 'text', text: `Opened ${fileName} in Amark` }],
        structuredContent: {
          ...buildCompactStructuredSnapshot(snapshot),
          hostFile: args.file ?? null,
        },
      };
    }
  );

  // 2. Model tool: amark_read
  server.registerTool(
    'amark_read',
    {
      title: 'Read Amark Document & Selection',
      description:
        'Read the current active document buffer, revision token, fresh active selection, locked workspace root, and pending AI review status from Amark. Call only when you actually need to inspect the active Amark buffer or obtain a fresh revision token.',
      inputSchema: {
        filePath: z.string().optional().describe('Optional filePath if reading a cached file'),
      },
    },
    async (args, extra) => {
      const sessionId = store.markSessionActive(extractSessionId(extra));
      const snapshot = store.getSnapshot(sessionId, args.filePath);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                sessionId: snapshot.sessionId,
                hasActiveDocument: snapshot.hasActiveDocument,
                docId: snapshot.docId,
                filePath: snapshot.filePath,
                title: snapshot.title,
                revision: snapshot.revision,
                dirty: snapshot.dirty,
                externalModified: snapshot.externalModified,
                selection: snapshot.selection,
                pinnedQuotes: snapshot.pinnedQuotes,
                hasPendingProposal: Boolean(snapshot.pendingProposal),
                workspaceRoot: snapshot.workspace.workspaceRoot,
                canCreateConversation: snapshot.canCreateConversation,
                bridgeSource: snapshot.bridgeSource,
                knownProjectsCount: snapshot.knownProjectsCount,
                content: snapshot.content,
              },
              null,
              2
            ),
          },
        ],
        structuredContent: buildCompactStructuredSnapshot(snapshot),
      };
    }
  );

  // 3. Model tool: amark_edit (pure backend tool — NO `_meta.ui` so it NEVER embeds a second editor iframe inside the left chat stream!)
  server.registerTool(
    'amark_edit',
    {
      title: 'Edit Amark Document',
      description:
        'Directly edit the active Amark document in the right side pane with optimistic revision locking and automatic 1-click undo safety. Prefer action="replace_match" over full-document action="write" for localized edits to avoid resending the entire document buffer. Defaults to delivery="apply" so edits appear immediately in the right editor.',
      inputSchema: {
        action: z
          .enum([
            'write',
            'replace_selection',
            'replace_match',
            'cjk_format',
            'cjk_spacing',
            'cjk_punctuation',
          ])
          .describe(
            'Edit action to perform (cjk_format runs CJK排版优化 using the active typography template)'
          ),
        filePath: z.string().optional().describe('Optional filePath to open before editing'),
        expected_revision: z
          .string()
          .optional()
          .describe('Expected revision token from amark_read/amark_open for optimistic concurrency'),
        content: z.string().optional().describe('New content for write or replace_selection'),
        search: z.string().optional().describe('Exact substring to locate for replace_match'),
        replace: z.string().optional().describe('Replacement string for replace_match'),
        delivery: z
          .enum(['apply', 'propose'])
          .optional()
          .default('apply')
          .describe('apply (default) = update right-pane canvas immediately with 1-click undo; propose = stage diff proposal'),
        summary: z.string().optional().describe('Short human-readable summary of the edit'),
      },
    },
    async (args, extra) => {
      const sessionId = store.markSessionActive(extractSessionId(extra));
      const result = store.applyAgentEdit({
        sessionId,
        action: args.action,
        filePath: args.filePath,
        expectedRevision: args.expected_revision,
        content: args.content,
        search: args.search,
        replace: args.replace,
        delivery: args.delivery,
        summary: args.summary,
      });

      if (!result.ok) {
        return {
          isError: true,
          content: [{ type: 'text', text: `${result.code}: ${result.message}` }],
          structuredContent: {
            code: result.code,
            current_revision: result.current_revision,
            dirty: result.dirty,
          },
        };
      }

      const { snapshot, mode } = result;
      const text =
        mode === 'proposed'
          ? `Proposed edit (${snapshot.pendingProposal?.summary}) on ${snapshot.filePath} at base ${snapshot.revision}. Waiting for user Accept/Reject in Amark.`
          : `Applied edit to ${snapshot.filePath}. New revision: ${snapshot.revision}, dirty: ${snapshot.dirty}.`;

      return {
        content: [{ type: 'text', text }],
        structuredContent: buildCompactStructuredSnapshot(snapshot),
      };
    }
  );

  // 4. App-only tools (hidden from model; callable only by iframe UI via app.callServerTool)
  const APP_ONLY_META = { ui: { visibility: ['app'] as ('app' | 'model')[] } };

  server.registerTool(
    'amark_app_state',
    {
      title: 'App State Snapshot',
      description: 'Internal app-only tool to fetch full DocumentSnapshot.',
      inputSchema: {
        sessionId: z.string().optional(),
        filePath: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      const snapshot = store.getSnapshot(sid, args.filePath);
      return {
        content: [{ type: 'text', text: snapshot.revision }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'amark_app_sync',
    {
      title: 'App Sync Buffer',
      description: 'Internal app-only tool to sync UI edits & selection to server state with auto-save.',
      inputSchema: {
        sessionId: z.string().optional(),
        clientId: z.string().optional(),
        docId: z.string(),
        content: z.string().optional(),
        expectedRevision: z.string().optional(),
        selection: SELECTION_SCHEMA,
        nativeContextActive: z.boolean().optional(),
        forceSelectionInject: z.boolean().optional(),
        pendingDirective: PENDING_DIRECTIVE_SCHEMA,
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      const res = store.syncFromUi({
        sessionId: sid,
        clientId: args.clientId,
        docId: args.docId,
        content: args.content,
        expectedRevision: args.expectedRevision,
        selection: args.selection as SelectionInfo | null | undefined,
        nativeContextActive: args.nativeContextActive,
        forceSelectionInject: args.forceSelectionInject,
        pendingDirective: args.pendingDirective as PendingHookDirective | null | undefined,
      });
      return {
        content: [{ type: 'text', text: res.revision }],
        structuredContent: {
          accepted: res.accepted,
          conflict: res.conflict,
          revision: res.revision,
          dirty: res.dirty,
          snapshot: res.conflict ? res.snapshot : undefined,
        },
      };
    }
  );

  server.registerTool(
    'amark_app_save',
    {
      title: 'App Flush Save Document',
      description: 'Internal app-only tool to flush current buffer to disk immediately.',
      inputSchema: {
        sessionId: z.string().optional(),
        docId: z.string().optional(),
        saveAsPath: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      try {
        const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
        const snapshot = store.saveDocument(args.docId, args.saveAsPath, sid);
        return {
          content: [{ type: 'text', text: `Saved ${snapshot.filePath} (${snapshot.revision})` }],
          structuredContent: snapshot as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.registerTool(
    'amark_app_open_file',
    {
      title: 'App Open File',
      description:
        'Internal app-only tool to open an existing file inside workspace or via explicit user path grant.',
      inputSchema: {
        sessionId: z.string().optional(),
        filePath: z.string(),
        grantExternal: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      try {
        const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
        const snapshot = store.openFile(args.filePath, {
          sessionId: sid,
          allowOutsideWorkspace: Boolean(args.grantExternal),
        });
        return {
          content: [{ type: 'text', text: snapshot.filePath ?? snapshot.title }],
          structuredContent: snapshot as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.registerTool(
    'amark_app_workspace',
    {
      title: 'App Workspace Directory Operations',
      description:
        'Internal app-only tool for browsing subdirectories within the locked workspace root, probing path inputs, creating new files, returning to directory browser, and saving copies.',
      inputSchema: {
        sessionId: z.string().optional(),
        action: z.enum([
          'browse_dir',
          'set_global_workspace',
          'create_file',
          'close_to_workspace',
          'save_copy',
          'probe_path',
        ]),
        dirPath: z.string().optional(),
        workspacePath: z.string().optional(),
        pinMode: z.enum(['keep', 'pin', 'unpin']).optional(),
        fileName: z.string().optional(),
        initialContent: z.string().optional(),
        docId: z.string().optional(),
        targetPath: z.string().optional(),
        rawInput: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      try {
        const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
        if (args.action === 'probe_path') {
          const probe = store.probePathInput(args.rawInput ?? '', sid);
          return {
            content: [{ type: 'text', text: `probe:${probe.reasonCode}` }],
            structuredContent: { probe } as unknown as Record<string, unknown>,
          };
        }
        let snapshot: DocumentSnapshot;
        switch (args.action) {
          case 'browse_dir':
            snapshot = store.browseDirectory(args.dirPath, sid);
            break;
          case 'set_global_workspace':
            snapshot = store.setGlobalWorkspace({
              sessionId: sid,
              workspacePath: args.workspacePath,
              pinMode: args.pinMode,
            });
            break;
          case 'create_file':
            snapshot = store.createFileInDir({
              sessionId: sid,
              dirPath: args.dirPath,
              fileName: args.fileName ?? '',
              initialContent: args.initialContent,
            });
            break;
          case 'close_to_workspace':
            snapshot = store.closeToWorkspace(sid);
            break;
          case 'save_copy':
            snapshot = store.saveCopy(args.docId, args.targetPath ?? '', sid);
            break;
        }
        return {
          content: [{ type: 'text', text: snapshot.filePath ?? snapshot.workspace.currentDir }],
          structuredContent: snapshot as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.registerTool(
    'amark_app_review',
    {
      title: 'App Review Proposal & Disk Conflict',
      description: 'Internal app-only tool to accept/reject a pending AI diff proposal or resolve an external disk conflict.',
      inputSchema: {
        sessionId: z.string().optional(),
        docId: z.string(),
        decision: z.enum([
          'accept',
          'reject',
          'undo_ai',
          'dismiss_ai_undo',
          'keep_local',
          'load_disk',
        ]),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      try {
        const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
        const snapshot =
          args.decision === 'keep_local' || args.decision === 'load_disk'
            ? store.resolveDiskConflict(args.docId, args.decision, sid)
            : store.resolveProposal(args.docId, args.decision, sid);
        return {
          content: [{ type: 'text', text: `${args.decision}:${snapshot.revision}` }],
          structuredContent: snapshot as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.registerTool(
    'amark_app_pin',
    {
      title: 'App Pinned Quotes Manage',
      description: 'Internal app-only tool to add, remove, or clear queued fixed quotes for the chat dialog.',
      inputSchema: {
        sessionId: z.string().optional(),
        action: z.enum(['add', 'remove', 'clear', 'update_composer']),
        selection: SELECTION_SCHEMA,
        pinId: z.string().optional(),
        nativeContextActive: z.boolean().optional(),
        leadNote: z.string().optional(),
        notesById: z.record(z.string(), z.string()).optional(),
        orderedPinIds: z.array(z.string()).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      let snapshot: DocumentSnapshot;
      switch (args.action) {
        case 'add':
          snapshot = store.addPinnedQuote({
            sessionId: sid,
            selection: (args.selection as SelectionInfo | null | undefined) ?? undefined,
            nativeContextActive: args.nativeContextActive,
          });
          break;
        case 'remove':
          snapshot = store.removePinnedQuote(
            args.pinId ?? '',
            sid,
            args.nativeContextActive
          );
          break;
        case 'clear':
          snapshot = store.clearPinnedQuotes(sid, args.nativeContextActive);
          break;
        case 'update_composer':
          snapshot = store.updatePinnedComposer({
            sessionId: sid,
            leadNote: args.leadNote,
            notesById: args.notesById,
            orderedPinIds: args.orderedPinIds,
          });
          break;
      }
      return {
        content: [{ type: 'text', text: `pins:${snapshot.pinnedQuotes.length}` }],
        // App-only tools return full snapshot (never strip `content` to '' on >200K char novels!)
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'amark_app_settings',
    {
      title: 'App Update Settings',
      description: 'Internal app-only tool to persist Amark UI & typography preferences.',
      inputSchema: {
        sessionId: z.string().optional(),
        locale: z.enum(['zh-CN', 'en', 'ja', 'ko']).optional(),
        themeMode: z.enum(['system', 'light', 'dark']).optional(),
        skinPreset: z
          .enum(['meadow-inkstone', 'forest-night', 'morandi', 'warm-parchment', 'absolutely'])
          .optional(),
        syncHostSkin: z.boolean().optional(),
        cjkTemplateId: z
          .enum([
            'vmark-default',
            'light-novel-corner',
            'clean-no-space',
            'english-prose',
            'ja-standard',
            'ja-novel',
          ])
          .optional(),
        cjkVisualSpacing: z.boolean().optional(),
        editorFontSize: z.enum(['sm', 'md', 'lg']).optional(),
        defaultMode: z.enum(['wysiwyg', 'source']).optional(),
        deAiPrompt: z.string().max(4000).optional(),
        expandPrompt: z.string().max(4000).optional(),
        reformatPresetId: z
          .enum(['markdown-repair', 'unicode-plain', 'obsidian-syntax'])
          .optional(),
        translateGlossary: z.string().max(8000).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      const patch: Record<string, unknown> = {};
      if (args.locale !== undefined) patch.locale = args.locale;
      if (args.themeMode !== undefined) patch.themeMode = args.themeMode;
      if (args.skinPreset !== undefined) patch.skinPreset = args.skinPreset;
      if (args.syncHostSkin !== undefined) patch.syncHostSkin = args.syncHostSkin;
      if (args.cjkTemplateId !== undefined) patch.cjkTemplateId = args.cjkTemplateId;
      if (args.cjkVisualSpacing !== undefined) patch.cjkVisualSpacing = args.cjkVisualSpacing;
      if (args.editorFontSize !== undefined) patch.editorFontSize = args.editorFontSize;
      if (args.defaultMode !== undefined) patch.defaultMode = args.defaultMode;
      if (args.deAiPrompt !== undefined) patch.deAiPrompt = args.deAiPrompt;
      if (args.expandPrompt !== undefined) patch.expandPrompt = args.expandPrompt;
      if (args.reformatPresetId !== undefined) patch.reformatPresetId = args.reformatPresetId;
      if (args.translateGlossary !== undefined) patch.translateGlossary = args.translateGlossary;
      const snapshot = store.updateSettings(patch, sid);
      return {
        content: [{ type: 'text', text: 'settings:updated' }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'amark_app_mount_host_file',
    {
      title: 'App Mount Host File Resource',
      description: 'Internal app-only tool to mirror an antigravity-file:// Markdown document into session state.',
      inputSchema: {
        sessionId: z.string().optional(),
        resourceUri: z.string(),
        name: z.string(),
        content: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      const snapshot = store.mountVirtualHostFile({
        sessionId: sid,
        resourceUri: args.resourceUri,
        name: args.name,
        content: args.content,
      });
      return {
        content: [{ type: 'text', text: snapshot.title }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'amark_app_handoff',
    {
      title: 'App Global-to-Chat Handoff',
      description: 'Internal app-only tool to queue or clear a global-view AI action handoff for the next conversation.',
      inputSchema: {
        sessionId: z.string().optional(),
        action: z.enum(['queue', 'clear']),
        promptPrefix: z.string().optional(),
        selection: SELECTION_SCHEMA,
        pendingDirective: PENDING_DIRECTIVE_SCHEMA,
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      const snapshot =
        args.action === 'queue' && args.selection && args.promptPrefix
          ? store.queueGlobalHandoff({
              sessionId: sid,
              promptPrefix: args.promptPrefix,
              selection: args.selection as SelectionInfo,
              pendingDirective: args.pendingDirective as PendingHookDirective | null | undefined,
            })
          : store.clearGlobalHandoff(sid);
      return {
        content: [{ type: 'text', text: `handoff:${args.action}` }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'amark_app_update',
    {
      title: 'App Plugin Self-Update',
      description: 'Internal app-only tool to check, install, or roll back Amark plugin updates.',
      inputSchema: {
        sessionId: z.string().optional(),
        action: z.enum(['check', 'install', 'rollback']),
        force: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      const snapshot = await store.runPluginUpdate(args.action, args.force ?? true, sid);
      return {
        content: [{ type: 'text', text: `update:${args.action}` }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    }
  );

  const MEDIA_RPC_CHUNK_BYTES = 512 * 1024; // 512 KB raw (~683 KB base64), safely under Antigravity's 1 MiB CallToolResult limit
  const MEDIA_RPC_CACHE_TTL_MS = 15_000;
  const mediaRpcChunkCache = new Map<
    string,
    { mimeType: string; buffer: Buffer; expiresAt: number }
  >();

  server.registerTool(
    'amark_app_read_media',
    {
      title: 'App Read Preview Image Fallback',
      description:
        'Internal app-only fallback tool to load authorized local/remote preview image bytes (with automatic <1MiB chunking for multi-MB screenshots) when loopback HTTP is unavailable.',
      inputSchema: {
        sessionId: z.string().optional(),
        docId: z.string().optional(),
        docPath: z.string().optional(),
        src: z.string().max(4096),
        chunkIndex: z.number().int().min(0).max(256).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      const chunkIdx = args.chunkIndex ?? 0;
      const cacheKey = `${sid}|${args.docId ?? ''}|${args.docPath ?? ''}|${args.src}`;
      const now = Date.now();

      for (const [k, v] of mediaRpcChunkCache.entries()) {
        if (v.expiresAt <= now) mediaRpcChunkCache.delete(k);
      }

      let cached = chunkIdx > 0 ? mediaRpcChunkCache.get(cacheKey) : undefined;
      if (!cached) {
        const media = await resolvePreviewMedia(store, {
          sessionId: sid,
          docId: args.docId,
          docPath: args.docPath,
          src: args.src,
        });
        if (!media.ok) {
          return {
            content: [{ type: 'text', text: media.error }],
            structuredContent: { ok: false, error: media.error, status: media.status },
          };
        }
        if (media.buffer.byteLength > 25 * 1024 * 1024) {
          return {
            content: [{ type: 'text', text: 'Image too large for RPC fallback (>25MB)' }],
            structuredContent: { ok: false, error: 'Image too large for RPC fallback', status: 413 },
          };
        }
        cached = {
          mimeType: media.mimeType,
          buffer: media.buffer,
          expiresAt: now + MEDIA_RPC_CACHE_TTL_MS,
        };
        if (media.buffer.byteLength > MEDIA_RPC_CHUNK_BYTES) {
          if (mediaRpcChunkCache.size >= 4) {
            const oldest = mediaRpcChunkCache.keys().next().value;
            if (oldest) mediaRpcChunkCache.delete(oldest);
          }
          mediaRpcChunkCache.set(cacheKey, cached);
        }
      }

      const totalBytes = cached.buffer.byteLength;
      const totalChunks = Math.max(1, Math.ceil(totalBytes / MEDIA_RPC_CHUNK_BYTES));
      if (chunkIdx >= totalChunks) {
        return {
          content: [{ type: 'text', text: 'Media chunk index out of range' }],
          structuredContent: { ok: false, error: 'Media chunk index out of range', status: 416 },
        };
      }
      const start = chunkIdx * MEDIA_RPC_CHUNK_BYTES;
      const slice = cached.buffer.subarray(start, Math.min(totalBytes, start + MEDIA_RPC_CHUNK_BYTES));
      if (chunkIdx === totalChunks - 1) {
        mediaRpcChunkCache.delete(cacheKey);
      }

      return {
        content: [{ type: 'text', text: `media:${cached.mimeType}:${chunkIdx + 1}/${totalChunks}` }],
        structuredContent: {
          ok: true,
          mimeType: cached.mimeType,
          base64: slice.toString('base64'),
          chunkIndex: chunkIdx,
          totalChunks,
          totalBytes,
        },
      };
    }
  );

  server.registerTool(
    'amark_app_read_canvas',
    {
      title: 'App Read Embedded JSON Canvas Fallback',
      description:
        'Internal app-only fallback tool to load an authorized local Obsidian .canvas file for read-only whiteboard preview when loopback HTTP is unavailable.',
      inputSchema: {
        sessionId: z.string().optional(),
        docId: z.string().optional(),
        docPath: z.string().optional(),
        src: z.string().max(4096),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      const resolved = resolvePreviewCanvas(store, {
        sessionId: sid,
        docId: args.docId,
        docPath: args.docPath,
        src: args.src,
      });
      if (!resolved.ok) {
        return {
          content: [{ type: 'text', text: resolved.error }],
          structuredContent: { ok: false, error: resolved.error, status: resolved.status },
        };
      }
      return {
        content: [{ type: 'text', text: `canvas:${resolved.displayPath}` }],
        structuredContent: {
          ok: true,
          displayPath: resolved.displayPath,
          rawJson: resolved.rawJson,
          canvas: resolved.canvas,
        },
      };
    }
  );

  server.registerTool(
    'amark_app_read_vendor',
    {
      title: 'App Read Lazy Vendor Bundle Fallback',
      description:
        'Internal app-only fallback tool to stream gzipped local diagram engine chunks when loopback HTTP is unavailable.',
      inputSchema: {
        asset: z.enum(['mermaid']),
        chunkIndex: z.number().int().min(0).max(64),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const chunk = await readMermaidVendorGzipChunkAsync(args.chunkIndex, options.uiDir);
      if (!chunk.ok) {
        return {
          content: [{ type: 'text', text: chunk.error }],
          structuredContent: { ok: false, error: chunk.error },
        };
      }
      return {
        content: [{ type: 'text', text: `vendor:mermaid:${chunk.chunkIndex + 1}/${chunk.totalChunks}` }],
        structuredContent: chunk as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'amark_app_conversation',
    {
      title: 'App Reverse-Activate Conversation',
      description:
        'Internal app-only tool to preview target workspace/project mapping or create a new Antigravity conversation anchored to a Markdown document.',
      inputSchema: {
        sessionId: z.string().optional(),
        idempotencyKey: z.string().max(128).optional(),
        action: z.enum([
          'preview',
          'create',
          'prepare_native_new',
          'commit_native_new',
          'abort_native_new',
        ]),
        handoffId: z.string().max(128).optional(),
        conversationId: z.string().max(128).optional(),
        filePath: z.string().max(4096).optional(),
        prompt: z.string().max(32000).optional(),
        title: z.string().max(200).optional(),
        model: z.string().max(128).optional(),
        selection: SELECTION_SCHEMA,
        pendingDirective: PENDING_DIRECTIVE_SCHEMA,
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const sid = store.markSessionActive(extractSessionId(extra, args.sessionId));
      if (args.action === 'preview') {
        if (!args.filePath) {
          throw new Error('filePath is required for action=preview');
        }
        const preview = await store.previewConversationWorkspace(args.filePath, sid);
        return {
          content: [{ type: 'text', text: `preview:${preview.workspaceName}` }],
          structuredContent: { preview } as unknown as Record<string, unknown>,
        };
      }

      if (args.action === 'prepare_native_new') {
        const prepared = store.prepareNativeNewConversation({
          sessionId: sid,
          filePath: args.filePath,
          prompt: args.prompt,
          selection: args.selection as SelectionInfo | null | undefined,
          pendingDirective: args.pendingDirective as PendingHookDirective | null | undefined,
        });
        return {
          content: [{ type: 'text', text: `prepared:${prepared.handoffId}` }],
          structuredContent: { prepared } as unknown as Record<string, unknown>,
        };
      }

      if (args.action === 'commit_native_new') {
        if (!args.handoffId || !args.conversationId) {
          throw new Error('handoffId and conversationId are required for action=commit_native_new');
        }
        const { result, snapshot } = store.commitNativeNewConversation({
          sessionId: sid,
          handoffId: args.handoffId,
          conversationId: args.conversationId,
          filePath: args.filePath,
          selection: args.selection as SelectionInfo | null | undefined,
        });
        return {
          content: [{ type: 'text', text: result.message }],
          structuredContent: {
            result,
            snapshot: buildCompactStructuredSnapshot(snapshot),
          } as unknown as Record<string, unknown>,
        };
      }

      if (args.action === 'abort_native_new') {
        if (args.handoffId) {
          store.abortNativeNewConversation(args.handoffId);
        }
        return {
          content: [{ type: 'text', text: 'aborted' }],
          structuredContent: { ok: true },
        };
      }

      const { result, snapshot } = await store.startConversationForFile({
        idempotencyKey: args.idempotencyKey,
        sessionId: sid,
        filePath: args.filePath,
        prompt: args.prompt,
        title: args.title,
        model: args.model,
        selection: args.selection as SelectionInfo | null | undefined,
        pendingDirective: args.pendingDirective as PendingHookDirective | null | undefined,
      });
      return {
        content: [{ type: 'text', text: result.message }],
        structuredContent: {
          result,
          snapshot: buildCompactStructuredSnapshot(snapshot),
        } as unknown as Record<string, unknown>,
      };
    }
  );

  return server;
}
