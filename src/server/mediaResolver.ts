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
  pathComparisonKey,
} from './fsPlatform.js';
import {
  isCanvasImageFilePath,
  parseJsonCanvas,
  type NormalizedJsonCanvas,
} from '../shared/jsonCanvas.js';

const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB ceiling
const MAX_CANVAS_BYTES = 2 * 1024 * 1024; // 2 MB ceiling for .canvas JSON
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

const MEDIA_SUBDIR_ORDER = [
  'attachment',
  'attachments',
  'assets',
  'images',
  'media',
  'img',
  'imgs',
  'pic',
  'pics',
  'static',
  '附件',
  '图片',
] as const;

const SIBLING_MEDIA_DIR_NAMES = new Set<string>(MEDIA_SUBDIR_ORDER);

const VAULT_SEARCH_IGNORED_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  '.obsidian',
  '.trash',
  '.agents',
  '.claude',
  '.gemini',
  'node_modules',
  'dist',
  'build',
  'release',
  '.next',
  'target',
  'vendor',
]);

const BARE_IMAGE_CACHE_MAX = 256;
const bareImageSearchCache = new Map<string, string>();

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

/**
 * Detects `198.18.0.0/15` (and its IPv4-mapped `::ffff:198.18.x.x` / SIIT `::ffff:0:198.18.x.x` IPv6 forms)
 * assigned by Clash / Mihomo / Stash / Surge / Shadowrocket TUN Fake-IP DNS on macOS & Windows.
 * Note: Raw literal IP URLs (`https://198.18.0.1/`) and plain `http:` remain blocked by `isPrivateOrBlockedIp`;
 * this helper is ONLY consulted for `https:` requests to verified non-IP public domain names where
 * mandatory TLS CA + SNI hostname verification (`rejectUnauthorized: true`) prevents local SSRF.
 */
export function isTunFakeIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').trim();
  const v4 = parseIpv4Bytes(clean);
  if (v4) {
    return v4[0] === 198 && (v4[1] === 18 || v4[1] === 19);
  }
  const v6 = parseIpv6Bytes(clean);
  if (!v6) return false;
  const isMappedV4 =
    v6.slice(0, 10).every((x) => x === 0) && v6[10] === 0xff && v6[11] === 0xff;
  const isSiitTranslatedV4 =
    v6.slice(0, 8).every((x) => x === 0) &&
    v6[8] === 0xff &&
    v6[9] === 0xff &&
    v6[10] === 0x00 &&
    v6[11] === 0x00;
  if (isMappedV4 || isSiitTranslatedV4) {
    return v6[12] === 198 && (v6[13] === 18 || v6[13] === 19);
  }
  return false;
}

interface PinnedLookupResult {
  primary: { address: string; family: 4 | 6 };
  candidates: Array<{ address: string; family: 4 | 6 }>;
}

async function resolveAndPinPublicIp(parsed: URL): Promise<PinnedLookupResult> {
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
    const single: { address: string; family: 4 | 6 } = {
      address: hostname,
      family: ipVer === 6 ? 6 : 4,
    };
    return { primary: single, candidates: [single] };
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('DNS resolution failed');
  }
  const isHttpsPublicDomain = parsed.protocol === 'https:' && hostname.includes('.');
  for (const rec of records) {
    if (isPrivateOrBlockedIp(rec.address)) {
      if (isHttpsPublicDomain && isTunFakeIpAddress(rec.address)) {
        continue;
      }
      throw new Error('Blocked private DNS target');
    }
  }

  const normalized: Array<{ address: string; family: 4 | 6 }> = records.map((r) => ({
    address: r.address,
    family: r.family === 6 ? 6 : 4,
  }));
  // Prefer genuine public IP first; when all records are TUN Fake-IPs, prefer native IPv4 `198.18.x.x` over SIIT `::ffff:0:...`
  const directPublic = normalized.find((r) => !isPrivateOrBlockedIp(r.address));
  const preferredV4Fake = normalized.find((r) => r.family === 4 && isTunFakeIpAddress(r.address));
  const primary = directPublic ?? preferredV4Fake ?? normalized[0];
  // Keep all SSRF-validated candidates (with `primary` first, dropping SIIT `::ffff:0:` duplicates when IPv4 Fake-IP exists)
  // so Node Happy Eyeballs (`autoSelectFamily`) works seamlessly on direct dual-stack networks!
  const filteredCandidates = preferredV4Fake
    ? normalized.filter((r) => !(r.family === 6 && isTunFakeIpAddress(r.address)))
    : normalized;
  const ordered = [primary, ...filteredCandidates.filter((r) => r.address !== primary.address)];
  return { primary, candidates: ordered };
}

