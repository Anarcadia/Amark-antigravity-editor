import { normalizeDisplayPathKey } from '../../shared/displayPaths.js';

export interface DirBrowsePosition {
  entryListScrollTop: number;
  homeScrollTop: number;
  lastSelectedPath: string | null;
  filterText: string;
  updatedAt: number;
}

export interface DirBrowsePositionPatch {
  entryListScrollTop?: number;
  homeScrollTop?: number;
  lastSelectedPath?: string | null;
  filterText?: string;
}

export interface DirBrowseStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const DEFAULT_STORAGE_KEY = 'amark:dir-browse-memory:v1';
const DEFAULT_MAX_ENTRIES = 64;

export function makeDirBrowseKey(workspaceRoot: string, currentDir: string): string {
  const rootKey = normalizeDisplayPathKey(workspaceRoot);
  const dirKey = normalizeDisplayPathKey(currentDir);
  return `${rootKey}::${dirKey}`;
}

function clampScrollTop(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value);
}

function resolveDefaultSessionStorage(): DirBrowseStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Sandboxed iframes / restrictive MCP webviews may throw SecurityError on sessionStorage access.
  }
  return null;
}

/**
 * Per-directory scroll & selection memory for WorkspaceHome.
 *
 * Keeps an in-memory LRU map (surviving WorkspaceHome unmount/remount when opening and
 * returning from documents) and optionally mirrors into `sessionStorage` so soft reloads
 * within the same webview session also retain positions.
 */
export class DirBrowseMemoryStore {
  private readonly map = new Map<string, DirBrowsePosition>();
  private readonly maxEntries: number;
  private readonly storage: DirBrowseStorageLike | null;
  private readonly storageKey: string;
  private hydrated = false;

  constructor(opts?: {
    maxEntries?: number;
    storage?: DirBrowseStorageLike | null;
    storageKey?: string;
  }) {
    this.maxEntries = Math.max(4, opts?.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.storage = opts && 'storage' in opts ? (opts.storage ?? null) : resolveDefaultSessionStorage();
    this.storageKey = opts?.storageKey ?? DEFAULT_STORAGE_KEY;
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, Partial<DirBrowsePosition>>;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [key, item] of Object.entries(parsed)) {
        if (!key || !item || typeof item !== 'object') continue;
        this.map.set(key, {
          entryListScrollTop: clampScrollTop(item.entryListScrollTop),
          homeScrollTop: clampScrollTop(item.homeScrollTop),
          lastSelectedPath: typeof item.lastSelectedPath === 'string' ? item.lastSelectedPath : null,
          filterText: typeof item.filterText === 'string' ? item.filterText : '',
          updatedAt:
            typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
              ? item.updatedAt
              : 0,
        });
      }
      this.evictIfNeeded();
    } catch {
      // Ignore storage access errors or corrupt payloads.
    }
  }

  private evictIfNeeded(): void {
    if (this.map.size <= this.maxEntries) return;
    const sorted = Array.from(this.map.entries()).sort(
      (a, b) => a[1].updatedAt - b[1].updatedAt
    );
    const excess = this.map.size - this.maxEntries;
    for (let i = 0; i < excess; i++) {
      this.map.delete(sorted[i][0]);
    }
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      const obj: Record<string, DirBrowsePosition> = {};
      for (const [key, value] of this.map.entries()) {
        obj[key] = value;
      }
      this.storage.setItem(this.storageKey, JSON.stringify(obj));
    } catch {
      // Ignore quota / sandbox errors; in-memory map remains authoritative.
    }
  }

  get(workspaceRoot: string, currentDir: string): DirBrowsePosition | null {
    this.ensureHydrated();
    const key = makeDirBrowseKey(workspaceRoot, currentDir);
    const found = this.map.get(key);
    return found ? { ...found } : null;
  }

  save(
    workspaceRoot: string,
    currentDir: string,
    patch: DirBrowsePositionPatch
  ): DirBrowsePosition {
    this.ensureHydrated();
    const key = makeDirBrowseKey(workspaceRoot, currentDir);
    const prev = this.map.get(key);
    const next: DirBrowsePosition = {
      entryListScrollTop:
        patch.entryListScrollTop !== undefined
          ? clampScrollTop(patch.entryListScrollTop)
          : (prev?.entryListScrollTop ?? 0),
      homeScrollTop:
        patch.homeScrollTop !== undefined
          ? clampScrollTop(patch.homeScrollTop)
          : (prev?.homeScrollTop ?? 0),
      lastSelectedPath:
        patch.lastSelectedPath !== undefined
          ? patch.lastSelectedPath
          : (prev?.lastSelectedPath ?? null),
      filterText:
        patch.filterText !== undefined ? patch.filterText : (prev?.filterText ?? ''),
      updatedAt: Date.now(),
    };
    this.map.set(key, next);
    this.evictIfNeeded();
    this.persist();
    return { ...next };
  }

  clear(): void {
    this.hydrated = true;
    this.map.clear();
    if (this.storage) {
      try {
        this.storage.removeItem(this.storageKey);
      } catch {
        // Ignore storage errors.
      }
    }
  }

  size(): number {
    this.ensureHydrated();
    return this.map.size;
  }
}

export const dirBrowseMemory = new DirBrowseMemoryStore();
