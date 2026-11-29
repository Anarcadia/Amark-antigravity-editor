import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface PlatformPathEnv {
  isWin32?: boolean;
  pathMod?: typeof path.posix | typeof path.win32;
  tmpDir?: string;
}

const WIN_RESERVED_CHARS_RE = /[<>:"/\\|?*\x00-\x1f]/;
const WIN_RESERVED_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Resolve a filesystem path and canonicalize Windows drive letters to uppercase (`c:\foo` -> `C:\foo`).
 */
export function normalizeCanonicalPath(rawPath: string, env: PlatformPathEnv = {}): string {
  const isWin32 = env.isWin32 ?? process.platform === 'win32';
  const pathMod = env.pathMod ?? (isWin32 ? path.win32 : path);
  const resolved = pathMod.resolve(rawPath);
  if (isWin32 && /^[a-z]:\\/.test(resolved)) {
    return resolved[0].toUpperCase() + resolved.slice(1);
  }
  return resolved;
}

/**
 * Produce a comparison key that is case-insensitive on Windows and case-preserving on POSIX.
 */
export function pathComparisonKey(rawPath: string, env: PlatformPathEnv = {}): string {
  const isWin32 = env.isWin32 ?? process.platform === 'win32';
  const canonical = normalizeCanonicalPath(rawPath, env);
  return isWin32 ? canonical.toLowerCase() : canonical;
}

export function isSameFsPath(a: string, b: string, env: PlatformPathEnv = {}): boolean {
  return pathComparisonKey(a, env) === pathComparisonKey(b, env);
}

/**
 * True iff `candidate` is `rootDir` itself or a strict descendant inside `rootDir`
 * across both POSIX (`/Users/...`) and Windows (`C:\...`, case-insensitive drive/folder names, cross-drive safe).
 */
export function isWithinRootPlatform(
  candidate: string,
  rootDir: string,
  env: PlatformPathEnv = {}
): boolean {
  const isWin32 = env.isWin32 ?? process.platform === 'win32';
  const pathMod = env.pathMod ?? (isWin32 ? path.win32 : path);
  const candNorm = isWin32
    ? normalizeCanonicalPath(candidate, { isWin32, pathMod }).toLowerCase()
    : normalizeCanonicalPath(candidate, { isWin32, pathMod });
  const rootNorm = isWin32
    ? normalizeCanonicalPath(rootDir, { isWin32, pathMod }).toLowerCase()
    : normalizeCanonicalPath(rootDir, { isWin32, pathMod });

  const rel = pathMod.relative(rootNorm, candNorm);
  return rel === '' || (!rel.startsWith('..') && !pathMod.isAbsolute(rel));
}

/**
 * Reject filesystem roots (`/` on POSIX, `C:\` / `\\server\share\` on Windows), OS temp dirs,
 * `.gemini` plugin/config internals, and `node_modules`.
 */
export function isInternalPluginOrHiddenDirPlatform(
  dirPath: string,
  env: PlatformPathEnv = {}
): boolean {
  const isWin32 = env.isWin32 ?? process.platform === 'win32';
  const pathMod = env.pathMod ?? (isWin32 ? path.win32 : path);
  const resolved = normalizeCanonicalPath(dirPath, { isWin32, pathMod });
  const parsed = pathMod.parse(resolved);
  if (parsed.root === resolved) return true;

  const tmpDir = env.tmpDir ?? os.tmpdir();
  if (tmpDir && isSameFsPath(resolved, tmpDir, { isWin32, pathMod })) {
    return true;
  }

  const slashLower = resolved.replace(/\\/g, '/').toLowerCase();
  if (slashLower.includes('/.gemini/') || slashLower.endsWith('/.gemini')) return true;
  if (slashLower.includes('/node_modules/') || slashLower.endsWith('/node_modules')) return true;
  return false;
}

/**
 * Parse `file://` URIs emitted by VS Code / Electron / Antigravity on both macOS and Windows,
 * including percent-encoded Windows drive colons (`file:///c%3A/Users/...`).
 */
export function parseHostFileUri(
  uri: string,
  converter: (u: string) => string = fileURLToPath
): string {
  const decodedDriveUri = uri.replace(
    /^file:\/\/\/([a-zA-Z])%3[aA](?=\/|$)/,
    (_, drive: string) => `file:///${drive.toUpperCase()}:`
  );
  return normalizeCanonicalPath(converter(decodedDriveUri));
}

export function toPortableFileUrl(absPath: string): string {
  return pathToFileURL(path.resolve(absPath)).href;
}

/**
 * Check whether a bare filename (no directory segments) contains characters illegal on Windows NTFS
 * or reserved Windows device names, keeping filenames portable across macOS <-> Windows sync.
 */
export function getPortableFilenameError(fileName: string): string | null {
  if (WIN_RESERVED_CHARS_RE.test(fileName)) {
    return '文件名不能包含跨平台保留字符（< > : " / \\ | ? *）';
  }
  if (/[. ]$/.test(fileName)) {
    return '文件名末尾不能以空格或句点结尾（Windows 文件系统不兼容）';
  }
  if (WIN_RESERVED_DEVICE_RE.test(fileName)) {
    return `文件名 "${fileName}" 为 Windows 系统保留设备名，请换一个名称`;
  }
  return null;
}

/**
 * Atomic file write with Windows NTFS `EPERM` / `EACCES` rename lock fallback.
 */
export function atomicWriteFileSyncCrossPlatform(target: string, data: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data, 'utf8');
  try {
    fs.renameSync(tmp, target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
      fs.copyFileSync(tmp, target);
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore temp cleanup error
      }
      return;
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}