function requestWithPinnedIp(
  parsed: URL,
  pinned: PinnedLookupResult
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
        ...(isHttps
          ? {
              rejectUnauthorized: true,
              ...(!net.isIP(cleanHost) ? { servername: cleanHost } : {}),
            }
          : {}),
        lookup: (_host, opts, cb) => {
          const allOpt = typeof opts === 'object' && opts !== null && 'all' in opts && opts.all;
          if (allOpt) {
            cb(null, pinned.candidates);
          } else {
            cb(null, pinned.primary.address, pinned.primary.family);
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

      let pinned: PinnedLookupResult;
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

interface ObsidianVaultContext {
  vaultRoot: string | null;
  configuredAttachmentDir: string | null;
}

function hasObsidianConfigDir(dirPath: string): boolean {
  if (!dirPath || isDangerousUncOrDevicePath(dirPath) || isBroadHomeOrFsRoot(dirPath)) {
    return false;
  }
  try {
    const dotObsidian = path.join(dirPath, '.obsidian');
    return fs.existsSync(dotObsidian) && fs.statSync(dotObsidian).isDirectory();
  } catch {
    return false;
  }
}

function resolveObsidianAttachmentFolder(
  vaultRoot: string,
  docDir: string | null
): string | null {
  try {
    const appJsonPath = path.join(vaultRoot, '.obsidian', 'app.json');
    if (!fs.existsSync(appJsonPath)) return null;
    const st = fs.statSync(appJsonPath);
    if (!st.isFile() || st.size > 256 * 1024) return null;
    const parsed = JSON.parse(fs.readFileSync(appJsonPath, 'utf8')) as {
      attachmentFolderPath?: unknown;
    };
    if (typeof parsed.attachmentFolderPath !== 'string') return null;

    const rawCfg = parsed.attachmentFolderPath.trim();
    if (rawCfg === '' || rawCfg === '/' || rawCfg === '\\') {
      return vaultRoot;
    }
    if (rawCfg === '.' || rawCfg === './' || rawCfg === '.\\') {
      return docDir && !isBroadHomeOrFsRoot(docDir) ? docDir : vaultRoot;
    }
    if (rawCfg.startsWith('./') || rawCfg.startsWith('.\\')) {
      const base = docDir && !isBroadHomeOrFsRoot(docDir) ? docDir : vaultRoot;
      const relPart = rawCfg.slice(2).replace(/^[\\/]+/, '');
      if (!relPart) return base;
      const slashNorm = process.platform === 'win32' ? relPart : relPart.replace(/\\/g, '/');
      const resolved = normalizeCanonicalPath(path.resolve(base, slashNorm));
      if (
        !isBroadHomeOrFsRoot(resolved) &&
        (isWithinRootPlatform(resolved, vaultRoot) || isWithinRootPlatform(resolved, base))
      ) {
        return resolved;
      }
      return null;
    }

    const cleanRel = rawCfg.replace(/^[\\/]+/, '');
    if (!cleanRel) return vaultRoot;
    const slashNorm = process.platform === 'win32' ? cleanRel : cleanRel.replace(/\\/g, '/');
    const resolved = normalizeCanonicalPath(path.resolve(vaultRoot, slashNorm));
    if (!isBroadHomeOrFsRoot(resolved) && isWithinRootPlatform(resolved, vaultRoot)) {
      return resolved;
    }
  } catch {
    // Ignore malformed or unreadable `.obsidian/app.json`
  }
  return null;
}

function detectObsidianVaultContext(
  docDir: string | null,
  wsRoot: string | null
): ObsidianVaultContext {
  let vaultRoot: string | null = null;
  if (docDir && !isBroadHomeOrFsRoot(docDir)) {
    let cur = docDir;
    for (let depth = 0; depth < 12; depth += 1) {
      if (isBroadHomeOrFsRoot(cur)) break;
      if (hasObsidianConfigDir(cur)) {
        vaultRoot = normalizeCanonicalPath(cur);
        break;
      }
      const parent = path.dirname(cur);
      if (!parent || parent === cur) break;
      cur = parent;
    }
  }
  if (!vaultRoot && wsRoot && hasObsidianConfigDir(wsRoot)) {
    vaultRoot = normalizeCanonicalPath(wsRoot);
  }
  const configuredAttachmentDir = vaultRoot
    ? resolveObsidianAttachmentFolder(vaultRoot, docDir)
    : null;
  return { vaultRoot, configuredAttachmentDir };
}

function tryLoadAuthorizedCandidate(
  cand: string,
  allowedRoots: string[],
  extraMediaDirs: string[]
): ResolvedMediaResult | null {
  if (isDangerousUncOrDevicePath(cand)) return null;

  // `P1-2`: Check extension & lexical root authorization BEFORE touching `fs.existsSync` / `realpathSync`!
  const lexicalExt = path.extname(cand).toLowerCase();
  if (!ALLOWED_IMAGE_EXT_MIMES[lexicalExt]) {
    return null;
  }
  if (!isAuthorizedImagePath(cand, allowedRoots, extraMediaDirs)) {
    return null;
  }

  try {
    if (!fs.existsSync(cand)) return null;
    const real = normalizeCanonicalPath(fs.realpathSync(cand));
    if (isDangerousUncOrDevicePath(real)) return null;

    const ext = path.extname(real).toLowerCase();
    const mimeType = ALLOWED_IMAGE_EXT_MIMES[ext];
    if (!mimeType) return null;

    if (!isAuthorizedImagePath(real, allowedRoots, extraMediaDirs)) {
      return null;
    }

    const stat = fs.statSync(real);
    if (!stat.isFile()) return null;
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
    return null;
  }
}

/**
 * Bounded BFS fallback for Obsidian "Shortest path when possible" bare image embeds (`![[diagram.jpg]]`)
 * when the image lives inside a nested Vault/workspace folder (e.g. `attachment/2026-12/diagram.jpg`).
 */
function findBareImageInRoot(searchRoot: string, bareFileName: string): string | null {
  if (!searchRoot || isDangerousUncOrDevicePath(searchRoot) || isBroadHomeOrFsRoot(searchRoot)) {
    return null;
  }
  const nfcTarget = bareFileName.normalize('NFC');
  const isCaseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
  const targetKey = isCaseInsensitive ? nfcTarget.toLowerCase() : nfcTarget;
  const cacheKey = `${pathComparisonKey(searchRoot)}|${targetKey}`;

  const cached = bareImageSearchCache.get(cacheKey);
  if (cached) {
    try {
      if (fs.existsSync(cached)) return cached;
    } catch {
      // stale entry
    }
    bareImageSearchCache.delete(cacheKey);
  }

  let rootExists = false;
  try {
    rootExists = fs.existsSync(searchRoot) && fs.statSync(searchRoot).isDirectory();
  } catch {
    return null;
  }
  if (!rootExists) return null;

  const seenDirs = new Set<string>();
  const queue: Array<{ dir: string; depth: number }> = [{ dir: searchRoot, depth: 0 }];
  let visitedDirs = 0;

  while (queue.length > 0 && visitedDirs < 400) {
    const item = queue.shift()!;
    const dirKey = pathComparisonKey(item.dir);
    if (seenDirs.has(dirKey)) continue;
    seenDirs.add(dirKey);
    visitedDirs += 1;

    try {
      const entries = fs.readdirSync(item.dir, { withFileTypes: true });
      const subDirs: string[] = [];
      for (const ent of entries) {
        if (VAULT_SEARCH_IGNORED_DIRS.has(ent.name)) continue;
        if (ent.name.startsWith('.')) continue;
        const full = path.join(item.dir, ent.name);
        if (ent.isFile() || (ent.isSymbolicLink() && safeIsRegularFile(full))) {
          const candNfc = ent.name.normalize('NFC');
          const candKey = isCaseInsensitive ? candNfc.toLowerCase() : candNfc;
          if (candKey === targetKey) {
            const found = normalizeCanonicalPath(full);
            if (bareImageSearchCache.size >= BARE_IMAGE_CACHE_MAX) {
              const oldest = bareImageSearchCache.keys().next().value;
              if (oldest) bareImageSearchCache.delete(oldest);
            }
            bareImageSearchCache.set(cacheKey, found);
            return found;
          }
        } else if (
          item.depth < 6 &&
          (ent.isDirectory() || (ent.isSymbolicLink() && safeIsDirectory(full)))
        ) {
          subDirs.push(full);
        }
      }
      // Prioritize common media directories (`attachment`, `attachments`, `assets`, `images`, etc.) first at each level
      subDirs.sort((a, b) => {
        const aMedia = SIBLING_MEDIA_DIR_NAMES.has(path.basename(a).toLowerCase()) ? 0 : 1;
        const bMedia = SIBLING_MEDIA_DIR_NAMES.has(path.basename(b).toLowerCase()) ? 0 : 1;
        return aMedia - bMedia;
      });
      for (const sd of subDirs) {
        queue.push({ dir: sd, depth: item.depth + 1 });
      }
    } catch {
      // Ignore unreadable directory
    }
  }
  return null;
}

function safeIsRegularFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function safeIsDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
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
  const { vaultRoot, configuredAttachmentDir } = detectObsidianVaultContext(docDir, wsRoot);

  const allowedRoots: string[] = [];
  const extraMediaDirs: string[] = [];

  // `P2-6`: If a document lives directly in `$HOME` or `/`, do NOT authorize the entire `$HOME` tree;
  // only authorize dedicated media subfolders (`attachment/`, `attachments/`, `images/`, `assets/`, etc.)!
  if (docDir) {
    if (isBroadHomeOrFsRoot(docDir)) {
      for (const sub of MEDIA_SUBDIR_ORDER) {
        extraMediaDirs.push(path.join(docDir, sub));
      }
    } else {
      allowedRoots.push(docDir);
    }
  }
  if (vaultRoot && !isBroadHomeOrFsRoot(vaultRoot)) {
    allowedRoots.push(vaultRoot);
  }
  if (configuredAttachmentDir && !isBroadHomeOrFsRoot(configuredAttachmentDir)) {
    extraMediaDirs.push(configuredAttachmentDir);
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
      for (const sub of MEDIA_SUBDIR_ORDER) {
        extraMediaDirs.push(path.join(parentDir, sub));
      }
    }
  }

  const rawVariants = [rawLocal, decodedLocal, decodedLocal.normalize('NFC')];
  const variants: string[] = [];
  for (const rv of rawVariants) {
    if (rv && !variants.includes(rv)) {
      variants.push(rv);
    }
  }

  const candidatePaths: string[] = [];
  const seenCandSet = new Set<string>();
  const pushCandidate = (cand: string) => {
    const norm = path.normalize(cand);
    if (!seenCandSet.has(norm)) {
      seenCandSet.add(norm);
      candidatePaths.push(norm);
    }
  };
  const pushMediaSubdirCandidates = (baseDir: string, fileName: string) => {
    for (const sub of MEDIA_SUBDIR_ORDER) {
      pushCandidate(path.join(baseDir, sub, fileName));
    }
  };

  const bareImageFileNames: string[] = [];

  for (const v of variants) {
    if (isDangerousUncOrDevicePath(v)) continue;
    const normalizedSlash = process.platform === 'win32' ? v : v.replace(/\\/g, '/');

    if (path.isAbsolute(normalizedSlash)) {
      pushCandidate(normalizedSlash);
      // Obsidian "Absolute path in vault" sometimes prefixes vault-relative links with `/` (`![[/attachment/a.jpg]]`)
      if (/^\/[^/]/.test(v) && !v.startsWith('//')) {
        const vaultRel = normalizedSlash.replace(/^[/\\]+/, '');
        if (vaultRel && !vaultRel.startsWith('..')) {
          if (vaultRoot) pushCandidate(path.resolve(vaultRoot, vaultRel));
          if (wsRoot) pushCandidate(path.resolve(wsRoot, vaultRel));
        }
      }
      continue;
    }

    const isBareFileName =
      !normalizedSlash.includes('/') &&
      !normalizedSlash.includes('\\') &&
      normalizedSlash !== '.' &&
      normalizedSlash !== '..';

    if (
      isBareFileName &&
      ALLOWED_IMAGE_EXT_MIMES[path.extname(normalizedSlash).toLowerCase()] &&
      !bareImageFileNames.includes(normalizedSlash)
    ) {
      bareImageFileNames.push(normalizedSlash);
    }

    if (docDir) {
      pushCandidate(path.resolve(docDir, normalizedSlash));
      if (configuredAttachmentDir) {
        pushCandidate(path.resolve(configuredAttachmentDir, normalizedSlash));
      }
      if (isBareFileName) {
        pushMediaSubdirCandidates(docDir, normalizedSlash);
      }

      // Walk ancestor directories from `docDir` up to `vaultRoot` / `wsRoot` (or 1-level `parentDir` outside vault)
      const boundingRoot =
        (vaultRoot && isWithinRootPlatform(docDir, vaultRoot) ? vaultRoot : null) ??
        (wsRoot && isWithinRootPlatform(docDir, wsRoot) ? wsRoot : null);

      if (boundingRoot) {
        let anc = path.dirname(docDir);
        for (let depth = 0; depth < 12; depth += 1) {
          if (!anc || anc === docDir || isBroadHomeOrFsRoot(anc)) break;
          if (!isWithinRootPlatform(anc, boundingRoot)) break;
          pushCandidate(path.resolve(anc, normalizedSlash));
          if (isBareFileName) {
            pushMediaSubdirCandidates(anc, normalizedSlash);
          }
          if (isSameFsPath(anc, boundingRoot)) break;
          const nextAnc = path.dirname(anc);
          if (!nextAnc || nextAnc === anc) break;
          anc = nextAnc;
        }
      } else {
        const parentDir = path.dirname(docDir);
        if (parentDir && parentDir !== docDir && !isBroadHomeOrFsRoot(parentDir)) {
          pushCandidate(path.resolve(parentDir, normalizedSlash));
          if (isBareFileName) {
            pushMediaSubdirCandidates(parentDir, normalizedSlash);
          }
        }
      }
    }

    if (configuredAttachmentDir) {
      pushCandidate(path.resolve(configuredAttachmentDir, normalizedSlash));
    }
    if (vaultRoot) {
      pushCandidate(path.resolve(vaultRoot, normalizedSlash));
      if (isBareFileName) {
        pushMediaSubdirCandidates(vaultRoot, normalizedSlash);
      }
    }
    if (wsRoot) {
      pushCandidate(path.resolve(wsRoot, normalizedSlash));
      if (isBareFileName) {
        pushMediaSubdirCandidates(wsRoot, normalizedSlash);
      }
    }
    if (artRoot) {
      pushCandidate(path.resolve(artRoot, normalizedSlash));
    }
  }

  for (const cand of candidatePaths) {
    const loaded = tryLoadAuthorizedCandidate(cand, allowedRoots, extraMediaDirs);
    if (loaded) return loaded;
  }

  // Fallback for Obsidian Shortest-Path bare embeds (`![[chart.jpg]]`) located in nested Vault/workspace subfolders
  if (bareImageFileNames.length > 0) {
    const searchRoots: string[] = [];
    for (const r of [configuredAttachmentDir, vaultRoot, wsRoot]) {
      if (r && !isBroadHomeOrFsRoot(r) && !searchRoots.some((x) => isSameFsPath(x, r))) {
        searchRoots.push(r);
      }
    }
    for (const root of searchRoots) {
      for (const bareName of bareImageFileNames) {
        const matched = findBareImageInRoot(root, bareName);
        if (matched) {
          const loaded = tryLoadAuthorizedCandidate(matched, allowedRoots, extraMediaDirs);
          if (loaded) return loaded;
        }
      }
    }
  }

  return {
    ok: false,
    status: 404,
    error: `Image not found: ${path.basename(decodedLocal) || decodedLocal}`,
  };
}

export type ResolvedCanvasResult =
  | {
      ok: true;
      rawJson: string;
      canvas: NormalizedJsonCanvas;
      etag: string;
      displayPath: string;
      resolvedFrom: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

function safeRelativePosixPath(baseDir: string, realTarget: string): string | null {
  try {
    let realBase = normalizeCanonicalPath(baseDir);
    try {
      if (fs.existsSync(baseDir)) {
        realBase = normalizeCanonicalPath(fs.realpathSync(baseDir));
      }
    } catch {
      // keep lexical canonical base
    }
    const rel = path.relative(realBase, realTarget).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel;
    }
  } catch {
    // cross-drive or invalid path
  }
  return null;
}

function rewriteCanvasMediaRefForHost(
  rawRef: string,
  canvasDir: string,
  docDir: string | null,
  vaultRoot: string | null,
  wsRoot: string | null,
  allowedRoots: string[],
  extraMediaDirs: string[]
): string {
  const trimmed = String(rawRef || '').trim();
  if (!trimmed || /^(?:https?:|data:|blob:)/i.test(trimmed) || isDangerousUncOrDevicePath(trimmed)) {
    return trimmed;
  }
  const slashNorm = process.platform === 'win32' ? trimmed : trimmed.replace(/\\/g, '/');
  if (path.isAbsolute(slashNorm)) {
    return trimmed;
  }

  // Only rewrite when the image actually sits relative to the `.canvas` file's own directory;
  // otherwise keep the original shortest-path reference so `/amark-media` performs full Vault BFS.
  const cand = normalizeCanonicalPath(path.resolve(canvasDir, slashNorm));
  try {
    if (!isAuthorizedImagePath(cand, allowedRoots, extraMediaDirs)) return trimmed;
    if (!fs.existsSync(cand)) return trimmed;
    const real = normalizeCanonicalPath(fs.realpathSync(cand));
    if (!isAuthorizedImagePath(real, allowedRoots, extraMediaDirs) || !fs.statSync(real).isFile()) {
      return trimmed;
    }
    const base =
      (docDir && !isBroadHomeOrFsRoot(docDir) && isWithinRootPlatform(real, docDir) ? docDir : null) ??
      (vaultRoot && isWithinRootPlatform(real, vaultRoot) ? vaultRoot : null) ??
      (wsRoot && isWithinRootPlatform(real, wsRoot) ? wsRoot : null);
    if (base) {
      const rel = safeRelativePosixPath(base, real);
      if (rel) return rel;
    }
  } catch {
    // Keep original ref
  }
  return trimmed;
}

function tryLoadAuthorizedCanvasCandidate(
  cand: string,
  allowedRoots: string[],
  extraDirs: string[],
  docDir: string | null,
  vaultRoot: string | null,
  wsRoot: string | null
): ResolvedCanvasResult | null {
  if (isDangerousUncOrDevicePath(cand)) return null;

  // Strict lexical `.canvas` & root authorization BEFORE any filesystem syscall
  if (path.extname(cand).toLowerCase() !== '.canvas') {
    return null;
  }
  if (!isAuthorizedImagePath(cand, allowedRoots, extraDirs)) {
    return null;
  }

  try {
    if (!fs.existsSync(cand)) return null;
    const real = normalizeCanonicalPath(fs.realpathSync(cand));
    if (isDangerousUncOrDevicePath(real)) return null;
    if (path.extname(real).toLowerCase() !== '.canvas') return null;
    if (!isAuthorizedImagePath(real, allowedRoots, extraDirs)) return null;

    const stat = fs.statSync(real);
    if (!stat.isFile()) return null;
    if (stat.size > MAX_CANVAS_BYTES) {
      return { ok: false, status: 413, error: 'Canvas file exceeds 2 MB limit' };
    }

    const etag = `W/"canvas-${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
    const rawJson = fs.readFileSync(real, 'utf8');
    const parsed = parseJsonCanvas(rawJson);
    if (!parsed.ok) {
      return { ok: false, status: 422, error: parsed.error };
    }

    const canvasDir = normalizeCanonicalPath(path.dirname(real));
    const mediaExtraDirs = [...extraDirs];
    for (const sub of MEDIA_SUBDIR_ORDER) {
      mediaExtraDirs.push(path.join(canvasDir, sub));
    }
    for (const node of parsed.canvas.nodes) {
      if (node.type === 'file' && isCanvasImageFilePath(node.file)) {
        node.resolvedMediaSrc = rewriteCanvasMediaRefForHost(
          node.file,
          canvasDir,
          docDir,
          vaultRoot,
          wsRoot,
          allowedRoots,
          mediaExtraDirs
        );
      } else if (node.type === 'group' && node.background && isCanvasImageFilePath(node.background)) {
        node.resolvedBackgroundSrc = rewriteCanvasMediaRefForHost(
          node.background,
          canvasDir,
          docDir,
          vaultRoot,
          wsRoot,
          allowedRoots,
          mediaExtraDirs
        );
      }
    }

    let displayPath = path.basename(real);
    const displayBase =
      (vaultRoot && isWithinRootPlatform(real, vaultRoot) ? vaultRoot : null) ??
      (wsRoot && isWithinRootPlatform(real, wsRoot) ? wsRoot : null) ??
      (docDir && !isBroadHomeOrFsRoot(docDir) && isWithinRootPlatform(real, docDir) ? docDir : null);
    if (displayBase) {
      const rel = safeRelativePosixPath(displayBase, real);
      if (rel) {
        displayPath = rel;
      }
    }

    return {
      ok: true,
      rawJson,
      canvas: parsed.canvas,
      etag,
      displayPath,
      resolvedFrom: real,
    };
  } catch {
    return null;
  }
}

export function resolvePreviewCanvas(
  store: DocumentStore,
  params: {
    sessionId?: string;
    docId?: string;
    docPath?: string;
    src: string;
  }
): ResolvedCanvasResult {
  const trimmed = String(params.src || '')
    .trim()
    .replace(/^<([\s\S]+)>$/, '$1')
    .trim();
  if (!trimmed) {
    return { ok: false, status: 400, error: 'Empty canvas src' };
  }

  // Strictly local-only: never fetch remote URLs as JSON Canvas
  if (/^(?:https?|data|blob):/i.test(trimmed)) {
    return { ok: false, status: 404, error: 'Canvas not found' };
  }

  let rawLocal = trimmed;
  if (/^file:\/\//i.test(rawLocal)) {
    try {
      const parsedFileUrl = new URL(rawLocal);
      if (parsedFileUrl.hostname && parsedFileUrl.hostname.toLowerCase() !== 'localhost') {
        return { ok: false, status: 404, error: 'Canvas not found' };
      }
      rawLocal = fileURLToPath(parsedFileUrl);
    } catch {
      return { ok: false, status: 404, error: 'Canvas not found' };
    }
  } else {
    rawLocal = stripUrlQueryAndHash(rawLocal);
  }

  const decodedLocal = safeDecodeUri(rawLocal);
  if (isDangerousUncOrDevicePath(rawLocal) || isDangerousUncOrDevicePath(decodedLocal)) {
    return { ok: false, status: 404, error: 'Canvas not found' };
  }

  // Must lexically end with `.canvas`
  if (path.extname(decodedLocal).toLowerCase() !== '.canvas') {
    return { ok: false, status: 404, error: 'Canvas not found' };
  }

  const ctx = store.resolveAuthorizedMediaContext({
    sessionId: params.sessionId,
    docId: params.docId,
    docPath: params.docPath,
  });

  const docDir = ctx.docFilePath ? normalizeCanonicalPath(path.dirname(ctx.docFilePath)) : null;
  const wsRoot = ctx.workspaceRoot ? normalizeCanonicalPath(ctx.workspaceRoot) : null;
  const artRoot = ctx.artifactDir ? normalizeCanonicalPath(ctx.artifactDir) : null;
  const { vaultRoot, configuredAttachmentDir } = detectObsidianVaultContext(docDir, wsRoot);

  const allowedRoots: string[] = [];
  const extraDirs: string[] = [];

  if (docDir) {
    if (isBroadHomeOrFsRoot(docDir)) {
      for (const sub of MEDIA_SUBDIR_ORDER) {
        extraDirs.push(path.join(docDir, sub));
      }
    } else {
      allowedRoots.push(docDir);
    }
  }
  if (vaultRoot && !isBroadHomeOrFsRoot(vaultRoot)) {
    allowedRoots.push(vaultRoot);
  }
  if (configuredAttachmentDir && !isBroadHomeOrFsRoot(configuredAttachmentDir)) {
    extraDirs.push(configuredAttachmentDir);
  }
  if (wsRoot && !isBroadHomeOrFsRoot(wsRoot)) {
    allowedRoots.push(wsRoot);
  }
  if (artRoot && !isBroadHomeOrFsRoot(artRoot)) {
    allowedRoots.push(artRoot);
  }

  const rawVariants = [rawLocal, decodedLocal, decodedLocal.normalize('NFC')];
  const variants: string[] = [];
  for (const rv of rawVariants) {
    if (rv && !variants.includes(rv)) {
      variants.push(rv);
    }
  }

  const candidatePaths: string[] = [];
  const seenCandSet = new Set<string>();
  const pushCandidate = (cand: string) => {
    const norm = path.normalize(cand);
    if (!seenCandSet.has(norm)) {
      seenCandSet.add(norm);
      candidatePaths.push(norm);
    }
  };

  const canvasSubdirs = ['canvas', 'canvases', 'boards', ...MEDIA_SUBDIR_ORDER];
  const pushCanvasSubdirCandidates = (baseDir: string, fileName: string) => {
    for (const sub of canvasSubdirs) {
      pushCandidate(path.join(baseDir, sub, fileName));
    }
  };

  const bareCanvasFileNames: string[] = [];

  for (const v of variants) {
    if (isDangerousUncOrDevicePath(v)) continue;
    const normalizedSlash = process.platform === 'win32' ? v : v.replace(/\\/g, '/');

    if (path.isAbsolute(normalizedSlash)) {
      pushCandidate(normalizedSlash);
      if (/^\/[^/]/.test(v) && !v.startsWith('//')) {
        const vaultRel = normalizedSlash.replace(/^[/\\]+/, '');
        if (vaultRel && !vaultRel.startsWith('..')) {
          if (vaultRoot) pushCandidate(path.resolve(vaultRoot, vaultRel));
          if (wsRoot) pushCandidate(path.resolve(wsRoot, vaultRel));
        }
      }
      continue;
    }

    const isBareFileName =
      !normalizedSlash.includes('/') &&
      !normalizedSlash.includes('\\') &&
      normalizedSlash !== '.' &&
      normalizedSlash !== '..';

    if (
      isBareFileName &&
      path.extname(normalizedSlash).toLowerCase() === '.canvas' &&
      !bareCanvasFileNames.includes(normalizedSlash)
    ) {
      bareCanvasFileNames.push(normalizedSlash);
    }

    if (docDir) {
      pushCandidate(path.resolve(docDir, normalizedSlash));
      if (isBareFileName) {
        pushCanvasSubdirCandidates(docDir, normalizedSlash);
      }

      const boundingRoot =
        (vaultRoot && isWithinRootPlatform(docDir, vaultRoot) ? vaultRoot : null) ??
        (wsRoot && isWithinRootPlatform(docDir, wsRoot) ? wsRoot : null);

      if (boundingRoot) {
        let anc = path.dirname(docDir);
        for (let depth = 0; depth < 12; depth += 1) {
          if (!anc || anc === docDir || isBroadHomeOrFsRoot(anc)) break;
          if (!isWithinRootPlatform(anc, boundingRoot)) break;
          pushCandidate(path.resolve(anc, normalizedSlash));
          if (isBareFileName) {
            pushCanvasSubdirCandidates(anc, normalizedSlash);
          }
          if (isSameFsPath(anc, boundingRoot)) break;
          const nextAnc = path.dirname(anc);
          if (!nextAnc || nextAnc === anc) break;
          anc = nextAnc;
        }
      }
    }

    if (configuredAttachmentDir) {
      pushCandidate(path.resolve(configuredAttachmentDir, normalizedSlash));
    }
    if (vaultRoot) {
      pushCandidate(path.resolve(vaultRoot, normalizedSlash));
      if (isBareFileName) {
        pushCanvasSubdirCandidates(vaultRoot, normalizedSlash);
      }
    }
    if (wsRoot) {
      pushCandidate(path.resolve(wsRoot, normalizedSlash));
      if (isBareFileName) {
        pushCanvasSubdirCandidates(wsRoot, normalizedSlash);
      }
    }
    if (artRoot) {
      pushCandidate(path.resolve(artRoot, normalizedSlash));
    }
  }

  for (const cand of candidatePaths) {
    const loaded = tryLoadAuthorizedCanvasCandidate(
      cand,
      allowedRoots,
      extraDirs,
      docDir,
      vaultRoot,
      wsRoot
    );
    if (loaded) return loaded;
  }

  // Bounded Vault/Workspace BFS fallback for Obsidian shortest-path `![[architecture.canvas]]`
  if (bareCanvasFileNames.length > 0) {
    const searchRoots: string[] = [];
    for (const r of [docDir, configuredAttachmentDir, vaultRoot, wsRoot]) {
      if (r && !isBroadHomeOrFsRoot(r) && !searchRoots.some((x) => isSameFsPath(x, r))) {
        searchRoots.push(r);
      }
    }
    for (const root of searchRoots) {
      for (const bareName of bareCanvasFileNames) {
        const matched = findBareImageInRoot(root, bareName);
        if (matched) {
          const loaded = tryLoadAuthorizedCanvasCandidate(
            matched,
            allowedRoots,
            extraDirs,
            docDir,
            vaultRoot,
            wsRoot
          );
          if (loaded) return loaded;
        }
      }
    }
  }

  return {
    ok: false,
    status: 404,
    error: `Canvas not found: ${path.basename(decodedLocal) || decodedLocal}`,
  };
}
