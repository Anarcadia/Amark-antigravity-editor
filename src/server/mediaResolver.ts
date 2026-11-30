import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import type { DocumentStore } from './documentStore.js';
import { isWithinRootPlatform, normalizeCanonicalPath } from './fsPlatform.js';

const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB ceiling
const REMOTE_FETCH_TIMEOUT_MS = 12_000;

export const ALLOWED_IMAGE_EXT_MIMES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

const SIBLING_MEDIA_DIR_NAMES = new Set([
  'images',
  'assets',
  'attachments',
  'media',
  'static',
  'pic',
  'pics',
  'imgs',
  'img',
]);

export type ResolvedMediaResult =
  | {
      ok: true;
      buffer: Buffer;
      mimeType: string;
      etag?: string;
      isSvg: boolean;
      resolvedFrom: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

function stripUrlQueryAndHash(raw: string): string {
  const hashIdx = raw.indexOf('#');
  const noHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const qIdx = noHash.indexOf('?');
  return qIdx >= 0 ? noHash.slice(0, qIdx) : noHash;
}

function safeDecodeUri(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

export function isPrivateOrBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();
  // IPv4-mapped IPv6 `::ffff:127.0.0.1`
  if (clean.startsWith('::ffff:')) {
    const v4Part = clean.slice('::ffff:'.length);
    if (net.isIPv4(v4Part)) return isPrivateOrBlockedIp(v4Part);
  }
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // Carrier-grade NAT / Tailscale
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // Unique local fc00::/7
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    return false;
  }
  return true;
}

async function assertSafePublicUrl(parsed: URL): Promise<void> {
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Unsupported URL protocol');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Blocked local hostname');
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrBlockedIp(hostname)) {
      throw new Error('Blocked private or loopback IP');
    }
    return;
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('DNS resolution failed');
  }
  for (const rec of records) {
    if (isPrivateOrBlockedIp(rec.address)) {
      throw new Error('Blocked private DNS target');
    }
  }
}

async function fetchRemoteImageSafe(rawUrl: string): Promise<ResolvedMediaResult> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop < 3; hop += 1) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      return { ok: false, status: 400, error: 'Invalid image URL' };
    }

    try {
      await assertSafePublicUrl(parsed);
    } catch (err) {
      return {
        ok: false,
        status: 403,
        error: err instanceof Error ? err.message : 'Blocked image origin',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          'User-Agent': 'Amark-Markdown-Preview/0.3',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return { ok: false, status: 502, error: 'Redirect missing location' };
        currentUrl = new URL(loc, parsed).toString();
        continue;
      }

      if (!res.ok) {
        return { ok: false, status: res.status, error: `Upstream HTTP ${res.status}` };
      }

      const contentTypeHeader = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const ext = path.extname(parsed.pathname).toLowerCase();
      const inferredMime =
        contentTypeHeader.startsWith('image/')
          ? contentTypeHeader
          : ALLOWED_IMAGE_EXT_MIMES[ext] ?? '';
      if (!inferredMime) {
        return { ok: false, status: 415, error: 'Upstream resource is not an image' };
      }

      const reader = res.body?.getReader();
      if (!reader) {
        return { ok: false, status: 502, error: 'Empty upstream image body' };
      }
      const chunks: Buffer[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_MEDIA_BYTES) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, status: 413, error: 'Image exceeds 25 MB limit' };
          }
          chunks.push(Buffer.from(value));
        }
      }

      const buffer = Buffer.concat(chunks, total);
      return {
        ok: true,
        buffer,
        mimeType: inferredMime,
        isSvg: inferredMime === 'image/svg+xml',
        resolvedFrom: parsed.toString(),
      };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to fetch remote image',
      };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: 508, error: 'Too many image redirects' };
}

function isAuthorizedImagePath(
  realCandidatePath: string,
  allowedRoots: string[],
  parentMediaDirs: string[]
): boolean {
  for (const root of allowedRoots) {
    if (root && isWithinRootPlatform(realCandidatePath, root)) {
      return true;
    }
  }
  for (const mediaDir of parentMediaDirs) {
    if (mediaDir && isWithinRootPlatform(realCandidatePath, mediaDir)) {
      return true;
    }
  }
  return false;
}

