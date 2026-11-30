import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import type { DocumentStore } from './documentStore.js';
import {
  isSameFsPath,
  isWithinRootPlatform,
  normalizeCanonicalPath,
} from './fsPlatform.js';

const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB ceiling
const REMOTE_FETCH_TIMEOUT_MS = 12_000;
const MAX_CONCURRENT_REMOTE_FETCHES = 4;

let activeRemoteFetches = 0;
const remoteFetchWaiters: Array<() => void> = [];

async function acquireRemoteSlot(): Promise<void> {
  if (activeRemoteFetches < MAX_CONCURRENT_REMOTE_FETCHES) {
    activeRemoteFetches += 1;
    return;
  }
  await new Promise<void>((resolve) => remoteFetchWaiters.push(resolve));
  activeRemoteFetches += 1;
}

function releaseRemoteSlot(): void {
  activeRemoteFetches = Math.max(0, activeRemoteFetches - 1);
  const next = remoteFetchWaiters.shift();
  if (next) next();
}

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

function parseIpv4Bytes(ip: string): Uint8Array | null {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i += 1) {
    const n = Number(parts[i]);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out[i] = n;
  }
  return out;
}

function parseIpv6Bytes(ip: string): Uint8Array | null {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!net.isIPv6(clean)) return null;

  let working = clean;
  let embeddedV4: Uint8Array | null = null;
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    embeddedV4 = parseIpv4Bytes(working.slice(lastColon + 1));
    if (!embeddedV4) return null;
    const hi = ((embeddedV4[0] << 8) | embeddedV4[1]).toString(16);
    const lo = ((embeddedV4[2] << 8) | embeddedV4[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;
  const leftGroups = halves[0] ? halves[0].split(':') : [];
  const rightGroups = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missingGroups = halves.length === 2 ? 8 - (leftGroups.length + rightGroups.length) : 0;
  if (missingGroups < 0) return null;
  const groups =
    halves.length === 2
      ? [...leftGroups, ...Array<string>(missingGroups).fill('0'), ...rightGroups]
      : leftGroups;
  if (groups.length !== 8) return null;

  const out = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    const val = Number.parseInt(groups[i] || '0', 16);
    if (!Number.isFinite(val) || val < 0 || val > 0xffff) return null;
    out[i * 2] = (val >> 8) & 0xff;
    out[i * 2 + 1] = val & 0xff;
  }
  return out;
}

function isBlockedIpv4Bytes(b: Uint8Array): boolean {
  const [b0, b1, b2] = [b[0], b[1], b[2]];
  if (b0 === 0 || b0 === 10 || b0 === 127) return true;
  if (b0 === 100 && b1 >= 64 && b1 <= 127) return true; // CGNAT / Tailscale 100.64.0.0/10
  if (b0 === 169 && b1 === 254) return true; // Link-local / Cloud metadata 169.254.0.0/16
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true; // RFC1918 172.16.0.0/12
  if (b0 === 192 && b1 === 0 && (b2 === 0 || b2 === 2)) return true; // IETF / TEST-NET-1
  if (b0 === 192 && b1 === 168) return true; // RFC1918 192.168.0.0/16
  if (b0 === 198 && (b1 === 18 || b1 === 19)) return true; // Benchmark / Clash Fake-IP 198.18.0.0/15
  if (b0 === 198 && b1 === 51 && b2 === 100) return true; // TEST-NET-2
  if (b0 === 203 && b1 === 0 && b2 === 113) return true; // TEST-NET-3
  if (b0 >= 224) return true; // Multicast & Reserved 224.0.0.0/4
  return false;
}

/**
 * Byte-level IPv4 & IPv6 SSRF classifier (`P1-1`):
 * Catches hex-normalized IPv4-mapped (`::ffff:7f00:1`), IPv4-compatible (`::7f00:1`),
 * NAT64 (`64:ff9b::7f00:1`), 6to4 (`2002:7f00:0001::`), Teredo (`2001:0000:...`),
 * ULA (`fc00::/7`), link-local (`fe80::/10`), loopback (`::1`), and Clash Fake-IP (`198.18.0.0/15`).
 */
