import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DocumentStore, isInternalPluginOrHiddenDir } from '../src/server/documentStore.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('DocumentStore v0.2.0', () => {
  it('starts in workspace home state, filters internal .gemini dirs, and creates/lists files', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const wsDir = path.join(root, 'my-workspace');
    const subDir = path.join(wsDir, 'notes');
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(path.join(wsDir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'existing.md'), '# Existing\n', 'utf8');

    expect(isInternalPluginOrHiddenDir('/Users/x/.gemini/config/plugins/amark')).toBe(true);
    expect(isInternalPluginOrHiddenDir(wsDir)).toBe(false);

    const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
    const homeSnap = store.getSnapshot();
    expect(homeSnap.hasActiveDocument).toBe(false);
    expect(homeSnap.workspace.activeWorkspace).toBe(path.resolve(wsDir));
    expect(homeSnap.workspace.entries.map((e) => e.name)).toEqual(['notes', 'existing.md']);

    // Create a new file inside subDir
    store.browseDirectory(subDir, false);
    const created = store.createFileInDir({ fileName: 'hello-vmark' });
    expect(created.hasActiveDocument).toBe(true);
    expect(created.filePath).toBe(path.join(path.resolve(subDir), 'hello-vmark.md'));
    expect(fs.existsSync(created.filePath!)).toBe(true);

    // Duplicate name refuses to overwrite
    expect(() => store.createFileInDir({ fileName: 'hello-vmark.md' })).toThrow(/已存在/);
  });

  it('auto-saves edits to disk after debounce and flushes immediately on close', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'article.md');
    fs.writeFileSync(docPath, '# Title\n\nInitial line.\n', 'utf8');

    const store1 = new DocumentStore({
      dataDir,
      workspaceDir: root,
      initialFilePath: docPath,
      autoSaveDelayMs: 60,
    });
    const snap1 = store1.getSnapshot();
    expect(snap1.revision).toBe('rev-1');

    // User types in UI -> dirty initially, then auto-saved to original disk file
    const syncRes = store1.syncFromUi({
      docId: snap1.docId,
      content: '# Title\n\nAuto-saved content.\n',
      expectedRevision: 'rev-1',
    });
    expect(syncRes.accepted).toBe(true);
    expect(syncRes.snapshot.revision).toBe('rev-2');
    expect(syncRes.snapshot.dirty).toBe(true);

    // Stale Agent edit with rev-1 must be refused while user has rev-2
    const stale = store1.applyAgentEdit({
      action: 'write',
      expectedRevision: 'rev-1',
      content: 'Overwrite attempt',
      delivery: 'apply',
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.code).toBe('STALE_REVISION');
      expect(stale.current_revision).toBe('rev-2');
    }

    // Wait for auto-save debounce to write directly to disk
    await new Promise((r) => setTimeout(r, 120));
    expect(fs.readFileSync(docPath, 'utf8')).toBe('# Title\n\nAuto-saved content.\n');
    expect(store1.getSnapshot().dirty).toBe(false);

    // Edit again and immediately closeToWorkspace -> flushes synchronously without waiting
    store1.syncFromUi({
      docId: snap1.docId,
      content: '# Title\n\nFlushed on close.\n',
      expectedRevision: 'rev-2',
    });
    const backHome = store1.closeToWorkspace();
    expect(backHome.hasActiveDocument).toBe(false);
    expect(fs.readFileSync(docPath, 'utf8')).toBe('# Title\n\nFlushed on close.\n');
  });

  it('supports saveCopy and propose -> accept / reject workflows', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'draft.md');
    fs.writeFileSync(docPath, 'Hello world\n', 'utf8');

    const store = new DocumentStore({ dataDir, initialFilePath: docPath });
    const proposed = store.applyAgentEdit({
      action: 'replace_match',
      search: 'Hello world',
      replace: 'Hello VMark',
      delivery: 'propose',
      summary: 'Update greeting',
    });
    expect(proposed.ok).toBe(true);

    const afterReject = store.resolveProposal(store.getSnapshot().docId, 'reject');
    expect(afterReject.pendingProposal).toBeNull();
    expect(afterReject.content).toBe('Hello world\n');

    store.applyAgentEdit({
      action: 'replace_match',
      search: 'Hello world',
      replace: 'Hello VMark!',
      delivery: 'propose',
    });
    const afterAccept = store.resolveProposal(store.getSnapshot().docId, 'accept');
    expect(afterAccept.content).toBe('Hello VMark!\n');
    expect(fs.readFileSync(docPath, 'utf8')).toBe('Hello VMark!\n');

    // saveCopy creates a copy in the same directory and switches to it
    const copied = store.saveCopy(afterAccept.docId, 'draft-copy');
    expect(copied.filePath).toBe(path.join(path.resolve(root), 'draft-copy.md'));
    expect(fs.readFileSync(copied.filePath!, 'utf8')).toBe('Hello VMark!\n');
  });
});
