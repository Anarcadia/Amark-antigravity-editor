import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  formatCjkPunctuation,
  formatCjkSpacing,
  optimizeCjkTypography,
} from '../shared/cjkTransform.js';
import {
  DEFAULT_AMARK_SETTINGS,
  type AmarkSettings,
  type DirectoryEntry,
  type DocumentSnapshot,
  type GlobalChatHandoff,
  type PinnedQuote,
  type ReviewProposal,
  type SelectionInfo,
  type WorkspaceState,
} from '../shared/protocol.js';

export const DEFAULT_SESSION_ID = 'default';

export interface DocumentStoreOptions {
  dataDir: string;
  workspaceDir?: string;
  initialFilePath?: string;
  autoSaveDelayMs?: number;
}

interface InternalDoc {
  docId: string;
  filePath: string;
  hostResourceUri?: string | null;
  title: string;
  content: string;
  revisionNum: number;
  dirty: boolean;
  lastSavedHash: string;
  lastSavedAt: string | null;
  externalModified: boolean;
  updatedAt: string;
  selection: SelectionInfo | null;
  pendingProposal: ReviewProposal | null;
}

interface SessionView {
  sessionId: string;
  workspaceRoot: string;
  currentDir: string;
  activeDocId: string | null;
  pinnedQuotes: PinnedQuote[];
  externalGrantedFiles?: string[];
  nativeContextActive?: boolean;
}

interface PersistedState {
  lastSessionId?: string;
  recentFiles: string[];
  sessions?: Record<string, SessionView>;
  settings?: AmarkSettings;
}

interface HookSessionRecord {
  conversationId?: string;
  workspaceRoot?: string;
  workspacePaths?: string[];
  cwd?: string;
  updatedAt?: string;
}

export interface AgentEditInput {
  sessionId?: string;
  action:
    | 'write'
    | 'replace_selection'
    | 'replace_match'
    | 'cjk_format'
    | 'cjk_spacing'
    | 'cjk_punctuation';
  filePath?: string;
  expectedRevision?: string;
  content?: string;
  search?: string;
  replace?: string;
  delivery?: 'propose' | 'apply';
  summary?: string;
}

export type AgentEditResult =
  | { ok: true; snapshot: DocumentSnapshot; mode: 'proposed' | 'applied' }
  | {
      ok: false;
      code:
        | 'STALE_REVISION'
        | 'NO_ACTIVE_DOCUMENT'
        | 'EMPTY_SELECTION'
        | 'MATCH_NOT_FOUND'
        | 'OUTSIDE_WORKSPACE'
        | 'INVALID_ARGS'
        | 'FILE_ERROR';
      message: string;
      current_revision: string;
      dirty: boolean;
    };

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'release', '__pycache__', '.git', '.obsidian']);
const EDITABLE_EXT_RE = /\.(md|markdown|mdown|mkd|mdx|txt)$/i;

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function docIdForPath(filePath: string): string {
  return 'doc_' + sha256(path.resolve(filePath)).slice(0, 16);
}

function atomicWriteFileSync(target: string, data: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, target);
}

export function isInternalPluginOrHiddenDir(dirPath: string): boolean {
  const resolved = path.resolve(dirPath);
  if (resolved === '/' || resolved === path.resolve(os.tmpdir())) return true;
  const normalized = resolved.replace(/\\/g, '/');
  if (normalized.includes('/.gemini/') || normalized.endsWith('/.gemini')) return true;
  if (normalized.includes('/node_modules/') || normalized.endsWith('/node_modules')) return true;
  return false;
}

/**
 * True iff `candidate` is `rootDir` itself or a strict descendant inside `rootDir`.
 */
