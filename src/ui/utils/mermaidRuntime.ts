import { isValidSkinPreset, type SkinPresetId } from '../../shared/protocol.js';
import { rekeySvgInternalIds } from './diagramSelectionAndSvg.js';

export interface MermaidGlobalApi {
  initialize: (config: Record<string, unknown>) => void;
  parse?: (text: string, parseOptions?: { suppressErrors?: boolean }) => Promise<unknown> | unknown;
  render: (
    id: string,
    text: string,
    svgContainingElement?: Element
  ) => Promise<{ svg: string; bindFunctions?: (element: Element) => void }>;
}

export interface MermaidVendorContext {
  wsPort?: number;
  mediaToken?: string;
  wsToken?: string;
  fetchVendorChunk?: (
    asset: 'mermaid',
    chunkIndex: number
  ) => Promise<{
    ok: boolean;
    chunkIndex?: number;
    totalChunks?: number;
    gzipBase64?: string;
    error?: string;
  }>;
}

export type MermaidRenderResult =
  | { ok: true; svg: string }
  | {
      ok: false;
      kind: 'syntax' | 'engine_unavailable' | 'stale' | 'timeout';
      error: string;
    };

declare global {
  interface Window {
    mermaid?: MermaidGlobalApi;
  }
}

const SCRIPT_LOAD_TIMEOUT_MS = 18_000;
const SINGLE_RENDER_TIMEOUT_MS = 10_000;
const SVG_CACHE_MAX = 64;

let loadPromise: Promise<MermaidGlobalApi> | null = null;
let renderQueue: Promise<void> = Promise.resolve();
let renderSeq = 0;
let lastConfiguredMode: SkinPresetId | 'user-custom' | null = null;

const renderedSvgCache = new Map<string, string>();

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, ms);
    promise.then(
      (val) => {
        globalThis.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        globalThis.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function getActiveDocumentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

export function getActiveDocumentSkin(): SkinPresetId {
  if (typeof document !== 'undefined') {
    const rawSkin = document.documentElement.getAttribute('data-skin');
    if (isValidSkinPreset(rawSkin)) {
      return rawSkin;
    }
    if (document.documentElement.getAttribute('data-theme') === 'dark') {
      return 'forest-night';
    }
  }
  return 'meadow-inkstone';
}

/**
 * Detect whether a Mermaid snippet explicitly declares its own `theme` or `themeVariables`
 * via `%%{init: ...}%%` directive or leading YAML frontmatter `---\nconfig:\n  theme: ...`.
 * When present, we respect the author's chosen Mermaid theme instead of overriding with Amark skin colors.
 */
export function hasExplicitUserMermaidTheme(code: string): boolean {
  const trimmed = code.trimStart();
  const initMatches = trimmed.match(/%%\{\s*init\s*:([\s\S]*?)\}%%/gi);
  if (initMatches && initMatches.some((m) => /\btheme(?:Variables)?\b/i.test(m))) {
    return true;
  }
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(trimmed);
  if (fmMatch && /\btheme(?:Variables)?\s*:/i.test(fmMatch[1])) {
    return true;
  }
  return false;
}

function getGlobalMermaid(): MermaidGlobalApi | null {
  const g = globalThis as unknown as { mermaid?: MermaidGlobalApi };
  if (g.mermaid && typeof g.mermaid.render === 'function') {
    return g.mermaid;
  }
  return null;
}

export function buildLoopbackMermaidScriptUrl(ctx?: MermaidVendorContext): string | null {
  if (!ctx?.wsPort) return null;
  const tok = ctx.mediaToken || ctx.wsToken;
  if (!tok) return null;
  return `http://127.0.0.1:${ctx.wsPort}/amark-vendor/mermaid.js?token=${encodeURIComponent(tok)}`;
}

function loadScriptTag(srcUrl: string): Promise<void> {
  return withTimeout(
    new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = srcUrl;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        reject(new Error('Failed to load loopback Mermaid bundle'));
      };
      document.head.appendChild(script);
    }),
    SCRIPT_LOAD_TIMEOUT_MS,
    'Timed out loading loopback Mermaid bundle'
  );
}

