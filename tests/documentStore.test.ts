import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DocumentStore, isInternalPluginOrHiddenDir, isWithinRoot } from '../src/server/documentStore.js';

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

describe('DocumentStore v0.3.0-beta.2 session-locked workspace', () => {
  it('locks each conversation session to its own immutable workspace root and blocks escaping above root', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const wsA = path.join(root, 'workspace-root-a');
    const wsB = path.join(root, 'workspace-story-b');
    const subA = path.join(wsA, 'notes');
    fs.mkdirSync(subA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    fs.mkdirSync(path.join(wsA, '.git'), { recursive: true });
    fs.writeFileSync(path.join(wsA, 'existing.md'), '# Existing A\n', 'utf8');
    fs.writeFileSync(path.join(wsB, 'story.md'), '# Story B\n', 'utf8');

    expect(isInternalPluginOrHiddenDir('/Users/x/.gemini/config/plugins/amark')).toBe(true);
    expect(isWithinRoot(subA, wsA)).toBe(true);
    expect(isWithinRoot(wsB, wsA)).toBe(false);
    expect(isWithinRoot(root, wsA)).toBe(false);

    const store = new DocumentStore({ dataDir });
    store.recordConversationWorkspace('conv-a', wsA);
    store.recordConversationWorkspace('conv-b', wsB);

    const snapA = store.getSnapshot('conv-a');
    const snapB = store.getSnapshot('conv-b');
    expect(snapA.workspace.workspaceRoot).toBe(path.resolve(wsA));
    expect(snapA.workspace.parentDir).toBeNull(); // At root: cannot go up!
    expect(snapB.workspace.workspaceRoot).toBe(path.resolve(wsB));
    expect(snapA.workspace.entries.map((e) => e.name)).toEqual(['notes', 'existing.md']);

    // Climbing above locked workspace root is strictly refused
    expect(() => store.browseDirectory(root, 'conv-a')).toThrow(/超出当前会话工作区范围/);
    expect(() => store.openFile(path.join(wsB, 'story.md'), { sessionId: 'conv-a' })).toThrow(
      /仅允许打开当前工作区/
    );

    // Navigating into subdirectory inside locked workspace works and allows going back up to wsA
    const inSub = store.browseDirectory(subA, 'conv-a');
    expect(inSub.workspace.relativeDir).toBe('/notes');
    expect(inSub.workspace.parentDir).toBe(path.resolve(wsA));

    const created = store.createFileInDir({ sessionId: 'conv-a', fileName: 'hello-amark' });
    expect(created.hasActiveDocument).toBe(true);
    expect(created.filePath).toBe(path.join(path.resolve(subA), 'hello-amark.md'));

    // Session B remains completely unaffected on workspace-story-b
    expect(store.getSnapshot('conv-b').workspace.workspaceRoot).toBe(path.resolve(wsB));
    expect(store.getSnapshot('conv-b').hasActiveDocument).toBe(false);

    store.closeWatchers();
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

    const syncRes = store1.syncFromUi({
      docId: snap1.docId,
      content: '# Title\n\nAuto-saved content.\n',
      expectedRevision: 'rev-1',
    });
    expect(syncRes.accepted).toBe(true);
    expect(syncRes.snapshot.revision).toBe('rev-2');
    expect(syncRes.snapshot.dirty).toBe(true);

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

    await new Promise((r) => setTimeout(r, 120));
    expect(fs.readFileSync(docPath, 'utf8')).toBe('# Title\n\nAuto-saved content.\n');
    expect(store1.getSnapshot().dirty).toBe(false);

    store1.syncFromUi({
      docId: snap1.docId,
      content: '# Title\n\nFlushed on close.\n',
      expectedRevision: 'rev-2',
    });
    const backHome = store1.closeToWorkspace();
    expect(backHome.hasActiveDocument).toBe(false);
    expect(fs.readFileSync(docPath, 'utf8')).toBe('# Title\n\nFlushed on close.\n');
    store1.closeWatchers();
  });

  it('supports saveCopy inside workspace and propose -> accept / reject workflows', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'draft.md');
    fs.writeFileSync(docPath, 'Hello world\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: root, initialFilePath: docPath });
    const proposed = store.applyAgentEdit({
      action: 'replace_match',
      search: 'Hello world',
      replace: 'Hello Amark',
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
      replace: 'Hello Amark!',
      delivery: 'propose',
    });
    const afterAccept = store.resolveProposal(store.getSnapshot().docId, 'accept');
    expect(afterAccept.content).toBe('Hello Amark!\n');
    expect(fs.readFileSync(docPath, 'utf8')).toBe('Hello Amark!\n');

    const copied = store.saveCopy(afterAccept.docId, 'draft-copy');
    expect(copied.filePath).toBe(path.join(path.resolve(root), 'draft-copy.md'));
    expect(fs.readFileSync(copied.filePath!, 'utf8')).toBe('Hello Amark!\n');
    store.closeWatchers();
  });

  it('separates multiple fixed pinnedQuotes from single real-time liveSelection focus file', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'novel.md');
    fs.writeFileSync(docPath, '# 第一章\n\n雨夜推门。\n\n角色对白第一句。\n\n结尾实时框选句。\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: root });
    store.recordConversationWorkspace('conv-dual', root);
    const opened = store.openFile(docPath, { sessionId: 'conv-dual' });

    // Add 2 fixed quotes + verify duplicate protection
    const afterPin1 = store.addPinnedQuote({
      sessionId: 'conv-dual',
      selection: { text: '雨夜推门。', isEmpty: false, fromLine: 3, toLine: 3, mode: 'wysiwyg' },
      nativeContextActive: true,
    });
    expect(afterPin1.pinnedQuotes).toHaveLength(1);
    expect(afterPin1.pinnedQuotes[0].index).toBe(1);

    const afterDup = store.addPinnedQuote({
      sessionId: 'conv-dual',
      selection: { text: '雨夜推门。', isEmpty: false, fromLine: 3, toLine: 3, mode: 'wysiwyg' },
      nativeContextActive: true,
    });
    expect(afterDup.pinnedQuotes).toHaveLength(1);

    const afterPin2 = store.addPinnedQuote({
      sessionId: 'conv-dual',
      selection: { text: '角色对白第一句。', isEmpty: false, fromLine: 5, toLine: 5, mode: 'wysiwyg' },
      nativeContextActive: true,
    });
    expect(afterPin2.pinnedQuotes).toHaveLength(2);
    expect(afterPin2.pinnedQuotes[1].index).toBe(2);

    // Real-time liveSelection updates independently without touching pinnedQuotes
    store.syncFromUi({
      sessionId: 'conv-dual',
      docId: opened.docId,
      content: opened.content,
      expectedRevision: opened.revision,
      selection: { text: '结尾实时框选句。', isEmpty: false, fromLine: 7, toLine: 7, mode: 'wysiwyg' },
      nativeContextActive: true,
    });

    const focusFile = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'focus', 'conv-dual.json'), 'utf8')
    );
    expect(focusFile.pinnedQuotes).toHaveLength(2);
    expect(focusFile.liveSelection.text).toBe('结尾实时框选句。');

    // Deselecting clears liveSelection while keeping fixed pinnedQuotes intact
    store.syncFromUi({
      sessionId: 'conv-dual',
      docId: opened.docId,
      content: opened.content,
      expectedRevision: opened.revision,
      selection: { text: '', isEmpty: true, fromLine: 1, toLine: 1, mode: 'wysiwyg' },
      nativeContextActive: true,
    });
    const focusAfterDeselect = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'focus', 'conv-dual.json'), 'utf8')
    );
    expect(focusAfterDeselect.liveSelection).toBeNull();
    expect(focusAfterDeselect.pinnedQuotes).toHaveLength(2);

    // Removing #1 re-indexes remaining quote to #1
    const afterRemove = store.removePinnedQuote(afterPin1.pinnedQuotes[0].id, 'conv-dual', true);
    expect(afterRemove.pinnedQuotes).toHaveLength(1);
    expect(afterRemove.pinnedQuotes[0].index).toBe(1);
    expect(afterRemove.pinnedQuotes[0].text).toBe('角色对白第一句。');

    store.closeWatchers();
  });

  it('keeps workspaceRoot locked while mounting antigravity-file:// resources and cross-workspace granted .md files', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const wsMain = path.join(root, 'Root');
    const wsWiki = path.join(root, 'Wiki');
    fs.mkdirSync(path.join(wsMain, 'sub'), { recursive: true });
    fs.mkdirSync(wsWiki, { recursive: true });

    const localMd = path.join(wsMain, 'sub', 'sop.md');
    const extMd = path.join(wsWiki, 'deep-study.md');
    fs.writeFileSync(localMd, '# SOP\n\nLocal workspace body.\n', 'utf8');
    fs.writeFileSync(extMd, '# Wiki Study\n\nExternal workspace body.\n', 'utf8');

    const store = new DocumentStore({ dataDir });
    store.recordConversationWorkspace('conv-ext', wsMain);

    // 1. Clicking a .md inside workspaceRoot via antigravity-file:// auto-matches real local path
    const mountedLocal = store.mountVirtualHostFile({
      sessionId: 'conv-ext',
      resourceUri: 'antigravity-file://uuid-1/sop.md',
      name: 'sop.md',
      content: '# SOP\n\nLocal workspace body.\n',
    });
    expect(mountedLocal.filePath).toBe(path.resolve(localMd));
    expect(mountedLocal.hostResourceUri).toBe('antigravity-file://uuid-1/sop.md');
    expect(mountedLocal.isExternalPath).toBe(false);
    expect(mountedLocal.workspace.workspaceRoot).toBe(path.resolve(wsMain));

    // 2a. Clicking a cross-workspace sibling .md via antigravity-file:// resolves real local path for media while keeping workspaceRoot locked & marking external
    const mountedExtUri = store.mountVirtualHostFile({
      sessionId: 'conv-ext',
      resourceUri: 'antigravity-file://uuid-2/deep-study.md',
      name: 'deep-study.md',
      content: '# Wiki Study\n\nExternal workspace body.\n',
    });
    expect(mountedExtUri.filePath).toBe(path.resolve(extMd));
    expect(mountedExtUri.hostResourceUri).toBe('antigravity-file://uuid-2/deep-study.md');
    expect(mountedExtUri.isExternalPath).toBe(true);
    expect(mountedExtUri.workspace.workspaceRoot).toBe(path.resolve(wsMain));

    // 2b. Clicking a purely virtual/unmatched antigravity-file:// resource keeps filePath null & workspaceRoot locked
    const mountedVirtualOnly = store.mountVirtualHostFile({
      sessionId: 'conv-ext',
      resourceUri: 'antigravity-file://uuid-virtual/virtual-only.md',
      name: 'virtual-only.md',
      content: '# Virtual Only\n\nNo matching local file exists anywhere.\n',
    });
    expect(mountedVirtualOnly.filePath).toBeNull();
    expect(mountedVirtualOnly.hostResourceUri).toBe('antigravity-file://uuid-virtual/virtual-only.md');
    expect(mountedVirtualOnly.isExternalPath).toBe(true);
    expect(mountedVirtualOnly.workspace.workspaceRoot).toBe(path.resolve(wsMain));

    // 3. Explicit cross-workspace openFile grants single-file access & return link without mutating workspaceRoot
    const granted = store.openFile(extMd, { sessionId: 'conv-ext', allowOutsideWorkspace: true });
    expect(granted.isExternalPath).toBe(true);
    expect(granted.workspace.workspaceRoot).toBe(path.resolve(wsMain));
    expect(granted.externalRecentFiles).toContain(path.resolve(extMd));

    const home = store.closeToWorkspace('conv-ext');
    expect(home.workspace.workspaceRoot).toBe(path.resolve(wsMain));
    const reopened = store.openFile(extMd, { sessionId: 'conv-ext' });
    expect(reopened.filePath).toBe(path.resolve(extMd));

    store.closeWatchers();
  });

  it('syncs standalone global view with active side-pane session and supports pinning/switching default workspace', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const wsParent = path.join(root, 'Root');
    const wsNestedSub = path.join(wsParent, 'Thinktank');
    const wsWriting = path.join(root, 'Writing');
    fs.mkdirSync(wsNestedSub, { recursive: true });
    fs.mkdirSync(wsWriting, { recursive: true });
    fs.writeFileSync(path.join(wsParent, 'root-note.md'), '# Root\n', 'utf8');
    fs.writeFileSync(path.join(wsNestedSub, 'sub-note.md'), '# Sub\n', 'utf8');
    fs.writeFileSync(path.join(wsWriting, 'essay.md'), '# Essay\n', 'utf8');

    const store = new DocumentStore({ dataDir });
    store.recordConversationWorkspace('conv-root', wsParent);
    store.recordConversationWorkspace('conv-thinktank', wsNestedSub);
    const canonParent = path.resolve(wsParent);
    const canonNestedSub = path.resolve(wsNestedSub);
    const canonWriting = path.resolve(wsWriting);

    // Initially `_latest.json` points to Thinktank; global (`default`) follows Thinktank
    const global1 = store.getSnapshot('default');
    expect(global1.workspace.isGlobalSession).toBe(true);
    expect(global1.workspace.workspaceRoot).toBe(canonNestedSub);
    expect(global1.workspace.currentDir).toBe(canonNestedSub);

    // User opens Amark in `conv-root` right side pane (empty args `{}`) -> syncGlobalFromSession updates `_latest` & global!
    // Also verifies nested child -> parent switch resets `currentDir` cleanly to `wsParent`!
    store.syncGlobalFromSession('conv-root');
    store.onGlobalEntryOpened();
    const global2 = store.getSnapshot('default');
    expect(global2.workspace.workspaceRoot).toBe(canonParent);
    expect(global2.workspace.currentDir).toBe(canonParent);
    expect(global2.workspace.relativeDir).toBe('/');

    // Side-pane sessions strictly reject `setGlobalWorkspace`
    expect(() =>
      store.setGlobalWorkspace({
        sessionId: 'conv-root',
        workspacePath: wsWriting,
        pinMode: 'pin',
      })
    ).toThrow(/仅独立全屏页支持/);

    // User pins `Root` as standalone default workspace
    const pinnedSnap = store.setGlobalWorkspace({
      sessionId: 'default',
      workspacePath: wsParent,
      pinMode: 'pin',
    });
    expect(pinnedSnap.workspace.pinnedGlobalWorkspace).toBe(canonParent);
    expect(pinnedSnap.workspace.knownWorkspaces?.map((k) => k.path)).toContain(canonNestedSub);

    // Background / other conversation activity updates `_latest.json` to Thinktank,
    // but standalone `global` stays locked to pinned `Root`!
    store.syncGlobalFromSession('conv-thinktank');
    expect(store.getSnapshot('default').workspace.workspaceRoot).toBe(canonParent);

    // User temporarily switches standalone `global` to `Writing` (keep pin on `Root`),
    // then reopens `global` from sidebar -> returns to pinned default `Root`!
    const tempBrowse = store.setGlobalWorkspace({
      sessionId: 'default',
      workspacePath: wsWriting,
      pinMode: 'keep',
    });
    expect(tempBrowse.workspace.workspaceRoot).toBe(canonWriting);
    expect(tempBrowse.workspace.pinnedGlobalWorkspace).toBe(canonParent);

    store.onGlobalEntryOpened();
    expect(store.getSnapshot('default').workspace.workspaceRoot).toBe(canonParent);

    // Unpinning immediately resumes following `_latest.json` (`Thinktank`)
    const unpinned = store.setGlobalWorkspace({
      sessionId: 'default',
      pinMode: 'unpin',
    });
    expect(unpinned.workspace.pinnedGlobalWorkspace).toBeNull();
    expect(unpinned.workspace.workspaceRoot).toBe(canonNestedSub);

    store.closeWatchers();
  });
});