export async function resolvePreviewMedia(
  store: DocumentStore,
  params: {
    sessionId?: string;
    docId?: string;
    docPath?: string;
    src: string;
  }
): Promise<ResolvedMediaResult> {
  const trimmed = String(params.src || '')
    .trim()
    .replace(/^<([\s\S]+)>$/, '$1')
    .trim();
  if (!trimmed) {
    return { ok: false, status: 400, error: 'Empty image src' };
  }

  // 1. Remote HTTP/HTTPS image (with SSRF guard)
  if (/^https?:\/\//i.test(trimmed)) {
    return fetchRemoteImageSafe(trimmed);
  }

  // 2. Local image resolution relative to the open document & workspace
  const ctx = store.resolveAuthorizedMediaContext({
    sessionId: params.sessionId,
    docId: params.docId,
    docPath: params.docPath,
  });

  const docDir = ctx.docFilePath ? normalizeCanonicalPath(path.dirname(ctx.docFilePath)) : null;
  const wsRoot = ctx.workspaceRoot ? normalizeCanonicalPath(ctx.workspaceRoot) : null;
  const artRoot = ctx.artifactDir ? normalizeCanonicalPath(ctx.artifactDir) : null;

  const allowedRoots: string[] = [];
  if (docDir) allowedRoots.push(docDir);
  if (wsRoot) allowedRoots.push(wsRoot);
  if (artRoot) allowedRoots.push(artRoot);

  // Also allow standard vault-parent media folders (`../images`, `../assets`, etc.) one level above `docDir`
  const parentMediaDirs: string[] = [];
  if (docDir) {
    const parentDir = path.dirname(docDir);
    if (parentDir && parentDir !== docDir) {
      for (const sub of SIBLING_MEDIA_DIR_NAMES) {
        const candidateDir = path.join(parentDir, sub);
        try {
          if (fs.existsSync(candidateDir) && fs.statSync(candidateDir).isDirectory()) {
            parentMediaDirs.push(normalizeCanonicalPath(candidateDir));
          }
        } catch {
          // ignore
        }
      }
    }
  }

  let rawLocal = trimmed;
  if (/^file:\/\//i.test(rawLocal)) {
    try {
      rawLocal = fileURLToPath(rawLocal);
    } catch {
      rawLocal = safeDecodeUri(rawLocal.replace(/^file:\/\/\/?/i, '/'));
    }
  } else {
    rawLocal = stripUrlQueryAndHash(rawLocal);
  }

  const decodedLocal = safeDecodeUri(rawLocal);
  const variants = decodedLocal !== rawLocal ? [rawLocal, decodedLocal] : [rawLocal];

  const candidatePaths: string[] = [];
  for (const v of variants) {
    const normalizedSlash = process.platform === 'win32' ? v : v.replace(/\\/g, '/');
    if (path.isAbsolute(normalizedSlash)) {
      candidatePaths.push(normalizedSlash);
    } else {
      if (docDir) {
        candidatePaths.push(path.resolve(docDir, normalizedSlash));
        // If `docDir` is a subfolder inside Clippings/Wiki (e.g. `Clippings/长文章待分发/post/`),
        // also check vault-parent media dirs when `src` starts with `images/...` or is a bare filename
        const baseName = path.basename(normalizedSlash);
        if (baseName === normalizedSlash) {
          for (const sub of ['images', 'assets', 'attachments']) {
            candidatePaths.push(path.join(docDir, sub, baseName));
          }
        }
        const parentDir = path.dirname(docDir);
        if (parentDir && parentDir !== docDir) {
          candidatePaths.push(path.resolve(parentDir, normalizedSlash));
        }
      }
      if (wsRoot) {
        candidatePaths.push(path.resolve(wsRoot, normalizedSlash));
      }
      if (artRoot) {
        candidatePaths.push(path.resolve(artRoot, normalizedSlash));
      }
    }
  }

  for (const cand of candidatePaths) {
    try {
      if (!fs.existsSync(cand)) continue;
      const real = normalizeCanonicalPath(fs.realpathSync(cand));
      const stat = fs.statSync(real);
      if (!stat.isFile()) continue;

      const ext = path.extname(real).toLowerCase();
      const mimeType = ALLOWED_IMAGE_EXT_MIMES[ext];
      if (!mimeType) {
        return { ok: false, status: 415, error: `Unsupported media extension: ${ext || '(none)'}` };
      }

      if (!isAuthorizedImagePath(real, allowedRoots, parentMediaDirs)) {
        return {
          ok: false,
          status: 403,
          error: 'Image path is outside the authorized document and workspace roots',
        };
      }

      if (stat.size > MAX_MEDIA_BYTES) {
        return { ok: false, status: 413, error: 'Image exceeds 25 MB limit' };
      }

      const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
      const buffer = fs.readFileSync(real);
      return {
        ok: true,
        buffer,
        mimeType,
        etag,
        isSvg: ext === '.svg',
        resolvedFrom: real,
      };
    } catch {
      // Try next candidate
    }
  }

  return {
    ok: false,
    status: 404,
    error: `Image not found: ${decodedLocal}`,
  };
}
