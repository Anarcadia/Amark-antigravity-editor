// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentStore } from '../src/server/documentStore.js';
import type { DirectoryEntry, WorkspaceState } from '../src/shared/protocol.js';
import { I18nProvider } from '../src/ui/i18n.js';
import { WorkspaceHome } from '../src/ui/components/WorkspaceHome.js';
import {
  DirBrowseMemoryStore,
  makeDirBrowseKey,
  type DirBrowseStorageLike,
} from '../src/ui/utils/dirBrowseMemory.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeMemoryStorage(): DirBrowseStorageLike {
  const backing = new Map<string, string>();
  return {
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => {
      backing.set(k, v);
    },
    removeItem: (k) => {
      backing.delete(k);
    },
  };
}

function makeWorkspace(opts: {
  root: string;
  currentDir: string;
  parentDir?: string | null;
  relativeDir?: string;
  entries: DirectoryEntry[];
}): WorkspaceState {
  return {
    workspaceRoot: opts.root,
    workspaceName: path.basename(opts.root) || 'Root',
    currentDir: opts.currentDir,
    relativeDir: opts.relativeDir ?? '/',
    parentDir: opts.parentDir ?? null,
    entries: opts.entries,
  };
}

function makeFileEntries(dir: string, count: number): DirectoryEntry[] {
  return Array.from({ length: count }, (_, i) => {
    const name = `article-${String(i + 1).padStart(2, '0')}.md`;
    return {
      name,
      path: `${dir}/${name}`,
      kind: 'file' as const,
      size: 1024 + i * 64,
    };
  });
}

describe('DirBrowseMemoryStore', () => {
  it('normalizes macOS and Windows path variants consistently and persists to sessionStorage', () => {
    const storage = makeMemoryStorage();
    const store1 = new DirBrowseMemoryStore({ storage, storageKey: 'test-key' });

    store1.save('C:\\Users\\Bao\\Notes\\', 'C:\\Users\\Bao\\Notes\\Drafts\\', {
      entryListScrollTop: 420.6,
      homeScrollTop: 55,
      lastSelectedPath: 'C:\\Users\\Bao\\Notes\\Drafts\\chapter-12.md',
      filterText: 'chapter',
    });

    // Lookup using POSIX slashes and lowercase drive letter matches the exact same record
    const hit = store1.get('c:/Users/Bao/Notes', 'c:/Users/Bao/Notes/Drafts');
    expect(hit).not.toBeNull();
    expect(hit?.entryListScrollTop).toBe(421);
    expect(hit?.homeScrollTop).toBe(55);
    expect(hit?.lastSelectedPath).toBe('C:\\Users\\Bao\\Notes\\Drafts\\chapter-12.md');
    expect(hit?.filterText).toBe('chapter');

    // A fresh store instance hydrates from the same storage
    const store2 = new DirBrowseMemoryStore({ storage, storageKey: 'test-key' });
    expect(store2.get('C:/Users/Bao/Notes', 'C:/Users/Bao/Notes/Drafts')?.entryListScrollTop).toBe(
      421
    );
    expect(
      makeDirBrowseKey('C:\\Users\\Bao\\Notes\\', 'C:\\Users\\Bao\\Notes\\Drafts\\')
    ).toBe(makeDirBrowseKey('c:/Users/Bao/Notes', 'c:/Users/Bao/Notes/Drafts'));
  });

  it('evicts oldest directories when exceeding maxEntries and tolerates throwing storage', () => {
    const throwingStorage: DirBrowseStorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };

    const store = new DirBrowseMemoryStore({ maxEntries: 4, storage: throwingStorage });
    const nowSpy = vi.spyOn(Date, 'now');
    try {
      for (let i = 1; i <= 6; i++) {
        nowSpy.mockReturnValue(1000 * i);
        store.save('/ws', `/ws/dir-${i}`, { entryListScrollTop: i * 100 });
      }
    } finally {
      nowSpy.mockRestore();
    }

    expect(store.size()).toBe(4);
    expect(store.get('/ws', '/ws/dir-1')).toBeNull();
    expect(store.get('/ws', '/ws/dir-2')).toBeNull();
    expect(store.get('/ws', '/ws/dir-3')?.entryListScrollTop).toBe(300);
    expect(store.get('/ws', '/ws/dir-6')?.entryListScrollTop).toBe(600);
  });
});

