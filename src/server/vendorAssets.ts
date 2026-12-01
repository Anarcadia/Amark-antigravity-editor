import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const gzipAsync = promisify(zlib.gzip);

export interface CachedVendorAsset {
  filePath: string;
  rawSize: number;
  gzipBuffer: Buffer;
  etag: string;
}

const VENDOR_CHUNK_BYTES = 512 * 1024; // 512 KB gzip chunks (< 700 KB base64, well under 1 MiB MCP tool limit)

let cachedMermaid: { filePath: string; mtimeMs: number; asset: CachedVendorAsset } | null = null;
let inflightMermaidLoad: Promise<CachedVendorAsset | null> | null = null;

/**
 * Security boundary: NEVER resolve vendor bundles relative to `process.cwd()` in production
 * (which may point to an untrusted user workspace). Only inspect explicit `--ui-html` sibling directory
 * and plugin-internal `__dirname` paths; allow dev `node_modules` strictly inside Vitest test runner.
 */
export function resolveCandidateMermaidPaths(
  explicitUiDir?: string,
  allowVitestFallback = Boolean(process.env.VITEST)
): string[] {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates: string[] = [];
  if (explicitUiDir) {
    candidates.push(path.join(explicitUiDir, 'mermaid.bundle.js'));
  }
  candidates.push(path.resolve(__dirname, '../ui/mermaid.bundle.js'));
  candidates.push(path.resolve(__dirname, '../../dist/ui/mermaid.bundle.js'));
  if (allowVitestFallback) {
    candidates.push(path.resolve(__dirname, '../../node_modules/mermaid/dist/mermaid.min.js'));
  }
  return candidates;
}

export async function loadMermaidVendorAssetAsync(
  explicitUiDir?: string
): Promise<CachedVendorAsset | null> {
  for (const cand of resolveCandidateMermaidPaths(explicitUiDir)) {
    try {
      const st = await fs.promises.stat(cand);
      if (!st.isFile() || st.size <= 0) continue;

      if (cachedMermaid && cachedMermaid.filePath === cand && cachedMermaid.mtimeMs === st.mtimeMs) {
        return cachedMermaid.asset;
      }

      if (inflightMermaidLoad) {
        return inflightMermaidLoad;
      }

      inflightMermaidLoad = (async () => {
        try {
          const rawBuffer = await fs.promises.readFile(cand);
          const gzipBuffer = await gzipAsync(rawBuffer, { level: 6 });
          const hash = crypto.createHash('sha256').update(rawBuffer).digest('hex').slice(0, 16);
          const asset: CachedVendorAsset = {
            filePath: cand,
            rawSize: rawBuffer.byteLength,
            gzipBuffer,
            etag: `"mermaid-${hash}"`,
          };
          // Only retain the compact 1.6 MB `gzipBuffer` in memory (saving 5.7 MB RSS vs holding `rawBuffer` too)
          cachedMermaid = { filePath: cand, mtimeMs: st.mtimeMs, asset };
          return asset;
        } finally {
          inflightMermaidLoad = null;
        }
      })();

      return await inflightMermaidLoad;
    } catch {
      // try next trusted plugin candidate
    }
  }
  return null;
}

export async function readMermaidVendorGzipChunkAsync(
  chunkIndex: number,
  explicitUiDir?: string
): Promise<
  | {
      ok: true;
      chunkIndex: number;
      totalChunks: number;
      gzipBase64: string;
    }
  | {
      ok: false;
      error: string;
    }
> {
  const asset = await loadMermaidVendorAssetAsync(explicitUiDir);
  if (!asset) {
    return { ok: false, error: 'Mermaid vendor bundle not found on disk' };
  }
  const totalChunks = Math.max(1, Math.ceil(asset.gzipBuffer.byteLength / VENDOR_CHUNK_BYTES));
  const idx = Math.trunc(chunkIndex);
  if (idx < 0 || idx >= totalChunks) {
    return { ok: false, error: `Invalid chunkIndex ${idx} (totalChunks=${totalChunks})` };
  }
  const start = idx * VENDOR_CHUNK_BYTES;
  const end = Math.min(asset.gzipBuffer.byteLength, start + VENDOR_CHUNK_BYTES);
  return {
    ok: true,
    chunkIndex: idx,
    totalChunks,
    gzipBase64: asset.gzipBuffer.subarray(start, end).toString('base64'),
  };
}