export function isPrivateOrBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').trim();
  const v4 = parseIpv4Bytes(clean);
  if (v4) return isBlockedIpv4Bytes(v4);

  const v6 = parseIpv6Bytes(clean);
  if (!v6) return true;

  // 1. All zeros `::` or loopback `::1`
  const allZeroPrefix15 = v6.slice(0, 15).every((x) => x === 0);
  if (allZeroPrefix15 && (v6[15] === 0 || v6[15] === 1)) return true;

  // 2. IPv4-compatible `::w.x.y.z` (`0:0:0:0:0:0:w.x:y.z`)
  if (v6.slice(0, 12).every((x) => x === 0)) {
    return isBlockedIpv4Bytes(v6.slice(12, 16));
  }

  // 3. IPv4-mapped `::ffff:w.x.y.z` (`0:0:0:0:0:ffff:w.x:y.z`)
  if (v6.slice(0, 10).every((x) => x === 0) && v6[10] === 0xff && v6[11] === 0xff) {
    return isBlockedIpv4Bytes(v6.slice(12, 16));
  }

  // 4. NAT64 Well-Known Prefix `64:ff9b::/96` & Local-Use NAT64 `64:ff9b:1::/48`
  if (v6[0] === 0x00 && v6[1] === 0x64 && v6[2] === 0xff && v6[3] === 0x9b) {
    return isBlockedIpv4Bytes(v6.slice(12, 16));
  }

  // 5. 6to4 `2002::/16` (embedded IPv4 in bytes 2..5)
  if (v6[0] === 0x20 && v6[1] === 0x02) {
    return isBlockedIpv4Bytes(v6.slice(2, 6));
  }

  // 6. Teredo `2001:0000::/32` (obfuscated client IPv4 in bitwise-NOT of bytes 12..15)
  if (v6[0] === 0x20 && v6[1] === 0x01 && v6[2] === 0x00 && v6[3] === 0x00) {
    const clientV4 = new Uint8Array([
      v6[12] ^ 0xff,
      v6[13] ^ 0xff,
      v6[14] ^ 0xff,
      v6[15] ^ 0xff,
    ]);
    return isBlockedIpv4Bytes(clientV4);
  }

  // 7. Documentation `2001:db8::/32`
  if (v6[0] === 0x20 && v6[1] === 0x01 && v6[2] === 0x0d && v6[3] === 0xb8) return true;

  // 8. Unique local `fc00::/7`, Link-local `fe80::/10`, Multicast `ff00::/8`
  if ((v6[0] & 0xfe) === 0xfc) return true;
  if (v6[0] === 0xfe && (v6[1] & 0xc0) === 0x80) return true;
  if (v6[0] === 0xff) return true;

  return false;
}