async function decompressGzipBytesToText(compressed: Uint8Array): Promise<string> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable in current environment');
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  await writer.write(compressed as unknown as BufferSource);
  await writer.close();
  const res = new Response(ds.readable);
  return res.text();
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function loadMermaidViaRpcFallback(ctx?: MermaidVendorContext): Promise<void> {
  if (!ctx?.fetchVendorChunk) {
    throw new Error('VENDOR_UNAVAILABLE: Mermaid vendor bundle unavailable');
  }
  const first = await withTimeout(
    ctx.fetchVendorChunk('mermaid', 0),
    SCRIPT_LOAD_TIMEOUT_MS,
    'Timed out reading Mermaid vendor chunk 0'
  );
  if (!first.ok || !first.gzipBase64 || !first.totalChunks) {
    throw new Error(`VENDOR_UNAVAILABLE: ${first.error || 'Failed to read Mermaid vendor chunk 0'}`);
  }
  const chunks: Uint8Array[] = [base64ToUint8Array(first.gzipBase64)];
  for (let i = 1; i < first.totalChunks; i += 1) {
    const next = await withTimeout(
      ctx.fetchVendorChunk('mermaid', i),
      SCRIPT_LOAD_TIMEOUT_MS,
      `Timed out reading Mermaid vendor chunk ${i}`
    );
    if (!next.ok || !next.gzipBase64) {
      throw new Error(
        `VENDOR_UNAVAILABLE: ${next.error || `Failed to read Mermaid vendor chunk ${i}`}`
      );
    }
    chunks.push(base64ToUint8Array(next.gzipBase64));
  }
  let totalLen = 0;
  for (const c of chunks) totalLen += c.byteLength;
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  const jsSource = await decompressGzipBytesToText(merged);
  const inlineScript = document.createElement('script');
  inlineScript.textContent = jsSource;
  document.head.appendChild(inlineScript);
}

export async function ensureMermaidLoaded(ctx?: MermaidVendorContext): Promise<MermaidGlobalApi> {
  const existing = getGlobalMermaid();
  if (existing) return existing;

  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const loopbackUrl = buildLoopbackMermaidScriptUrl(ctx);
    let loaded = false;
    if (loopbackUrl) {
      try {
        await loadScriptTag(loopbackUrl);
        loaded = Boolean(getGlobalMermaid());
      } catch {
        loaded = false;
      }
    }
    if (!loaded) {
      await loadMermaidViaRpcFallback(ctx);
    }
    const api = getGlobalMermaid();
    if (!api) {
      throw new Error('VENDOR_UNAVAILABLE: Mermaid global failed to initialize');
    }
    lastConfiguredMode = null;
    return api;
  })().catch((err) => {
    loadPromise = null;
    throw err;
  });

  return loadPromise;
}