describe('WorkspaceHome directory scroll & selection memory', () => {
  let hostEl: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    root = createRoot(hostEl);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    hostEl.remove();
  });

  function renderHome(props: {
    workspace: WorkspaceState;
    browseMemory: DirBrowseMemoryStore;
    lastClosedFilePath?: string | null;
    onOpenFile?: (fp: string) => void;
    onBrowseDir?: (dp?: string) => void;
    onRequestStartChat?: (fp: string, fn: string) => void;
  }) {
    act(() => {
      root.render(
        React.createElement(I18nProvider, {
          locale: 'zh-CN',
          children: React.createElement(WorkspaceHome, {
            workspace: props.workspace,
            recentFiles: [],
            externalRecentFiles: [],
            lastHostFile: null,
            lastClosedFilePath: props.lastClosedFilePath ?? null,
            browseMemory: props.browseMemory,
            transportKind: 'ws',
            settingsOpen: false,
            onToggleSettings: vi.fn(),
            onBrowseDir: props.onBrowseDir ?? vi.fn(),
            onOpenFile: props.onOpenFile ?? vi.fn(),
            onReopenHostFile: vi.fn(),
            onCreateFile: vi.fn(),
            onRequestStartChat: props.onRequestStartChat,
          }),
        })
      );
    });
  }

  it('restores entry list scroll, home scroll, filter text, and clicked article highlight after unmount/remount', () => {
    const memory = new DirBrowseMemoryStore({ storage: null });
    const entries = makeFileEntries('/ws/articles', 30);
    const ws = makeWorkspace({
      root: '/ws',
      currentDir: '/ws/articles',
      relativeDir: '/articles',
      parentDir: '/ws',
      entries,
    });
    const onOpenFile = vi.fn();

    renderHome({ workspace: ws, browseMemory: memory, onOpenFile });

    const homeEl = hostEl.querySelector('.vmark-home') as HTMLDivElement;
    const listEl = hostEl.querySelector('.vmark-entry-list') as HTMLDivElement;
    const searchInput = hostEl.querySelector('.vmark-search-input') as HTMLInputElement;

    // Type a filter, scroll both containers, and click an article
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(searchInput, 'article-2');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    act(() => {
      homeEl.scrollTop = 72;
      listEl.scrollTop = 340;
      listEl.dispatchEvent(new Event('scroll'));
    });

    const rows = Array.from(hostEl.querySelectorAll<HTMLDivElement>('.vmark-entry-row'));
    const targetRow = rows.find((r) => r.textContent?.includes('article-24.md'));
    expect(targetRow).toBeTruthy();

    act(() => {
      targetRow!.click();
    });
    expect(onOpenFile).toHaveBeenCalledWith('/ws/articles/article-24.md', undefined);

    // Simulate entering the article editor (WorkspaceHome unmounts completely)
    act(() => {
      root.render(React.createElement('div', null, 'Editor view'));
    });

    // Return to directory browser (WorkspaceHome remounts)
    renderHome({
      workspace: ws,
      browseMemory: memory,
      lastClosedFilePath: '/ws/articles/article-24.md',
      onOpenFile,
    });

    const restoredHomeEl = hostEl.querySelector('.vmark-home') as HTMLDivElement;
    const restoredListEl = hostEl.querySelector('.vmark-entry-list') as HTMLDivElement;
    const restoredSearch = hostEl.querySelector('.vmark-search-input') as HTMLInputElement;
    const highlightedRow = hostEl.querySelector(
      '.vmark-entry-row.is-last-selected'
    ) as HTMLDivElement | null;

    expect(restoredHomeEl.scrollTop).toBe(72);
    expect(restoredListEl.scrollTop).toBe(340);
    expect(restoredSearch.value).toBe('article-2');
    expect(highlightedRow?.textContent).toContain('article-24.md');
    expect(highlightedRow?.getAttribute('data-last-selected')).toBe('true');
  });

  it('resets scroll when entering a subdirectory and restores parent scroll & folder highlight on back-up', () => {
    const memory = new DirBrowseMemoryStore({ storage: null });
    const rootEntries: DirectoryEntry[] = [
      ...makeFileEntries('/ws', 10),
      { name: 'deep-folder', path: '/ws/deep-folder', kind: 'directory' },
      ...makeFileEntries('/ws', 5).map((e, i) => ({
        ...e,
        name: `tail-${i}.md`,
        path: `/ws/tail-${i}.md`,
      })),
    ];
    const subEntries = makeFileEntries('/ws/deep-folder', 15);

    const rootWs = makeWorkspace({
      root: '/ws',
      currentDir: '/ws',
      relativeDir: '/',
      parentDir: null,
      entries: rootEntries,
    });
    const subWs = makeWorkspace({
      root: '/ws',
      currentDir: '/ws/deep-folder',
      relativeDir: '/deep-folder',
      parentDir: '/ws',
      entries: subEntries,
    });

    const onBrowseDir = vi.fn();
    renderHome({ workspace: rootWs, browseMemory: memory, onBrowseDir });

    const listEl = hostEl.querySelector('.vmark-entry-list') as HTMLDivElement;
    act(() => {
      listEl.scrollTop = 510;
      listEl.dispatchEvent(new Event('scroll'));
    });

    const folderRow = Array.from(hostEl.querySelectorAll<HTMLDivElement>('.vmark-entry-row')).find(
      (r) => r.textContent?.includes('deep-folder')
    );
    expect(folderRow).toBeTruthy();

    act(() => {
      folderRow!.click();
    });
    expect(onBrowseDir).toHaveBeenCalledWith('/ws/deep-folder');

    // In-place re-render to subdirectory: scroll resets to 0 for the unvisited child dir
    renderHome({ workspace: subWs, browseMemory: memory, onBrowseDir });
    const subListEl = hostEl.querySelector('.vmark-entry-list') as HTMLDivElement;
    expect(subListEl.scrollTop).toBe(0);

    // Scroll inside subdirectory, then click parent-dir button (`↑`)
    act(() => {
      subListEl.scrollTop = 180;
      subListEl.dispatchEvent(new Event('scroll'));
    });

    const upBtn = hostEl.querySelector('.vmark-dir-crumb button.vmark-btn') as HTMLButtonElement;
    expect(upBtn).toBeTruthy();
    act(() => {
      upBtn.click();
    });
    expect(onBrowseDir).toHaveBeenLastCalledWith('/ws');

    // In-place re-render back to parent dir: restores exact scrollTop=510 & highlights `deep-folder`
    renderHome({ workspace: rootWs, browseMemory: memory, onBrowseDir });
    const backListEl = hostEl.querySelector('.vmark-entry-list') as HTMLDivElement;
    expect(backListEl.scrollTop).toBe(510);
    const highlighted = hostEl.querySelector('.vmark-entry-row.is-last-selected');
    expect(highlighted?.textContent).toContain('deep-folder');
  });

  it('captures selection on keyboard Enter and highlights directly returned files via lastClosedFilePath', () => {
    const memory = new DirBrowseMemoryStore({ storage: null });
    const entries = makeFileEntries('/ws/notes', 12);
    const ws = makeWorkspace({
      root: '/ws',
      currentDir: '/ws/notes',
      relativeDir: '/notes',
      parentDir: '/ws',
      entries,
    });
    const onOpenFile = vi.fn();

    renderHome({ workspace: ws, browseMemory: memory, onOpenFile });

    const listEl = hostEl.querySelector('.vmark-entry-list') as HTMLDivElement;
    act(() => {
      listEl.scrollTop = 260;
      listEl.dispatchEvent(new Event('scroll'));
    });

    const row9 = Array.from(hostEl.querySelectorAll<HTMLDivElement>('.vmark-entry-row')).find(
      (r) => r.textContent?.includes('article-09.md')
    );
    act(() => {
      row9!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onOpenFile).toHaveBeenCalledWith('/ws/notes/article-09.md', undefined);

    const saved = memory.get('/ws', '/ws/notes');
    expect(saved?.entryListScrollTop).toBe(260);
    expect(saved?.lastSelectedPath).toBe('/ws/notes/article-09.md');

    // Fresh store with no prior scroll: returning directly from an externally opened file highlights it
    const freshMemory = new DirBrowseMemoryStore({ storage: null });
    act(() => {
      root.render(React.createElement('div', null, 'Editor view'));
    });
    renderHome({
      workspace: ws,
      browseMemory: freshMemory,
      lastClosedFilePath: '/ws/notes/article-11.md',
      onOpenFile,
    });

    const highlighted = hostEl.querySelector('.vmark-entry-row.is-last-selected');
    expect(highlighted?.textContent).toContain('article-11.md');
  });

  it('guards against premature zero-clamp scroll events during initial restore and nudges out-of-view returned rows', () => {
    const memory = new DirBrowseMemoryStore({ storage: null });
    const entries = makeFileEntries('/ws/long', 25);
    const ws = makeWorkspace({
      root: '/ws',
      currentDir: '/ws/long',
      relativeDir: '/long',
      parentDir: '/ws',
      entries,
    });
    memory.save('/ws', '/ws/long', {
      entryListScrollTop: 480,
      homeScrollTop: 30,
      lastSelectedPath: '/ws/long/article-20.md',
    });

    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    try {
      renderHome({
        workspace: ws,
        browseMemory: memory,
        lastClosedFilePath: '/ws/long/article-20.md',
      });

      const listEl = hostEl.querySelector('.vmark-entry-list') as HTMLDivElement;
      expect(listEl.scrollTop).toBe(480);

      // Simulate browser layout clamp firing scrollTop=0 before rAF finishes
      act(() => {
        listEl.scrollTop = 0;
        listEl.dispatchEvent(new Event('scroll'));
      });
      // Saved scrollTop=480 must NOT be overwritten with 0!
      expect(memory.get('/ws', '/ws/long')?.entryListScrollTop).toBe(480);

      // Once rAF runs, it re-applies the saved 480 position
      act(() => {
        while (rafQueue.length > 0) {
          rafQueue.shift()!(16);
        }
      });
      expect(listEl.scrollTop).toBe(480);

      // Subsequent genuine user scroll back to 0 DOES persist
      act(() => {
        listEl.dispatchEvent(new Event('wheel', { bubbles: true }));
        listEl.scrollTop = 0;
        listEl.dispatchEvent(new Event('scroll'));
      });
      expect(memory.get('/ws', '/ws/long')?.entryListScrollTop).toBe(0);
    } finally {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    }
  });
});

describe('DocumentStore.closeToWorkspace directory preservation', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    for (const d of dirsToClean.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('keeps the previously browsed workspace subdirectory when returning from an external granted file', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-dir-mem-'));
    dirsToClean.push(tmp);
    const wsRoot = path.join(tmp, 'Workspace');
    const subDir = path.join(wsRoot, 'chapters');
    const extDir = path.join(tmp, 'External');
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, 'ch1.md'), '# Ch1\n', 'utf8');
    const extFile = path.join(extDir, 'outside.md');
    fs.writeFileSync(extFile, '# Outside\n', 'utf8');

    const store = new DocumentStore({ dataDir: path.join(tmp, 'data'), workspaceDir: wsRoot });
    store.browseDirectory(subDir);
    expect(store.getSnapshot().workspace.currentDir).toBe(path.resolve(subDir));

    // Open an external granted file while browsing `chapters/`
    store.openFile(extFile, { allowOutsideWorkspace: true });
    // Returning to workspace should stay in `chapters/` instead of resetting to `wsRoot`
    const back = store.closeToWorkspace();
    expect(back.hasActiveDocument).toBe(false);
    expect(back.workspace.currentDir).toBe(path.resolve(subDir));

    store.closeWatchers();
  });
});