async function resolveAndPinPublicIp(parsed: URL): Promise<{ address: string; family: 4 | 6 }> {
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
  const ipVer = net.isIP(hostname);
  if (ipVer === 4 || ipVer === 6) {
    if (isPrivateOrBlockedIp(hostname)) {
      throw new Error('Blocked private or loopback IP');
    }
    return { address: hostname, family: ipVer };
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
  const primary = records[0];
  return {
    address: primary.address,
    family: primary.family === 6 ? 6 : 4,
  };
}

function requestWithPinnedIp(
  parsed: URL,
  pinned: { address: string; family: 4 | 6 }
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  buffer: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '');

    const req = mod.request(
      {
        protocol: parsed.protocol,
        hostname: cleanHost,
        port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        timeout: REMOTE_FETCH_TIMEOUT_MS,
        ...(isHttps && !net.isIP(cleanHost) ? { servername: cleanHost } : {}),
        lookup: (_host, opts, cb) => {
          const allOpt = typeof opts === 'object' && opts !== null && 'all' in opts && opts.all;
          if (allOpt) {
            cb(null, [{ address: pinned.address, family: pinned.family }]);
          } else {
            cb(null, pinned.address, pinned.family);
          }
        },
        headers: {
          Host: parsed.host,
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          'User-Agent': 'Amark-Markdown-Preview/0.3',
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 502;
        if (statusCode >= 300 && statusCode < 400) {
          res.resume();
          res.destroy();
          resolve({ statusCode, headers: res.headers, buffer: Buffer.alloc(0) });
          return;
        }
        if (statusCode < 200 || statusCode >= 300) {
          res.resume();
          res.destroy();
          resolve({ statusCode, headers: res.headers, buffer: Buffer.alloc(0) });
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;

        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          total += chunk.byteLength;
          if (total > MAX_MEDIA_BYTES) {
            settled = true;
            res.destroy();
            req.destroy();
            reject(Object.assign(new Error('Image exceeds 25 MB limit'), { httpStatus: 413 }));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            statusCode,
            headers: res.headers,
            buffer: Buffer.concat(chunks, total),
          });
        });
        res.on('error', (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Remote image fetch timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

async function fetchRemoteImageSafe(rawUrl: string): Promise<ResolvedMediaResult> {
  await acquireRemoteSlot();
  try {
    let currentUrl = rawUrl;
    for (let hop = 0; hop < 3; hop += 1) {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch {
        return { ok: false, status: 400, error: 'Invalid image URL' };
      }

      let pinned: { address: string; family: 4 | 6 };
      try {
        pinned = await resolveAndPinPublicIp(parsed);
      } catch (err) {
        return {
          ok: false,
          status: 403,
          error: err instanceof Error ? err.message : 'Blocked image origin',
        };
      }

      try {
        const res = await requestWithPinnedIp(parsed, pinned);
        if (res.statusCode >= 300 && res.statusCode < 400) {
          const loc = Array.isArray(res.headers.location)
            ? res.headers.location[0]
            : res.headers.location;
          if (!loc) return { ok: false, status: 502, error: 'Redirect missing location' };
          currentUrl = new URL(loc, parsed).toString();
          continue;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return { ok: false, status: res.statusCode, error: `Upstream HTTP ${res.statusCode}` };
        }

        const ctRaw = Array.isArray(res.headers['content-type'])
          ? res.headers['content-type'][0]
          : res.headers['content-type'] || '';
        const contentTypeHeader = ctRaw.split(';')[0].trim().toLowerCase();
        const ext = path.extname(parsed.pathname).toLowerCase();
        const inferredMime = contentTypeHeader.startsWith('image/')
          ? contentTypeHeader
          : (ALLOWED_IMAGE_EXT_MIMES[ext] ?? '');
        if (!inferredMime) {
          return { ok: false, status: 415, error: 'Upstream resource is not an image' };
        }

        return {
          ok: true,
          buffer: res.buffer,
          mimeType: inferredMime,
          isSvg: inferredMime === 'image/svg+xml',
          resolvedFrom: parsed.toString(),
        };
      } catch (err) {
        const status =
          typeof err === 'object' && err !== null && 'httpStatus' in err
            ? Number((err as { httpStatus?: number }).httpStatus) || 502
            : 502;
        return {
          ok: false,
          status,
          error: err instanceof Error ? err.message : 'Failed to fetch remote image',
        };
      }
    }
    return { ok: false, status: 508, error: 'Too many image redirects' };
  } finally {
    releaseRemoteSlot();
  }
}

function isAuthorizedImagePath(
  candidatePath: string,
  allowedRoots: string[],
  extraMediaDirs: string[]
): boolean {
  for (const root of allowedRoots) {
    if (root && isWithinRootPlatform(candidatePath, root)) {
      return true;
    }
  }
  for (const mediaDir of extraMediaDirs) {
    if (mediaDir && isWithinRootPlatform(candidatePath, mediaDir)) {
      return true;
    }
  }
  return false;
}

/**
 * Reject Windows UNC (`\\host\share`, `//host/share`), Windows device namespaces (`\\?\`, `\\.\`),
 * and macOS/POSIX `/net/` automounter paths BEFORE any filesystem syscall (`P1-2`).
 */
export function isDangerousUncOrDevicePath(rawPath: string): boolean {
  const s = String(rawPath || '').trim();
  if (!s) return true;
  if (/^(?:\\\\|\/\/)/.test(s)) return true;
  if (/^\\\\[?.]\\/.test(s)) return true;
  if (/^\/net(?:\/|$)/i.test(s)) return true;
  return false;
}

function isBroadHomeOrFsRoot(dirPath: string): boolean {
  const norm = normalizeCanonicalPath(dirPath);
  const parsedRoot = path.parse(norm).root;
  if (norm === parsedRoot || isSameFsPath(norm, parsedRoot)) return true;
  const home = os.homedir();
  if (home && isSameFsPath(norm, home)) return true;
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

  // 1. Remote HTTP/HTTPS image (with byte-level IPv4/IPv6 SSRF guard & pinned DNS lookup)
  if (/^https?:\/\//i.test(trimmed)) {
    return fetchRemoteImageSafe(trimmed);
  }

  // 2. Block `file://host/share` UNC URLs before `fileURLToPath` (`P1-2`)
  let rawLocal = trimmed;
  if (/^file:\/\//i.test(rawLocal)) {
    try {
      const parsedFileUrl = new URL(rawLocal);
      if (parsedFileUrl.hostname && parsedFileUrl.hostname.toLowerCase() !== 'localhost') {
        return { ok: false, status: 404, error: 'Image not found' };
      }
      rawLocal = fileURLToPath(parsedFileUrl);
    } catch {
      return { ok: false, status: 404, error: 'Image not found' };
    }
  } else {
    rawLocal = stripUrlQueryAndHash(rawLocal);
  }

  const decodedLocal = safeDecodeUri(rawLocal);
  if (isDangerousUncOrDevicePath(rawLocal) || isDangerousUncOrDevicePath(decodedLocal)) {
    return { ok: false, status: 404, error: 'Image not found' };
  }

  const ctx = store.resolveAuthorizedMediaContext({
    sessionId: params.sessionId,
    docId: params.docId,
    docPath: params.docPath,
  });

  const docDir = ctx.docFilePath ? normalizeCanonicalPath(path.dirname(ctx.docFilePath)) : null;
  const wsRoot = ctx.workspaceRoot ? normalizeCanonicalPath(ctx.workspaceRoot) : null;
  const artRoot = ctx.artifactDir ? normalizeCanonicalPath(ctx.artifactDir) : null;

  const allowedRoots: string[] = [];
  const extraMediaDirs: string[] = [];

  // `P2-6`: If a document lives directly in `$HOME` or `/`, do NOT authorize the entire `$HOME` tree;
  // only authorize dedicated media subfolders (`images/`, `assets/`, `attachments/`, etc.)!
  if (docDir) {
    if (isBroadHomeOrFsRoot(docDir)) {
      for (const sub of SIBLING_MEDIA_DIR_NAMES) {
        extraMediaDirs.push(path.join(docDir, sub));
      }
    } else {
      allowedRoots.push(docDir);
    }
  }
  if (wsRoot && !isBroadHomeOrFsRoot(wsRoot)) {
    allowedRoots.push(wsRoot);
  }
  if (artRoot && !isBroadHomeOrFsRoot(artRoot)) {
    allowedRoots.push(artRoot);
  }

  if (docDir && !isBroadHomeOrFsRoot(docDir)) {
    const parentDir = path.dirname(docDir);
    if (parentDir && parentDir !== docDir && !isBroadHomeOrFsRoot(parentDir)) {
      for (const sub of SIBLING_MEDIA_DIR_NAMES) {
        extraMediaDirs.push(path.join(parentDir, sub));
      }
    }
  }

  const variants = decodedLocal !== rawLocal ? [rawLocal, decodedLocal] : [rawLocal];
  const candidatePaths: string[] = [];

  for (const v of variants) {
    if (isDangerousUncOrDevicePath(v)) continue;
    const normalizedSlash = process.platform === 'win32' ? v : v.replace(/\\/g, '/');
    if (path.isAbsolute(normalizedSlash)) {
      candidatePaths.push(path.normalize(normalizedSlash));
    } else {
      if (docDir) {
        candidatePaths.push(path.resolve(docDir, normalizedSlash));
        const baseName = path.basename(normalizedSlash);
        if (baseName === normalizedSlash) {
          for (const sub of ['images', 'assets', 'attachments']) {
            candidatePaths.push(path.join(docDir, sub, baseName));
          }
        }
        const parentDir = path.dirname(docDir);
        if (parentDir && parentDir !== docDir && !isBroadHomeOrFsRoot(parentDir)) {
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
    if (isDangerousUncOrDevicePath(cand)) continue;

    // `P1-2`: Check extension & lexical root authorization BEFORE touching `fs.existsSync` / `realpathSync`!
    const lexicalExt = path.extname(cand).toLowerCase();
    if (!ALLOWED_IMAGE_EXT_MIMES[lexicalExt]) {
      continue;
    }
    if (!isAuthorizedImagePath(cand, allowedRoots, extraMediaDirs)) {
      continue;
    }

    try {
      if (!fs.existsSync(cand)) continue;
      const real = normalizeCanonicalPath(fs.realpathSync(cand));
      if (isDangerousUncOrDevicePath(real)) continue;

      const ext = path.extname(real).toLowerCase();
      const mimeType = ALLOWED_IMAGE_EXT_MIMES[ext];
      if (!mimeType) continue;

      if (!isAuthorizedImagePath(real, allowedRoots, extraMediaDirs)) {
        continue;
      }

      const stat = fs.statSync(real);
      if (!stat.isFile()) continue;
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
      // Try next candidate; never leak existence difference via 403 vs 404
    }
  }

  return {
    ok: false,
    status: 404,
    error: `Image not found: ${path.basename(decodedLocal) || decodedLocal}`,
  };
}