const MERMAID_SKIN_THEMES: Record<SkinPresetId, Record<string, unknown>> = {
  'meadow-inkstone': {
    darkMode: false,
    background: 'transparent',
    primaryColor: '#edf5ee',
    primaryTextColor: '#18241b',
    primaryBorderColor: '#4a805c',
    lineColor: '#4c6e57',
    secondaryColor: '#f4f7f4',
    secondaryTextColor: '#223026',
    secondaryBorderColor: '#789e85',
    tertiaryColor: '#e5efe7',
    tertiaryTextColor: '#18241b',
    tertiaryBorderColor: '#6d967b',
    mainBkg: '#edf5ee',
    nodeBorder: '#4a805c',
    clusterBkg: '#f5f8f5',
    clusterBorder: '#9cb8a4',
    titleColor: '#162219',
    edgeLabelBackground: '#f7faf7',
    actorBkg: '#edf5ee',
    actorBorder: '#4a805c',
    actorTextColor: '#18241b',
    signalColor: '#3a5944',
    noteBkgColor: '#f6f9f1',
    noteTextColor: '#243328',
    noteBorderColor: '#94b39c',
  },
  'forest-night': {
    darkMode: true,
    background: 'transparent',
    primaryColor: '#233126',
    primaryTextColor: '#e7efe8',
    primaryBorderColor: '#63ad7c',
    lineColor: '#7ea88b',
    secondaryColor: '#1d261f',
    secondaryTextColor: '#d9e5da',
    secondaryBorderColor: '#4c7c5b',
    tertiaryColor: '#28362a',
    tertiaryTextColor: '#e7efe8',
    tertiaryBorderColor: '#548263',
    mainBkg: '#233126',
    nodeBorder: '#63ad7c',
    clusterBkg: '#1c241d',
    clusterBorder: '#476b52',
    titleColor: '#eaf2eb',
    edgeLabelBackground: '#1d241e',
    actorBkg: '#233126',
    actorBorder: '#63ad7c',
    actorTextColor: '#e7efe8',
    signalColor: '#9bc4a7',
    noteBkgColor: '#2a382c',
    noteTextColor: '#e2ede4',
    noteBorderColor: '#588a68',
  },
  morandi: {
    darkMode: false,
    background: 'transparent',
    primaryColor: '#efe7dc',
    primaryTextColor: '#24221f',
    primaryBorderColor: '#3f6e7a',
    lineColor: '#6e685e',
    secondaryColor: '#f6f2ea',
    secondaryTextColor: '#36322d',
    secondaryBorderColor: '#96a8ad',
    tertiaryColor: '#eae1d4',
    tertiaryTextColor: '#24221f',
    tertiaryBorderColor: '#b8765f',
    mainBkg: '#efe7dc',
    nodeBorder: '#3f6e7a',
    clusterBkg: '#f8f5ef',
    clusterBorder: '#b8b0a2',
    titleColor: '#24221f',
    edgeLabelBackground: '#faf8f3',
    actorBkg: '#efe7dc',
    actorBorder: '#3f6e7a',
    actorTextColor: '#24221f',
    signalColor: '#5c564e',
    noteBkgColor: '#f6ede4',
    noteTextColor: '#362d26',
    noteBorderColor: '#c86d51',
  },
  absolutely: {
    darkMode: false,
    background: 'transparent',
    primaryColor: '#f9f1ec',
    primaryTextColor: '#1f1e1d',
    primaryBorderColor: '#c86646',
    lineColor: '#756c63',
    secondaryColor: '#f7f5f0',
    secondaryTextColor: '#33302c',
    secondaryBorderColor: '#ccb8ac',
    tertiaryColor: '#f3ebe3',
    tertiaryTextColor: '#1f1e1d',
    tertiaryBorderColor: '#b87b64',
    mainBkg: '#f9f1ec',
    nodeBorder: '#c86646',
    clusterBkg: '#faf8f4',
    clusterBorder: '#d6cfc4',
    titleColor: '#1f1e1d',
    edgeLabelBackground: '#ffffff',
    actorBkg: '#f9f1ec',
    actorBorder: '#c86646',
    actorTextColor: '#1f1e1d',
    signalColor: '#5d5852',
    noteBkgColor: '#fcf5ee',
    noteTextColor: '#382c24',
    noteBorderColor: '#d97757',
  },
  'warm-parchment': {
    darkMode: true,
    background: 'transparent',
    primaryColor: '#312c26',
    primaryTextColor: '#f3f0e4',
    primaryBorderColor: '#d97757',
    lineColor: '#a89f8e',
    secondaryColor: '#282521',
    secondaryTextColor: '#e4dfd0',
    secondaryBorderColor: '#8c5a47',
    tertiaryColor: '#36312a',
    tertiaryTextColor: '#f3f0e4',
    tertiaryBorderColor: '#9e6852',
    mainBkg: '#312c26',
    nodeBorder: '#d97757',
    clusterBkg: '#201f1c',
    clusterBorder: '#6e5246',
    titleColor: '#f3f0e4',
    edgeLabelBackground: '#262420',
    actorBkg: '#312c26',
    actorBorder: '#d97757',
    actorTextColor: '#f3f0e4',
    signalColor: '#cbb697',
    noteBkgColor: '#383129',
    noteTextColor: '#f0ebdc',
    noteBorderColor: '#c27458',
  },
};

function configureMermaidMode(
  api: MermaidGlobalApi,
  mode: SkinPresetId | 'user-custom'
): void {
  if (lastConfiguredMode === mode) return;
  lastConfiguredMode = mode;

  const fontFamily =
    '"Google Sans Flex", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

  if (mode === 'user-custom') {
    api.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      fontFamily,
    });
    return;
  }

  api.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: 'base',
    fontFamily,
    themeVariables: MERMAID_SKIN_THEMES[mode],
  });
}

