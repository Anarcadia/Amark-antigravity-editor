import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  formatCjkFull,
  formatCjkPunctuation,
  formatCjkSpacing,
} from '../shared/cjkTransform.js';
import type {
  DirectoryEntry,
  DocumentSnapshot,
  ReviewProposal,
  SelectionInfo,
  WorkspaceState,
} from '../shared/protocol.js';

export interface DocumentStoreOptions {
  dataDir: string;
  workspaceDir?: string;
  initialFilePath?: string;
  autoSaveDelayMs?: number;
}

interface InternalDoc {
  docId: string;
  filePath: string;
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

interface PersistedState {
  activeDocId: string | null;
  activeWorkspace?: string;
  currentDir?: string;
  userLockedWorkspace?: boolean;
  recentFiles: string[];
}

export interface AgentEditInput {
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
        | 'INVALID_ARGS'
        | 'FILE_ERROR';
      message: string;
      current_revision: string;
      dirty: boolean;
    };

const IGNORED_DIRS = new Set(['node_modules', 'dist', '__pycache__', '.git', '.obsidian']);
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

export class DocumentStore {
  private readonly dataDir: string;
  private readonly draftsDir: string;
  private readonly statePath: string;
  private readonly autoSaveDelayMs: number;
  private readonly docs = new Map<string, InternalDoc>();
  private readonly autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<(snapshot: DocumentSnapshot) => void>();

  private activeDocId: string | null = null;
  private activeWorkspace = '';
  private currentDir = '';
  private userLockedWorkspace = false;
  private hostWorkspaces: string[] = [];
  private recentFiles: string[] = [];

  constructor(options: DocumentStoreOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.draftsDir = path.join(this.dataDir, 'drafts');
    this.statePath = path.join(this.dataDir, 'state.json');
    this.autoSaveDelayMs = options.autoSaveDelayMs ?? 450;

    fs.mkdirSync(this.draftsDir, { recursive: true });
    this.restoreFromDisk(options.workspaceDir, options.initialFilePath);
  }