export function isWithinRoot(candidate: string, rootDir: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export class DocumentStore {
  private readonly dataDir: string;
  private readonly draftsDir: string;
  private readonly sessionsDir: string;
  private readonly focusDir: string;
  private readonly statePath: string;
  private readonly explicitWorkspaceDir?: string;
  private readonly autoSaveDelayMs: number;

  private readonly docs = new Map<string, InternalDoc>();
  private readonly sessions = new Map<string, SessionView>();
  private readonly autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<(sessionId: string, snapshot: DocumentSnapshot) => void>();

  private hostRoots: string[] = [];
  private lastSessionId: string = DEFAULT_SESSION_ID;
  private recentFiles: string[] = [];
  private settings: AmarkSettings = { ...DEFAULT_AMARK_SETTINGS };
  private pendingGlobalHandoff: GlobalChatHandoff | null = null;
  private sessionsWatcher?: fs.FSWatcher;

  constructor(options: DocumentStoreOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.draftsDir = path.join(this.dataDir, 'drafts');
    this.sessionsDir = path.join(this.dataDir, 'sessions');
    this.focusDir = path.join(this.dataDir, 'focus');
    this.statePath = path.join(this.dataDir, 'state.json');
    this.explicitWorkspaceDir =
      options.workspaceDir && !isInternalPluginOrHiddenDir(options.workspaceDir)
        ? path.resolve(options.workspaceDir)
        : undefined;
    this.autoSaveDelayMs = options.autoSaveDelayMs ?? 450;

    fs.mkdirSync(this.draftsDir, { recursive: true });
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    fs.mkdirSync(this.focusDir, { recursive: true });

    this.restoreFromDisk(options.initialFilePath);
    this.startWatchingHookSessions();
  }

  subscribe(fn: (sessionId: string, snapshot: DocumentSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getLastSessionId(): string {
    return this.lastSessionId;
  }

  markSessionActive(sessionId?: string): string {
    const resolvedId = sessionId?.trim() || this.lastSessionId || DEFAULT_SESSION_ID;
    this.lastSessionId = resolvedId;
    this.ensureSession(resolvedId);
    return resolvedId;
  }

  private emitSessionChange(sessionId: string): void {
    const snap = this.getSnapshot(sessionId);
    for (const fn of this.listeners) {
      try {
        fn(sessionId, snap);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  private emitDocChange(docId: string): void {
    const notified = new Set<string>();
    for (const [sid, s] of this.sessions.entries()) {
      if (s.activeDocId === docId) {
        notified.add(sid);
        this.emitSessionChange(sid);
      }
    }
    if (notified.size === 0) {
      this.emitSessionChange(this.lastSessionId);
    }
  }

  private startWatchingHookSessions(): void {
    try {
      this.sessionsWatcher = fs.watch(this.sessionsDir, (_event, filename) => {
        if (!filename || !filename.endsWith('.json') || filename.endsWith('.tmp')) return;
        if (filename === '_handoff_consumed.json') {
          if (this.pendingGlobalHandoff) {
            this.pendingGlobalHandoff = null;
            this.emitSessionChange(DEFAULT_SESSION_ID);
          }
          return;
        }
        if (filename.endsWith('.preload.json')) {
          const sid = filename.slice(0, -'.preload.json'.length);
          try {
            const preload = JSON.parse(
              fs.readFileSync(path.join(this.sessionsDir, filename), 'utf8')
            ) as { filePath?: string; workspaceRoot?: string };
            if (preload.workspaceRoot) {
              this.bindSessionWorkspace(sid, preload.workspaceRoot);
            }
            if (preload.filePath && fs.existsSync(preload.filePath)) {
              const sess = this.ensureSession(sid);
              if (!sess.activeDocId) {
                this.openFile(preload.filePath, { sessionId: sid, allowOutsideWorkspace: true });
              }
            }
          } catch {
            // ignore
          }
          return;
        }
        if (filename.endsWith('.consumed.json')) {
          const sid = filename.slice(0, -'.consumed.json'.length);
          const sess = this.sessions.get(sid);
          if (sess && sess.pinnedQuotes.length > 0) {
            sess.pinnedQuotes = [];
            const activeDoc = sess.activeDocId ? (this.docs.get(sess.activeDocId) ?? null) : null;
            this.writeSessionFocusFile(sess, activeDoc);
            this.persistMeta();
            this.emitSessionChange(sid);
          }
          return;
        }
        const sid = filename === '_latest.json' ? null : filename.replace(/\.json$/, '');
        if (sid && this.sessions.has(sid)) {
          const fromHook = this.readHookWorkspaceForSession(sid);
          if (fromHook) {
            this.bindSessionWorkspace(sid, fromHook);
          }
        } else if (!sid) {
          // If default session is still on fallback, align it with _latest.json
          const def = this.sessions.get(DEFAULT_SESSION_ID);
          const latestRoot = this.readHookWorkspaceForSession('_latest');
          if (def && latestRoot && def.workspaceRoot !== latestRoot && !def.activeDocId) {
            this.bindSessionWorkspace(DEFAULT_SESSION_ID, latestRoot);
          }
        }
      });
      this.sessionsWatcher.unref?.();
    } catch {
      // fs.watch optional
    }
  }

  closeWatchers(): void {
    try {
      this.sessionsWatcher?.close();
    } catch {
      // ignore
    }
  }

  private readHookWorkspaceForSession(sessionKey: string): string | null {
    const file = path.join(this.sessionsDir, `${sessionKey}.json`);
    if (!fs.existsSync(file)) return null;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as HookSessionRecord;
      const candidate =
        data.workspaceRoot ||
        (Array.isArray(data.workspacePaths) ? data.workspacePaths[0] : undefined) ||
        data.cwd;
      if (
        candidate &&
        !isInternalPluginOrHiddenDir(candidate) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isDirectory()
      ) {
        return path.resolve(candidate);
      }
    } catch {
      // ignore malformed hook file
    }
    return null;
  }

  recordConversationWorkspace(sessionId: string, workspaceDir: string): void {
    if (!sessionId || !workspaceDir || isInternalPluginOrHiddenDir(workspaceDir)) return;
    const resolved = path.resolve(workspaceDir);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return;

    const payload: HookSessionRecord = {
      conversationId: sessionId,
      workspaceRoot: resolved,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteFileSync(
      path.join(this.sessionsDir, `${sessionId}.json`),
      JSON.stringify(payload, null, 2)
    );
    atomicWriteFileSync(
      path.join(this.sessionsDir, '_latest.json'),
      JSON.stringify(payload, null, 2)
    );
    this.bindSessionWorkspace(sessionId, resolved);
  }

  bindSessionWorkspace(sessionId: string, workspaceRoot: string): void {
    if (isInternalPluginOrHiddenDir(workspaceRoot)) return;
    const resolvedRoot = path.resolve(workspaceRoot);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) return;

    const existing = this.sessions.get(sessionId);
    if (!existing) {
      this.sessions.set(sessionId, {
        sessionId,
        workspaceRoot: resolvedRoot,
        currentDir: resolvedRoot,
        activeDocId: null,
        pinnedQuotes: [],
      });
      this.persistMeta();
      this.emitSessionChange(sessionId);
      return;
    }

    if (existing.workspaceRoot !== resolvedRoot) {
      existing.workspaceRoot = resolvedRoot;
      if (!isWithinRoot(existing.currentDir, resolvedRoot)) {
        existing.currentDir = resolvedRoot;
      }
      if (existing.activeDocId) {
        const doc = this.docs.get(existing.activeDocId);
        if (!doc || !isWithinRoot(doc.filePath, resolvedRoot)) {
          existing.activeDocId = null;
        }
      }
      this.persistMeta();
      this.emitSessionChange(sessionId);
    }
  }

  private resolveWorkspaceForSession(sessionId: string): string {
    // 1. Exact conversation session file written by SessionStart / PreInvocation hook
    if (sessionId && sessionId !== DEFAULT_SESSION_ID) {
      const exact = this.readHookWorkspaceForSession(sessionId);
      if (exact) return exact;
    }

    // 2. Explicit CLI --workspace or MCP roots/list
    if (this.explicitWorkspaceDir && fs.existsSync(this.explicitWorkspaceDir)) {
      return this.explicitWorkspaceDir;
    }
    if (this.hostRoots.length > 0 && fs.existsSync(this.hostRoots[0])) {
      return this.hostRoots[0];
    }

    // 3. Latest active Antigravity conversation workspace recorded by hook
    const latest = this.readHookWorkspaceForSession('_latest');
    if (latest) return latest;

    // 4. Generic safe fallback
    const docsDir = path.join(os.homedir(), 'Documents');
    if (fs.existsSync(docsDir) && fs.statSync(docsDir).isDirectory()) {
      return docsDir;
    }
    return os.homedir();
  }

  private ensureSession(sessionId?: string): SessionView {
    const id = sessionId?.trim() || this.lastSessionId || DEFAULT_SESSION_ID;
    const hookRoot =
      id !== DEFAULT_SESSION_ID
        ? this.readHookWorkspaceForSession(id)
        : this.explicitWorkspaceDir || this.hostRoots[0] || this.readHookWorkspaceForSession('_latest');

    let session = this.sessions.get(id);
    if (!session) {
      const root = hookRoot || this.resolveWorkspaceForSession(id);
      session = {
        sessionId: id,
        workspaceRoot: root,
        currentDir: root,
        activeDocId: null,
        pinnedQuotes: [],
      };
      this.sessions.set(id, session);
      return session;
    }

    // Always keep workspaceRoot strictly synced with authoritative conversation root if known
    if (hookRoot && session.workspaceRoot !== hookRoot) {
      session.workspaceRoot = hookRoot;
      if (!isWithinRoot(session.currentDir, hookRoot)) {
        session.currentDir = hookRoot;
      }
      if (session.activeDocId) {
        const doc = this.docs.get(session.activeDocId);
        if (!doc || !isWithinRoot(doc.filePath, hookRoot)) {
          session.activeDocId = null;
        }
      }
    }

    if (!fs.existsSync(session.currentDir) || !isWithinRoot(session.currentDir, session.workspaceRoot)) {
      session.currentDir = session.workspaceRoot;
    }
    return session;
  }

  setHostWorkspaces(paths: string[]): void {
    const valid = paths
      .map((p) => path.resolve(p))
      .filter((p) => !isInternalPluginOrHiddenDir(p) && fs.existsSync(p));
    if (valid.length === 0) return;

    this.hostRoots = Array.from(new Set(valid));
    const def = this.sessions.get(DEFAULT_SESSION_ID);
    if (def && !this.readHookWorkspaceForSession(DEFAULT_SESSION_ID)) {
      this.bindSessionWorkspace(DEFAULT_SESSION_ID, this.hostRoots[0]);
    }
  }

  private listDirectoryEntries(dirPath: string): DirectoryEntry[] {
    if (!dirPath || !fs.existsSync(dirPath)) return [];
    try {
      const dirents = fs.readdirSync(dirPath, { withFileTypes: true });
      const dirs: DirectoryEntry[] = [];
      const files: DirectoryEntry[] = [];

      for (const ent of dirents) {
        if (ent.name.startsWith('.') || IGNORED_DIRS.has(ent.name)) continue;
        const full = path.join(dirPath, ent.name);
        if (ent.isDirectory()) {
          dirs.push({ name: ent.name, path: full, kind: 'directory' });
        } else if (ent.isFile() && EDITABLE_EXT_RE.test(ent.name)) {
          try {
            const st = fs.statSync(full);
            files.push({
              name: ent.name,
              path: full,
              kind: 'file',
              updatedAt: st.mtime.toISOString(),
              size: st.size,
            });
          } catch {
            files.push({ name: ent.name, path: full, kind: 'file' });
          }
        }
      }

      dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      files.sort((a, b) => {
        const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
        const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
        if (tb !== ta) return tb - ta;
        return a.name.localeCompare(b.name, 'zh-CN');
      });

      return [...dirs, ...files].slice(0, 200);
    } catch {
      return [];
    }
  }

  private buildWorkspaceState(session: SessionView): WorkspaceState {
    const root = session.workspaceRoot;
    const dir =
      session.currentDir && fs.existsSync(session.currentDir) && isWithinRoot(session.currentDir, root)
        ? session.currentDir
        : root;
    const rel = path.relative(root, dir);
    const relativeDir = rel === '' ? '/' : `/${rel.replace(/\\/g, '/')}`;

    // Strict root lock: parentDir is null when already at workspaceRoot (cannot navigate above root!)
    let parentDir: string | null = null;
    if (dir !== root) {
      const candidateParent = path.dirname(dir);
      if (isWithinRoot(candidateParent, root)) {
        parentDir = candidateParent;
      }
    }

    return {
      workspaceRoot: root,
      workspaceName: path.basename(root) || root,
      currentDir: dir,
      relativeDir,
      parentDir,
      entries: this.listDirectoryEntries(dir),
    };
  }

  private computeRecentFilesForRoot(workspaceRoot: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const f of this.recentFiles) {
      const resolved = path.resolve(f);
      if (!seen.has(resolved) && isWithinRoot(resolved, workspaceRoot) && fs.existsSync(resolved)) {
        seen.add(resolved);
        out.push(resolved);
      }
      if (out.length >= 10) break;
    }
    return out;
  }

  private writeSessionFocusFile(session: SessionView, doc: InternalDoc | null): void {
    try {
      const liveSel =
        doc?.selection && !doc.selection.isEmpty && doc.selection.text.trim()
          ? doc.selection
          : null;
      const payload = {
        sessionId: session.sessionId,
        hasActiveDocument: Boolean(doc),
        filePath: doc?.filePath ?? null,
        title: doc?.title ?? path.basename(session.workspaceRoot),
        revision: doc ? `rev-${doc.revisionNum}` : 'rev-0',
        liveSelection: liveSel,
        pinnedQuotes: session.pinnedQuotes ?? [],
        nativeContextActive: Boolean(session.nativeContextActive),
        updatedAt: new Date().toISOString(),
      };
      atomicWriteFileSync(
        path.join(this.focusDir, `${session.sessionId}.json`),
        JSON.stringify(payload, null, 2)
      );
      if (session.sessionId === this.lastSessionId) {
        atomicWriteFileSync(
          path.join(this.focusDir, '_latest.json'),
          JSON.stringify(payload, null, 2)
        );
      }
      if (session.sessionId === DEFAULT_SESSION_ID) {
        const globalActivePath = path.join(this.focusDir, '_global_active.json');
        if (doc && !doc.filePath.startsWith('antigravity-file://')) {
          atomicWriteFileSync(
            globalActivePath,
            JSON.stringify(
              {
                hasActiveDocument: true,
                filePath: doc.filePath,
                title: doc.title,
                workspaceRoot: session.workspaceRoot,
                revision: `rev-${doc.revisionNum}`,
                liveSelection: liveSel,
                handedOffTo: [],
                updatedAt: new Date().toISOString(),
              },
              null,
              2
            )
          );
        } else if (fs.existsSync(globalActivePath)) {
          atomicWriteFileSync(
            globalActivePath,
            JSON.stringify({ hasActiveDocument: false, updatedAt: new Date().toISOString() }, null, 2)
          );
        }
      }
    } catch {
      // Never block editing on focus snapshot I/O
    }
  }

  private toSnapshot(session: SessionView, doc: InternalDoc | null): DocumentSnapshot {
    const workspace = this.buildWorkspaceState(session);
    const recentFiles = this.computeRecentFilesForRoot(session.workspaceRoot);
    const externalRecentFiles = (session.externalGrantedFiles ?? []).filter(
      (p) => !isWithinRoot(p, session.workspaceRoot) && fs.existsSync(p)
    );

    if (!doc) {
      return {
        sessionId: session.sessionId,
        hasActiveDocument: false,
        docId: '',
        filePath: null,
        hostResourceUri: null,
        isExternalPath: false,
        title: workspace.workspaceName,
        content: '',
        revision: 'rev-0',
        dirty: false,
        saving: false,
        lastSavedAt: null,
        externalModified: false,
        updatedAt: new Date().toISOString(),
        selection: null,
        pinnedQuotes: session.pinnedQuotes ?? [],
        pendingProposal: null,
        pendingGlobalHandoff: this.pendingGlobalHandoff,
        recentFiles,
        externalRecentFiles,
        workspace,
        settings: { ...this.settings },
      };
    }

    const isOpaqueHostOnly = Boolean(doc.hostResourceUri && doc.filePath.startsWith('antigravity-file://'));
    const isExternalPath =
      isOpaqueHostOnly || !isWithinRoot(doc.filePath, session.workspaceRoot);

    return {
      sessionId: session.sessionId,
      hasActiveDocument: true,
      docId: doc.docId,
      filePath: isOpaqueHostOnly ? null : doc.filePath,
      hostResourceUri: doc.hostResourceUri ?? null,
      isExternalPath,
      title: doc.title,
      content: doc.content,
      revision: `rev-${doc.revisionNum}`,
      dirty: doc.dirty,
      saving: this.autoSaveTimers.has(doc.docId),
      lastSavedAt: doc.lastSavedAt,
      externalModified: doc.externalModified,
      updatedAt: doc.updatedAt,
      selection: doc.selection,
      pinnedQuotes: session.pinnedQuotes ?? [],
      pendingProposal: doc.pendingProposal,
      pendingGlobalHandoff: this.pendingGlobalHandoff,
      recentFiles,
      externalRecentFiles,
      workspace,
      settings: { ...this.settings },
    };
  }

  private persistMeta(): void {
    const sessionsObj: Record<string, SessionView> = {};
    for (const [k, v] of this.sessions.entries()) {
      sessionsObj[k] = v;
    }
    const state: PersistedState = {
      lastSessionId: this.lastSessionId,
      recentFiles: this.recentFiles.slice(0, 30),
      sessions: sessionsObj,
      settings: { ...this.settings },
    };
    atomicWriteFileSync(this.statePath, JSON.stringify(state, null, 2));
  }

  private persistDoc(doc: InternalDoc): void {
    const draftPath = path.join(this.draftsDir, `${doc.docId}.json`);
    atomicWriteFileSync(draftPath, JSON.stringify(doc, null, 2));
    this.persistMeta();
  }

  private restoreFromDisk(initialFilePath?: string): void {
    let savedState: PersistedState | null = null;
    if (fs.existsSync(this.statePath)) {
      try {
        savedState = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as PersistedState;
        if (Array.isArray(savedState.recentFiles)) {
          this.recentFiles = savedState.recentFiles;
        }
        if (savedState.lastSessionId) {
          this.lastSessionId = savedState.lastSessionId;
        }
        if (savedState.settings && typeof savedState.settings === 'object') {
          this.settings = {
            ...DEFAULT_AMARK_SETTINGS,
            ...savedState.settings,
          };
        }
      } catch {
        // ignore corrupted state
      }
    }

    if (fs.existsSync(this.draftsDir)) {
      for (const name of fs.readdirSync(this.draftsDir)) {
        if (!name.endsWith('.json') || name.startsWith('scratch_')) continue;
        try {
          const doc = JSON.parse(
            fs.readFileSync(path.join(this.draftsDir, name), 'utf8')
          ) as InternalDoc;
          if (doc && doc.docId && doc.filePath && fs.existsSync(doc.filePath)) {
            const diskContent = fs.readFileSync(doc.filePath, 'utf8');
            const diskHash = sha256(diskContent);
            if (!doc.dirty && diskHash !== doc.lastSavedHash) {
              doc.content = diskContent;
              doc.lastSavedHash = diskHash;
              doc.revisionNum += 1;
            } else if (doc.dirty && diskHash !== doc.lastSavedHash) {
              doc.externalModified = true;
            }
            this.docs.set(doc.docId, doc);
          }
        } catch {
          // ignore malformed draft
        }
      }
    }

    if (savedState?.sessions && typeof savedState.sessions === 'object') {
      for (const [sid, s] of Object.entries(savedState.sessions)) {
        if (
          s &&
          s.workspaceRoot &&
          !isInternalPluginOrHiddenDir(s.workspaceRoot) &&
          fs.existsSync(s.workspaceRoot)
        ) {
          const validDocId = s.activeDocId && this.docs.has(s.activeDocId) ? s.activeDocId : null;
          const validDir =
            s.currentDir && fs.existsSync(s.currentDir) && isWithinRoot(s.currentDir, s.workspaceRoot)
              ? s.currentDir
              : s.workspaceRoot;
          this.sessions.set(sid, {
            sessionId: sid,
            workspaceRoot: path.resolve(s.workspaceRoot),
            currentDir: path.resolve(validDir),
            activeDocId: validDocId,
            pinnedQuotes: Array.isArray(s.pinnedQuotes) ? s.pinnedQuotes : [],
            externalGrantedFiles: Array.isArray(s.externalGrantedFiles)
              ? s.externalGrantedFiles
              : [],
            nativeContextActive: s.nativeContextActive,
          });
        }
      }
    }

    this.ensureSession(DEFAULT_SESSION_ID);

    if (initialFilePath) {
      const resolvedFile = path.resolve(initialFilePath);
      if (!this.explicitWorkspaceDir) {
        this.bindSessionWorkspace(DEFAULT_SESSION_ID, path.dirname(resolvedFile));
      }
      this.openFile(resolvedFile, { sessionId: DEFAULT_SESSION_ID, createIfMissing: false });
    }
  }

  getSnapshot(sessionId?: string, filePath?: string): DocumentSnapshot {
    const session = this.ensureSession(sessionId);
    if (filePath) {
      const resolved = path.resolve(filePath);
      const doc = this.docs.get(docIdForPath(resolved));
      if (doc) return this.toSnapshot(session, doc);
    }
    const active = session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null;
    if (active) {
      this.refreshExternalStatus(active);
    }
    return this.toSnapshot(session, active);
  }

  private refreshExternalStatus(doc: InternalDoc): void {
    if (!fs.existsSync(doc.filePath)) return;
    try {
      const disk = fs.readFileSync(doc.filePath, 'utf8');
      const diskHash = sha256(disk);
      if (diskHash !== doc.lastSavedHash) {
        if (!doc.dirty) {
          doc.content = disk;
          doc.lastSavedHash = diskHash;
          doc.revisionNum += 1;
          doc.externalModified = false;
          doc.updatedAt = new Date().toISOString();
          this.persistDoc(doc);
        } else {
          doc.externalModified = true;
        }
      } else {
        doc.externalModified = false;
      }
    } catch {
      // ignore read error
    }
  }

  /**
   * Navigate subdirectories STRICTLY within the session's locked workspaceRoot.
   * Never alters workspaceRoot, and refuses to climb above workspaceRoot.
   */
  browseDirectory(dirPath?: string, sessionId?: string): DocumentSnapshot {
    const session = this.ensureSession(sessionId);
    const target = dirPath ? path.resolve(dirPath) : session.workspaceRoot;
    if (!isWithinRoot(target, session.workspaceRoot)) {
      throw new Error(`目录超出当前会话工作区范围（已锁定在 ${session.workspaceRoot}）`);
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      throw new Error(`目录不存在：${target}`);
    }
    session.currentDir = target;
    this.persistMeta();
    this.emitSessionChange(session.sessionId);
    return this.getSnapshot(session.sessionId);
  }

  closeToWorkspace(sessionId?: string): DocumentSnapshot {
    this.flushAllDirtyToDisk();
    const session = this.ensureSession(sessionId);
    const cur = session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null;
    if (cur && isWithinRoot(path.dirname(cur.filePath), session.workspaceRoot)) {
      session.currentDir = path.dirname(cur.filePath);
    } else {
      session.currentDir = session.workspaceRoot;
    }
    session.activeDocId = null;
    this.writeSessionFocusFile(session, null);
    this.persistMeta();
    this.emitSessionChange(session.sessionId);
    return this.getSnapshot(session.sessionId);
  }

  openFile(
    filePath: string,
    opts?: { sessionId?: string; createIfMissing?: boolean; allowOutsideWorkspace?: boolean }
  ): DocumentSnapshot {
    this.flushAllDirtyToDisk();
    const session = this.ensureSession(opts?.sessionId);
    const resolved = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(session.currentDir, filePath);

    const insideWorkspace = isWithinRoot(resolved, session.workspaceRoot);
    const alreadyGrantedExternal = Boolean(session.externalGrantedFiles?.includes(resolved));

    if (!insideWorkspace && !opts?.allowOutsideWorkspace && !alreadyGrantedExternal) {
      throw new Error(`仅允许打开当前工作区（${session.workspaceRoot}）或对话特许挂载的文档`);
    }

    if (!insideWorkspace) {
      const prevExt = session.externalGrantedFiles ?? [];
      session.externalGrantedFiles = [
        resolved,
        ...prevExt.filter((p) => p !== resolved),
      ].slice(0, 12);
    }

    const docId = docIdForPath(resolved);
    const existing = this.docs.get(docId);
    if (existing) {
      this.refreshExternalStatus(existing);
      if (session.activeDocId !== docId) {
        existing.selection = null;
      }
      session.activeDocId = docId;
      if (isWithinRoot(path.dirname(resolved), session.workspaceRoot)) {
        session.currentDir = path.dirname(resolved);
      }
      this.pushRecent(resolved);
      this.writeSessionFocusFile(session, existing);
      this.persistMeta();
      this.emitSessionChange(session.sessionId);
      return this.toSnapshot(session, existing);
    }

    let content = '';
    if (fs.existsSync(resolved)) {
      content = fs.readFileSync(resolved, 'utf8');
    } else if (opts?.createIfMissing) {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      content = `# ${path.basename(resolved, path.extname(resolved))}\n\n`;
      atomicWriteFileSync(resolved, content);
    } else {
      throw new Error(`File not found: ${resolved}`);
    }

    const doc: InternalDoc = {
      docId,
      filePath: resolved,
      title: path.basename(resolved),
      content,
      revisionNum: 1,
      dirty: false,
      lastSavedHash: sha256(content),
      lastSavedAt: new Date().toISOString(),
      externalModified: false,
      updatedAt: new Date().toISOString(),
      selection: null,
      pendingProposal: null,
    };
    this.docs.set(docId, doc);
    session.activeDocId = docId;
    if (isWithinRoot(path.dirname(resolved), session.workspaceRoot)) {
      session.currentDir = path.dirname(resolved);
    }
    this.pushRecent(resolved);
    this.writeSessionFocusFile(session, doc);
    this.persistDoc(doc);
    this.emitSessionChange(session.sessionId);
    return this.toSnapshot(session, doc);
  }

  createFileInDir(params: {
    sessionId?: string;
    dirPath?: string;
    fileName: string;
    initialContent?: string;
  }): DocumentSnapshot {
    const session = this.ensureSession(params.sessionId);
    const dir = path.resolve(params.dirPath || session.currentDir || session.workspaceRoot);
    if (!isWithinRoot(dir, session.workspaceRoot)) {
      throw new Error(`新建位置必须在当前工作区（${session.workspaceRoot}）内`);
    }

    const trimmed = params.fileName.trim();
    if (!trimmed) {
      throw new Error('文件名不能为空');
    }
    const cleanName = EDITABLE_EXT_RE.test(trimmed) ? trimmed : `${trimmed}.md`;
    const targetPath = path.resolve(dir, cleanName);
    if (!isWithinRoot(targetPath, session.workspaceRoot)) {
      throw new Error(`文件名不能跳出当前工作区根目录（${session.workspaceRoot}）`);
    }
    if (fs.existsSync(targetPath)) {
      throw new Error(`文件已存在：${cleanName}（为避免误覆盖，请直接点击打开或换一个文件名）`);
    }

    const baseTitle = path.basename(cleanName, path.extname(cleanName));
    const content = params.initialContent ?? `# ${baseTitle}\n\n`;
    atomicWriteFileSync(targetPath, content);
    return this.openFile(targetPath, { sessionId: session.sessionId, createIfMissing: false });
  }

  private findMatchingWorkspaceFile(
    workspaceRoot: string,
    fileName: string,
    contentHash: string
  ): string | null {
    // 1. Check recentFiles first (O(1))
    for (const r of this.recentFiles) {
      if (path.basename(r) === fileName && isWithinRoot(r, workspaceRoot) && fs.existsSync(r)) {
        try {
          if (sha256(fs.readFileSync(r, 'utf8')) === contentHash) {
            return path.resolve(r);
          }
        } catch {
          // ignore
        }
      }
    }

    // 2. Bounded shallow search (depth <= 2, max 250 dirs) inside workspaceRoot
    let visitedDirs = 0;
    const queue: Array<{ dir: string; depth: number }> = [{ dir: workspaceRoot, depth: 0 }];
    while (queue.length > 0 && visitedDirs < 250) {
      const item = queue.shift()!;
      visitedDirs += 1;
      const candidate = path.join(item.dir, fileName);
      if (fs.existsSync(candidate)) {
        try {
          const st = fs.statSync(candidate);
          if (st.isFile() && st.size < 5 * 1024 * 1024) {
            if (sha256(fs.readFileSync(candidate, 'utf8')) === contentHash) {
              return path.resolve(candidate);
            }
          }
        } catch {
          // ignore
        }
      }
      if (item.depth >= 2) continue;
      try {
        for (const d of fs.readdirSync(item.dir, { withFileTypes: true })) {
          if (d.isDirectory() && !d.name.startsWith('.') && !IGNORED_DIRS.has(d.name)) {
            queue.push({ dir: path.join(item.dir, d.name), depth: item.depth + 1 });
          }
        }
      } catch {
        // ignore
      }
    }
    return null;
  }

  mountVirtualHostFile(params: {
    sessionId?: string;
    resourceUri: string;
    name: string;
    content: string;
  }): DocumentSnapshot {
    this.flushAllDirtyToDisk();
    const session = this.ensureSession(params.sessionId);
    const contentHash = sha256(params.content);
    const matchedLocal = this.findMatchingWorkspaceFile(
      session.workspaceRoot,
      params.name,
      contentHash
    );

    if (matchedLocal) {
      const snap = this.openFile(matchedLocal, { sessionId: session.sessionId });
      const localDoc = this.docs.get(snap.docId);
      if (localDoc) {
        localDoc.hostResourceUri = params.resourceUri;
        return this.toSnapshot(session, localDoc);
      }
      return snap;
    }

    const docId = 'host_' + sha256(params.resourceUri).slice(0, 16);
    const now = new Date().toISOString();
    const doc: InternalDoc = {
      docId,
      filePath: params.resourceUri,
      hostResourceUri: params.resourceUri,
      title: params.name || '未命名.md',
      content: params.content,
      revisionNum: 1,
      dirty: false,
      lastSavedHash: contentHash,
      lastSavedAt: now,
      externalModified: false,
      updatedAt: now,
      selection: null,
      pendingProposal: null,
    };
    this.docs.set(docId, doc);
    session.activeDocId = docId;
    this.writeSessionFocusFile(session, doc);
    this.persistMeta();
    this.emitSessionChange(session.sessionId);
    return this.toSnapshot(session, doc);
  }

  saveCopy(docId: string | undefined, targetPathInput: string, sessionId?: string): DocumentSnapshot {
    this.flushAllDirtyToDisk();
    const session = this.ensureSession(sessionId);
    const doc =
      (docId ? this.docs.get(docId) : undefined) ??
      (session.activeDocId ? this.docs.get(session.activeDocId) : undefined);
    if (!doc) {
      throw new Error('No active document to copy');
    }
    const trimmed = targetPathInput.trim();
    if (!trimmed) {
      throw new Error('Target path cannot be empty');
    }
    const isOpaqueHostOnly = doc.filePath.startsWith('antigravity-file://');
    const baseDir = isOpaqueHostOnly ? session.currentDir : path.dirname(doc.filePath);
    const resolvedRaw = path.isAbsolute(trimmed) ? trimmed : path.resolve(baseDir, trimmed);
    const resolved = EDITABLE_EXT_RE.test(resolvedRaw) ? resolvedRaw : `${resolvedRaw}.md`;

    const insideWorkspace = isWithinRoot(resolved, session.workspaceRoot);
    const sameDirAsGrantedExternal =
      !isOpaqueHostOnly &&
      Boolean(session.externalGrantedFiles?.includes(doc.filePath)) &&
      path.dirname(resolved) === path.dirname(doc.filePath);

    if (!insideWorkspace && !sameDirAsGrantedExternal) {
      throw new Error(`副本路径必须位于当前工作区（${session.workspaceRoot}）或当前外部文档同级目录内`);
    }

    atomicWriteFileSync(resolved, doc.content);
    return this.openFile(resolved, {
      sessionId: session.sessionId,
      createIfMissing: false,
      allowOutsideWorkspace: sameDirAsGrantedExternal,
    });
  }

  private pushRecent(resolved: string): void {
    this.recentFiles = [resolved, ...this.recentFiles.filter((p) => p !== resolved)].slice(0, 30);
  }

  private scheduleAutoSave(doc: InternalDoc): void {
    const existingTimer = this.autoSaveTimers.get(doc.docId);
    if (existingTimer) clearTimeout(existingTimer);

    const timer = setTimeout(() => {
      this.autoSaveTimers.delete(doc.docId);
      this.flushDocToDisk(doc.docId);
    }, this.autoSaveDelayMs);
    this.autoSaveTimers.set(doc.docId, timer);
  }

  private flushDocToDisk(docId: string): boolean {
    const timer = this.autoSaveTimers.get(docId);
    if (timer) {
      clearTimeout(timer);
      this.autoSaveTimers.delete(docId);
    }
    const doc = this.docs.get(docId);
    if (!doc) return false;
    if (!doc.dirty && sha256(doc.content) === doc.lastSavedHash) {
      return false;
    }

    if (!doc.filePath.startsWith('antigravity-file://')) {
      atomicWriteFileSync(doc.filePath, doc.content);
    }
    doc.lastSavedHash = sha256(doc.content);
    doc.dirty = false;
    doc.externalModified = false;
    doc.lastSavedAt = new Date().toISOString();
    doc.updatedAt = doc.lastSavedAt;
    if (!doc.filePath.startsWith('antigravity-file://')) {
      this.persistDoc(doc);
    }
    this.emitDocChange(docId);
    return true;
  }

  flushAllDirtyToDisk(): void {
    for (const [docId, timer] of this.autoSaveTimers.entries()) {
      clearTimeout(timer);
      this.autoSaveTimers.delete(docId);
      this.flushDocToDisk(docId);
    }
    for (const doc of this.docs.values()) {
      if (doc.dirty) {
        this.flushDocToDisk(doc.docId);
      }
    }
  }

  syncFromUi(params: {
    sessionId?: string;
    docId: string;
    content: string;
    expectedRevision?: string;
    selection?: SelectionInfo | null;
    nativeContextActive?: boolean;
  }): {
    accepted: boolean;
    conflict: boolean;
    snapshot: DocumentSnapshot;
  } {
    const session = this.ensureSession(params.sessionId);
    if (params.nativeContextActive !== undefined) {
      session.nativeContextActive = params.nativeContextActive;
    }
    const doc =
      this.docs.get(params.docId) ??
      (session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null);
    if (!doc) {
      this.writeSessionFocusFile(session, null);
      return {
        accepted: false,
        conflict: false,
        snapshot: this.getSnapshot(session.sessionId),
      };
    }

    const currentRev = `rev-${doc.revisionNum}`;
    if (params.expectedRevision && params.expectedRevision !== currentRev) {
      if (params.content !== doc.content) {
        return {
          accepted: false,
          conflict: true,
          snapshot: this.toSnapshot(session, doc),
        };
      }
    }

    let changed = false;
    if (params.content !== doc.content) {
      doc.content = params.content;
      doc.revisionNum += 1;
      doc.dirty = sha256(doc.content) !== doc.lastSavedHash;
      doc.updatedAt = new Date().toISOString();
      changed = true;
    }

    if (params.selection !== undefined) {
      doc.selection = params.selection;
    }

    this.writeSessionFocusFile(session, doc);

    if (doc.dirty) {
      this.scheduleAutoSave(doc);
    }
    this.persistDoc(doc);
    if (changed) {
      this.emitDocChange(doc.docId);
    }
    return {
      accepted: true,
      conflict: false,
      snapshot: this.toSnapshot(session, doc),
    };
  }

  addPinnedQuote(params: {
    sessionId?: string;
    selection?: SelectionInfo;
    nativeContextActive?: boolean;
  }): DocumentSnapshot {
    const session = this.ensureSession(params.sessionId);
    if (params.nativeContextActive !== undefined) {
      session.nativeContextActive = params.nativeContextActive;
    }
    const doc = session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null;
    const sel = params.selection ?? doc?.selection ?? null;
    if (!doc || !sel || sel.isEmpty || !sel.text.trim()) {
      return this.toSnapshot(session, doc);
    }

    const cleanText = sel.text.trim();
    const duplicate = session.pinnedQuotes.some(
      (q) =>
        q.filePath === doc.filePath &&
        q.fromLine === sel.fromLine &&
        q.toLine === sel.toLine &&
        q.text === cleanText
    );
    if (duplicate) {
      return this.toSnapshot(session, doc);
    }

    const nextIndex = session.pinnedQuotes.length + 1;
    const quote: PinnedQuote = {
      id: `pin_${Date.now().toString(36)}_${nextIndex}`,
      index: nextIndex,
      filePath: doc.filePath,
      docTitle: doc.title,
      text: cleanText,
      fromLine: sel.fromLine,
      toLine: sel.toLine,
      revision: `rev-${doc.revisionNum}`,
      createdAt: new Date().toISOString(),
    };
    session.pinnedQuotes = [...session.pinnedQuotes, quote];
    this.writeSessionFocusFile(session, doc);
    this.persistMeta();
    this.emitSessionChange(session.sessionId);
    return this.toSnapshot(session, doc);
  }

  removePinnedQuote(
    pinId: string,
    sessionId?: string,
    nativeContextActive?: boolean
  ): DocumentSnapshot {
    const session = this.ensureSession(sessionId);
    if (nativeContextActive !== undefined) {
      session.nativeContextActive = nativeContextActive;
    }
    session.pinnedQuotes = session.pinnedQuotes
      .filter((q) => q.id !== pinId)
      .map((q, idx) => ({ ...q, index: idx + 1 }));
    const doc = session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null;
    this.writeSessionFocusFile(session, doc);
    this.persistMeta();
    this.emitSessionChange(session.sessionId);
    return this.toSnapshot(session, doc);
  }

  clearPinnedQuotes(sessionId?: string, nativeContextActive?: boolean): DocumentSnapshot {
    const session = this.ensureSession(sessionId);
    if (nativeContextActive !== undefined) {
      session.nativeContextActive = nativeContextActive;
    }
    session.pinnedQuotes = [];
    const doc = session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null;
    this.writeSessionFocusFile(session, doc);
    this.persistMeta();
    this.emitSessionChange(session.sessionId);
    return this.toSnapshot(session, doc);
  }

  updateSettings(patch: Partial<AmarkSettings>, sessionId?: string): DocumentSnapshot {
    const session = this.ensureSession(sessionId);
    this.settings = {
      ...this.settings,
      ...patch,
    };
    this.persistMeta();
    for (const sid of this.sessions.keys()) {
      this.emitSessionChange(sid);
    }
    const doc = session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null;
    return this.toSnapshot(session, doc);
  }

  queueGlobalHandoff(params: {
    sessionId?: string;
    promptPrefix: string;
    selection: SelectionInfo;
  }): DocumentSnapshot {
    this.flushAllDirtyToDisk();
    const session = this.ensureSession(params.sessionId);
    const doc = session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null;
    if (!doc || !params.selection.text.trim()) {
      return this.toSnapshot(session, doc);
    }

    const handoff: GlobalChatHandoff = {
      id: `handoff_${Date.now().toString(36)}`,
      filePath: doc.filePath.startsWith('antigravity-file://') ? null : doc.filePath,
      docTitle: doc.title,
      workspaceRoot: session.workspaceRoot,
      revision: `rev-${doc.revisionNum}`,
      selectedText: params.selection.text.trim(),
      fromLine: params.selection.fromLine,
      toLine: params.selection.toLine,
      promptPrefix: params.promptPrefix.trim(),
      createdAt: new Date().toISOString(),
    };
    this.pendingGlobalHandoff = handoff;
    atomicWriteFileSync(
      path.join(this.focusDir, '_global_handoff.json'),
      JSON.stringify(handoff, null, 2)
    );
    this.emitSessionChange(session.sessionId);
    return this.toSnapshot(session, doc);
  }

  clearGlobalHandoff(sessionId?: string): DocumentSnapshot {
    const session = this.ensureSession(sessionId);
    this.pendingGlobalHandoff = null;
    const handoffPath = path.join(this.focusDir, '_global_handoff.json');
    if (fs.existsSync(handoffPath)) {
      try {
        fs.unlinkSync(handoffPath);
      } catch {
        // ignore
      }
    }
    this.emitSessionChange(session.sessionId);
    const doc = session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null;
    return this.toSnapshot(session, doc);
  }

  saveDocument(docId?: string, saveAsPath?: string, sessionId?: string): DocumentSnapshot {
    const session = this.ensureSession(sessionId);
    if (saveAsPath) {
      return this.saveCopy(docId, saveAsPath, session.sessionId);
    }
    const doc =
      (docId ? this.docs.get(docId) : undefined) ??
      (session.activeDocId ? this.docs.get(session.activeDocId) : undefined);
    if (!doc) {
      throw new Error('No active document to save');
    }
    this.flushDocToDisk(doc.docId);
    return this.toSnapshot(session, doc);
  }

  applyAgentEdit(input: AgentEditInput): AgentEditResult {
    const session = this.ensureSession(input.sessionId);
    if (input.filePath) {
      try {
        this.openFile(input.filePath, {
          sessionId: session.sessionId,
          createIfMissing: false,
          allowOutsideWorkspace: true,
        });
      } catch (err) {
        const active = session.activeDocId ? this.docs.get(session.activeDocId) : undefined;
        return {
          ok: false,
          code: 'FILE_ERROR',
          message: err instanceof Error ? err.message : String(err),
          current_revision: active ? `rev-${active.revisionNum}` : 'rev-0',
          dirty: active?.dirty ?? false,
        };
      }
    }

    const doc = session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null;
    if (!doc) {
      return {
        ok: false,
        code: 'NO_ACTIVE_DOCUMENT',
        message: 'No document is currently open in Amark. Pass `filePath` to amark_open or amark_edit.',
        current_revision: 'rev-0',
        dirty: false,
      };
    }

    const currentRev = `rev-${doc.revisionNum}`;
    if (input.expectedRevision && input.expectedRevision !== currentRev) {
      return {
        ok: false,
        code: 'STALE_REVISION',
        message: `Revision mismatch: expected ${input.expectedRevision}, current is ${currentRev}. Re-read before editing.`,
        current_revision: currentRev,
        dirty: doc.dirty,
      };
    }

    let nextContent = doc.content;
    switch (input.action) {
      case 'write': {
        if (typeof input.content !== 'string') {
          return {
            ok: false,
            code: 'INVALID_ARGS',
            message: '`content` is required for action "write".',
            current_revision: currentRev,
            dirty: doc.dirty,
          };
        }
        nextContent = input.content;
        break;
      }
      case 'replace_selection': {
        if (!doc.selection || doc.selection.isEmpty || !doc.selection.text) {
          return {
            ok: false,
            code: 'EMPTY_SELECTION',
            message: 'No active non-empty editor selection to replace.',
            current_revision: currentRev,
            dirty: doc.dirty,
          };
        }
        if (typeof input.content !== 'string') {
          return {
            ok: false,
            code: 'INVALID_ARGS',
            message: '`content` is required for action "replace_selection".',
            current_revision: currentRev,
            dirty: doc.dirty,
          };
        }
        if (!doc.content.includes(doc.selection.text)) {
          return {
            ok: false,
            code: 'MATCH_NOT_FOUND',
            message: 'Current selection text could not be uniquely located in markdown buffer.',
            current_revision: currentRev,
            dirty: doc.dirty,
          };
        }
        nextContent = doc.content.replace(doc.selection.text, input.content);
        break;
      }
      case 'replace_match': {
        if (!input.search || typeof input.replace !== 'string') {
          return {
            ok: false,
            code: 'INVALID_ARGS',
            message: '`search` and `replace` are required for action "replace_match".',
            current_revision: currentRev,
            dirty: doc.dirty,
          };
        }
        if (!doc.content.includes(input.search)) {
          return {
            ok: false,
            code: 'MATCH_NOT_FOUND',
            message: `Search text not found in document: ${input.search.slice(0, 60)}`,
            current_revision: currentRev,
            dirty: doc.dirty,
          };
        }
        nextContent = doc.content.replace(input.search, input.replace);
        break;
      }
      case 'cjk_format':
        nextContent = optimizeCjkTypography(
          doc.content,
          this.settings.cjkTemplateId ?? 'vmark-default'
        );
        break;
      case 'cjk_spacing':
        nextContent = formatCjkSpacing(doc.content);
        break;
      case 'cjk_punctuation':
        nextContent = formatCjkPunctuation(doc.content);
        break;
    }

    const delivery = input.delivery ?? 'propose';
    if (delivery === 'propose') {
      doc.pendingProposal = {
        id: `prop_${Date.now()}`,
        baseRevision: currentRev,
        proposedContent: nextContent,
        summary: input.summary?.trim() || `Agent ${input.action}`,
        createdAt: new Date().toISOString(),
      };
      this.persistDoc(doc);
      this.emitDocChange(doc.docId);
      return { ok: true, snapshot: this.toSnapshot(session, doc), mode: 'proposed' };
    }

    doc.content = nextContent;
    doc.revisionNum += 1;
    doc.pendingProposal = null;
    doc.dirty = true;
    this.flushDocToDisk(doc.docId);
    return { ok: true, snapshot: this.toSnapshot(session, doc), mode: 'applied' };
  }

  resolveProposal(docId: string, decision: 'accept' | 'reject', sessionId?: string): DocumentSnapshot {
    const session = this.ensureSession(sessionId);
    const doc =
      this.docs.get(docId) ??
      (session.activeDocId ? (this.docs.get(session.activeDocId) ?? null) : null);
    if (!doc) return this.getSnapshot(session.sessionId);
    if (!doc.pendingProposal) {
      return this.toSnapshot(session, doc);
    }

    if (decision === 'accept') {
      doc.content = doc.pendingProposal.proposedContent;
      doc.revisionNum += 1;
      doc.pendingProposal = null;
      doc.dirty = true;
      this.flushDocToDisk(doc.docId);
      return this.toSnapshot(session, doc);
    }

    doc.pendingProposal = null;
    this.persistDoc(doc);
    this.emitDocChange(doc.docId);
    return this.toSnapshot(session, doc);
  }
}