function cleanupStrayMermaidTempNodes(renderId: string): void {
  if (typeof document === 'undefined') return;
  for (const id of [renderId, `d${renderId}`]) {
    const stray = document.getElementById(id);
    if (stray && stray.parentElement === document.body) {
      stray.remove();
    }
  }
}

export function formatCleanMermaidError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Invalid Mermaid syntax');
  const firstLines = raw
    .replace(/^VENDOR_UNAVAILABLE:\s*/i, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' · ');
  return firstLines.slice(0, 180) || 'Invalid Mermaid syntax';
}

export async function renderMermaidDiagram(
  rawCode: string,
  theme: 'light' | 'dark' | SkinPresetId,
  ctx?: MermaidVendorContext,
  isStale?: () => boolean
): Promise<MermaidRenderResult> {
  const trimmed = rawCode.trim();
  if (!trimmed) {
    return { ok: false, kind: 'syntax', error: 'Empty Mermaid diagram' };
  }

  const resolvedSkin: SkinPresetId = isValidSkinPreset(theme)
    ? theme
    : theme === 'dark'
      ? 'forest-night'
      : 'meadow-inkstone';
  const effectiveMode: SkinPresetId | 'user-custom' = hasExplicitUserMermaidTheme(trimmed)
    ? 'user-custom'
    : resolvedSkin;
  const cacheKey = `${effectiveMode}|${trimmed}`;
  const cached = renderedSvgCache.get(cacheKey);
  if (cached) {
    renderSeq += 1;
    return {
      ok: true,
      svg: rekeySvgInternalIds(cached, `c${renderSeq}`),
    };
  }

  if (isStale?.()) {
    return { ok: false, kind: 'stale', error: 'Superseded before load' };
  }

  let api: MermaidGlobalApi;
  try {
    api = await ensureMermaidLoaded(ctx);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /timed out/i.test(msg);
    return {
      ok: false,
      kind: isTimeout ? 'timeout' : 'engine_unavailable',
      error: formatCleanMermaidError(err),
    };
  }

  let result: MermaidRenderResult = {
    ok: false,
    kind: 'stale',
    error: 'Superseded in queue',
  };

  const runTask = async () => {
    if (isStale?.()) {
      result = { ok: false, kind: 'stale', error: 'Superseded in queue' };
      return;
    }
    configureMermaidMode(api, effectiveMode);
    renderSeq += 1;
    const renderId = `amark_mmd_${renderSeq}_${Date.now().toString(36)}`;
    const sandboxHost = document.createElement('div');
    sandboxHost.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;width:1200px;visibility:hidden;pointer-events:none;';
    document.body.appendChild(sandboxHost);
    try {
      const rendered = await withTimeout(
        (async () => {
          if (typeof api.parse === 'function') {
            await api.parse(trimmed, { suppressErrors: false });
          }
          return api.render(renderId, trimmed, sandboxHost);
        })(),
        SINGLE_RENDER_TIMEOUT_MS,
        'Mermaid render timed out'
      );
      const svg = String(rendered?.svg || '').trim();
      if (!svg.startsWith('<svg')) {
        result = { ok: false, kind: 'syntax', error: 'Mermaid returned empty SVG' };
        return;
      }
      if (renderedSvgCache.size >= SVG_CACHE_MAX) {
        const oldest = renderedSvgCache.keys().next().value;
        if (oldest) renderedSvgCache.delete(oldest);
      }
      renderedSvgCache.set(cacheKey, svg);
      result = { ok: true, svg };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result = {
        ok: false,
        kind: /timed out/i.test(msg) ? 'timeout' : 'syntax',
        error: formatCleanMermaidError(err),
      };
    } finally {
      sandboxHost.remove();
      cleanupStrayMermaidTempNodes(renderId);
    }
  };

  const chained = renderQueue.then(runTask, runTask);
  renderQueue = chained.catch(() => undefined);
  await chained;
  return result;
}

/** Test-only helper to clear cached state between isolated specs */
export function __resetMermaidRuntimeForTests(): void {
  loadPromise = null;
  lastConfiguredMode = null;
  renderedSvgCache.clear();
}