  subscribe(fn: (snapshot: DocumentSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emitChange(): void {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private resolveDefaultWorkspace(explicitWorkspace?: string): string {
    if (
      explicitWorkspace &&
      fs.existsSync(explicitWorkspace) &&
      fs.statSync(explicitWorkspace).isDirectory() &&
      !isInternalPluginOrHiddenDir(explicitWorkspace)
    ) {
      return path.resolve(explicitWorkspace);
    }

    const docsDir = path.join(os.homedir(), 'Documents');
    if (fs.existsSync(docsDir) && fs.statSync(docsDir).isDirectory()) {
      return docsDir;
    }

    return os.homedir();
  }

  private computeSuggestedWorkspaces(): string[] {
    const candidates: string[] = [];
    const seen = new Set<string>();
    const add = (p: string) => {
      if (!p) return;
      const resolved = path.resolve(p);
      if (seen.has(resolved) || isInternalPluginOrHiddenDir(resolved)) return;
      try {
        if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
          seen.add(resolved);
          candidates.push(resolved);
        }
      } catch {
        // ignore
      }
    };

    for (const hw of this.hostWorkspaces) add(hw);
    add(this.activeWorkspace);

    const docsDir = path.join(os.homedir(), 'Documents');
    if (fs.existsSync(docsDir)) {
      try {
        const entries = fs.readdirSync(docsDir, { withFileTypes: true });
        for (const ent of entries) {
          if (ent.isDirectory() && !ent.name.startsWith('.') && !IGNORED_DIRS.has(ent.name)) {
            add(path.join(docsDir, ent.name));
          }
          if (candidates.length >= 12) break;
        }
      } catch {
        // ignore
      }
    }
    return candidates.slice(0, 12);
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

  private buildWorkspaceState(): WorkspaceState {
    const dir =
      this.currentDir && fs.existsSync(this.currentDir)
        ? this.currentDir
        : this.activeWorkspace;
    const parsedParent = path.dirname(dir);
    const parentDir = parsedParent && parsedParent !== dir ? parsedParent : null;

    return {
      activeWorkspace: this.activeWorkspace,
      currentDir: dir,
      parentDir,
      hostWorkspaces: [...this.hostWorkspaces],
      suggestedWorkspaces: this.computeSuggestedWorkspaces(),
      entries: this.listDirectoryEntries(dir),
    };
  }

  private computeRecentFiles(): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const f of this.recentFiles) {
      const resolved = path.resolve(f);
      if (!seen.has(resolved) && fs.existsSync(resolved)) {
        seen.add(resolved);
        out.push(resolved);
      }
      if (out.length >= 12) break;
    }
    return out;
  }

  private toSnapshot(doc: InternalDoc | null): DocumentSnapshot {
    const workspace = this.buildWorkspaceState();
    const recentFiles = this.computeRecentFiles();

    if (!doc) {
      return {
        hasActiveDocument: false,
        docId: '',
        filePath: null,
        title: path.basename(workspace.activeWorkspace) || '选择工作区',
        content: '',
        revision: 'rev-0',
        dirty: false,
        saving: false,
        lastSavedAt: null,
        externalModified: false,
        updatedAt: new Date().toISOString(),
        selection: null,
        pendingProposal: null,
        recentFiles,
        workspace,
      };
    }

    return {
      hasActiveDocument: true,
      docId: doc.docId,
      filePath: doc.filePath,
      title: doc.title,
      content: doc.content,
      revision: `rev-${doc.revisionNum}`,
      dirty: doc.dirty,
      saving: this.autoSaveTimers.has(doc.docId),
      lastSavedAt: doc.lastSavedAt,
      externalModified: doc.externalModified,
      updatedAt: doc.updatedAt,
      selection: doc.selection,
      pendingProposal: doc.pendingProposal,
      recentFiles,
      workspace,
    };
  }

  private persistMeta(): void {
    const state: PersistedState = {
      activeDocId: this.activeDocId,
      activeWorkspace: this.activeWorkspace,
      currentDir: this.currentDir,
      userLockedWorkspace: this.userLockedWorkspace,
      recentFiles: this.recentFiles.slice(0, 15),
    };
    atomicWriteFileSync(this.statePath, JSON.stringify(state, null, 2));
  }

  private persistDoc(doc: InternalDoc): void {
    const draftPath = path.join(this.draftsDir, `${doc.docId}.json`);
    atomicWriteFileSync(draftPath, JSON.stringify(doc, null, 2));
    this.persistMeta();
  }

  private restoreFromDisk(explicitWorkspace?: string, initialFilePath?: string): void {
    let savedState: PersistedState | null = null;
    if (fs.existsSync(this.statePath)) {
      try {
        savedState = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as PersistedState;
        if (Array.isArray(savedState.recentFiles)) {
          this.recentFiles = savedState.recentFiles;
        }
        if (typeof savedState.userLockedWorkspace === 'boolean') {
          this.userLockedWorkspace = savedState.userLockedWorkspace;
        }
      } catch {
        // ignore corrupted state
      }
    }

    if (fs.existsSync(this.draftsDir)) {
      for (const name of fs.readdirSync(this.draftsDir)) {
        if (!name.endsWith('.json')) continue;
        // Skip legacy v0.1.0 untitled welcome draft
        if (name === 'scratch_welcome.json' || name.startsWith('scratch_')) continue;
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

    if (
      explicitWorkspace &&
      fs.existsSync(explicitWorkspace) &&
      fs.statSync(explicitWorkspace).isDirectory() &&
      !isInternalPluginOrHiddenDir(explicitWorkspace)
    ) {
      this.activeWorkspace = path.resolve(explicitWorkspace);
      this.hostWorkspaces = [this.activeWorkspace];
    } else if (
      savedState?.activeWorkspace &&
      fs.existsSync(savedState.activeWorkspace) &&
      fs.statSync(savedState.activeWorkspace).isDirectory() &&
      !isInternalPluginOrHiddenDir(savedState.activeWorkspace)
    ) {
      this.activeWorkspace = path.resolve(savedState.activeWorkspace);
    } else {
      this.activeWorkspace = this.resolveDefaultWorkspace(explicitWorkspace);
    }

    if (
      savedState?.currentDir &&
      fs.existsSync(savedState.currentDir) &&
      fs.statSync(savedState.currentDir).isDirectory() &&
      !isInternalPluginOrHiddenDir(savedState.currentDir)
    ) {
      this.currentDir = path.resolve(savedState.currentDir);
    } else {
      this.currentDir = this.activeWorkspace;
    }

    if (initialFilePath) {
      this.openFile(initialFilePath, { createIfMissing: false });
      return;
    }

    if (savedState?.activeDocId && this.docs.has(savedState.activeDocId)) {
      this.activeDocId = savedState.activeDocId;
    } else {
      this.activeDocId = null;
    }
    this.persistMeta();
  }

  setHostWorkspaces(paths: string[]): void {
    const valid = paths
      .map((p) => path.resolve(p))
      .filter((p) => !isInternalPluginOrHiddenDir(p) && fs.existsSync(p));
    if (valid.length === 0) return;

    this.hostWorkspaces = Array.from(new Set(valid));
    // Auto-align default workspace when user hasn't manually pinned another and has no active doc
    if (!this.userLockedWorkspace && !this.activeDocId) {
      this.activeWorkspace = this.hostWorkspaces[0];
      this.currentDir = this.hostWorkspaces[0];
    }
    this.persistMeta();
    this.emitChange();
  }

  private getActiveDoc(): InternalDoc | null {
    if (!this.activeDocId) return null;
    return this.docs.get(this.activeDocId) ?? null;
  }

  getSnapshot(filePath?: string): DocumentSnapshot {
    if (filePath) {
      const resolved = path.resolve(filePath);
      const doc = this.docs.get(docIdForPath(resolved));
      if (doc) return this.toSnapshot(doc);
    }
    const active = this.getActiveDoc();
    if (active) {
      this.refreshExternalStatus(active);
    }
    return this.toSnapshot(active);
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

  browseDirectory(dirPath?: string, setAsWorkspace = false): DocumentSnapshot {
    const target = dirPath ? path.resolve(dirPath) : this.activeWorkspace;
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      throw new Error(`Directory not found: ${target}`);
    }
    this.currentDir = target;
    if (setAsWorkspace) {
      this.activeWorkspace = target;
      this.userLockedWorkspace = true;
    }
    this.persistMeta();
    this.emitChange();
    return this.getSnapshot();
  }

  closeToWorkspace(): DocumentSnapshot {
    this.flushAllDirtyToDisk();
    const cur = this.getActiveDoc();
    if (cur) {
      this.currentDir = path.dirname(cur.filePath);
    }
    this.activeDocId = null;
    this.persistMeta();
    this.emitChange();
    return this.getSnapshot();
  }

  openFile(filePath: string, opts?: { createIfMissing?: boolean }): DocumentSnapshot {
    this.flushAllDirtyToDisk();
    const resolved = path.resolve(filePath);
    const docId = docIdForPath(resolved);

    const existing = this.docs.get(docId);
    if (existing) {
      this.refreshExternalStatus(existing);
      this.activeDocId = docId;
      this.currentDir = path.dirname(resolved);
      this.pushRecent(resolved);
      this.persistMeta();
      this.emitChange();
      return this.toSnapshot(existing);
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
    this.activeDocId = docId;
    this.currentDir = path.dirname(resolved);
    this.pushRecent(resolved);
    this.persistDoc(doc);
    this.emitChange();
    return this.toSnapshot(doc);
  }

  createFileInDir(params: {
    dirPath?: string;
    fileName: string;
    initialContent?: string;
  }): DocumentSnapshot {
    const dir = path.resolve(params.dirPath || this.currentDir || this.activeWorkspace);
    const trimmed = params.fileName.trim();
    if (!trimmed) {
      throw new Error('文件名不能为空');
    }
    const cleanName = EDITABLE_EXT_RE.test(trimmed) ? trimmed : `${trimmed}.md`;
    const targetPath = path.resolve(dir, cleanName);
    if (fs.existsSync(targetPath)) {
      throw new Error(`文件已存在：${cleanName}（为避免误覆盖，请直接点击打开或换一个文件名）`);
    }

    const baseTitle = path.basename(cleanName, path.extname(cleanName));
    const content = params.initialContent ?? `# ${baseTitle}\n\n`;
    atomicWriteFileSync(targetPath, content);
    return this.openFile(targetPath, { createIfMissing: false });
  }

  saveCopy(docId: string | undefined, targetPathInput: string): DocumentSnapshot {
    this.flushAllDirtyToDisk();
    const doc = (docId ? this.docs.get(docId) : undefined) ?? this.getActiveDoc();
    if (!doc) {
      throw new Error('No active document to copy');
    }
    const trimmed = targetPathInput.trim();
    if (!trimmed) {
      throw new Error('Target path cannot be empty');
    }
    const baseDir = path.dirname(doc.filePath);
    const resolvedRaw = path.isAbsolute(trimmed) ? trimmed : path.resolve(baseDir, trimmed);
    const resolved = EDITABLE_EXT_RE.test(resolvedRaw) ? resolvedRaw : `${resolvedRaw}.md`;

    atomicWriteFileSync(resolved, doc.content);
    return this.openFile(resolved, { createIfMissing: false });
  }

  private pushRecent(resolved: string): void {
    this.recentFiles = [resolved, ...this.recentFiles.filter((p) => p !== resolved)].slice(0, 15);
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

    atomicWriteFileSync(doc.filePath, doc.content);
    doc.lastSavedHash = sha256(doc.content);
    doc.dirty = false;
    doc.externalModified = false;
    doc.lastSavedAt = new Date().toISOString();
    doc.updatedAt = doc.lastSavedAt;
    this.persistDoc(doc);
    this.emitChange();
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
    docId: string;
    content: string;
    expectedRevision?: string;
    selection?: SelectionInfo | null;
  }): {
    accepted: boolean;
    conflict: boolean;
    snapshot: DocumentSnapshot;
  } {
    const doc = this.docs.get(params.docId) ?? this.getActiveDoc();
    if (!doc) {
      return {
        accepted: false,
        conflict: false,
        snapshot: this.getSnapshot(),
      };
    }

    const currentRev = `rev-${doc.revisionNum}`;
    if (params.expectedRevision && params.expectedRevision !== currentRev) {
      if (params.content !== doc.content) {
        return {
          accepted: false,
          conflict: true,
          snapshot: this.toSnapshot(doc),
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

    if (doc.dirty) {
      this.scheduleAutoSave(doc);
    }
    this.persistDoc(doc);
    if (changed) {
      this.emitChange();
    }
    return {
      accepted: true,
      conflict: false,
      snapshot: this.toSnapshot(doc),
    };
  }

  saveDocument(docId?: string, saveAsPath?: string): DocumentSnapshot {
    if (saveAsPath) {
      return this.saveCopy(docId, saveAsPath);
    }
    const doc = (docId ? this.docs.get(docId) : undefined) ?? this.getActiveDoc();
    if (!doc) {
      throw new Error('No active document to save');
    }
    this.flushDocToDisk(doc.docId);
    return this.toSnapshot(doc);
  }

  applyAgentEdit(input: AgentEditInput): AgentEditResult {
    if (input.filePath) {
      try {
        this.openFile(input.filePath, { createIfMissing: false });
      } catch (err) {
        const active = this.getActiveDoc();
        return {
          ok: false,
          code: 'FILE_ERROR',
          message: err instanceof Error ? err.message : String(err),
          current_revision: active ? `rev-${active.revisionNum}` : 'rev-0',
          dirty: active?.dirty ?? false,
        };
      }
    }

    const doc = this.getActiveDoc();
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
        nextContent = formatCjkFull(doc.content);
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
      this.emitChange();
      return { ok: true, snapshot: this.toSnapshot(doc), mode: 'proposed' };
    }

    doc.content = nextContent;
    doc.revisionNum += 1;
    doc.pendingProposal = null;
    doc.dirty = true;
    this.flushDocToDisk(doc.docId);
    return { ok: true, snapshot: this.toSnapshot(doc), mode: 'applied' };
  }

  resolveProposal(docId: string, decision: 'accept' | 'reject'): DocumentSnapshot {
    const doc = this.docs.get(docId) ?? this.getActiveDoc();
    if (!doc) return this.getSnapshot();
    if (!doc.pendingProposal) {
      return this.toSnapshot(doc);
    }

    if (decision === 'accept') {
      doc.content = doc.pendingProposal.proposedContent;
      doc.revisionNum += 1;
      doc.pendingProposal = null;
      doc.dirty = true;
      this.flushDocToDisk(doc.docId);
      return this.toSnapshot(doc);
    }

    doc.pendingProposal = null;
    this.persistDoc(doc);
    this.emitChange();
    return this.toSnapshot(doc);
  }
}
