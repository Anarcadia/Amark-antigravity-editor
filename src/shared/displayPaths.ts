/**
 * Pure browser + Node safe path display & keyboard shortcut helpers
 * for macOS + Windows Antigravity dual-platform parity.
 */

const WIN_DRIVE_PREFIX_RE = /^[a-zA-Z]:\//;

export function toPosixSlashes(rawPath: string): string {
  return String(rawPath || '').normalize('NFC').replace(/\\/g, '/');
}

function stripTrailingSlash(posixPath: string): string {
  if (posixPath === '/' || /^[a-zA-Z]:\/$/.test(posixPath)) {
    return posixPath;
  }
  return posixPath.replace(/\/+$/, '');
}

function foldForComparison(posixPath: string): string {
  return WIN_DRIVE_PREFIX_RE.test(posixPath) || posixPath.startsWith('//')
    ? posixPath.toLowerCase()
    : posixPath;
}

/**
 * Produce a canonical, cross-platform comparison key for a file or directory path
 * (POSIX slashes, NFC normalization, stripped trailing slash, case-folded Windows drive/UNC paths).
 */
export function normalizeDisplayPathKey(rawPath: string | null | undefined): string {
  if (!rawPath) return '';
  return foldForComparison(stripTrailingSlash(toPosixSlashes(rawPath)));
}

/**
 * Format the trailing `segments` of any POSIX or Windows path using clean `/` separators.
 * Example: `C:\Users\bao\Documents\Notes\ch1.md` -> `Notes/ch1.md`
 */
export function formatShortPathTail(filePath: string, segments = 2): string {
  const cleaned = stripTrailingSlash(toPosixSlashes(filePath));
  const parts = cleaned.split('/').filter((part) => part.length > 0);
  if (parts.length === 0) return cleaned;
  return parts.slice(-segments).join('/');
}

/**
 * Format `filePath` relative to `workspaceRoot` across both POSIX and Windows paths
 * (handling backslashes, NFC normalization, and case-insensitive Windows drive letters).
 */
export function formatWorkspaceRelativePath(filePath: string, workspaceRoot: string): string {
  const normFile = toPosixSlashes(filePath);
  const normRoot = stripTrailingSlash(toPosixSlashes(workspaceRoot));
  if (!normRoot) {
    return formatShortPathTail(filePath, 2);
  }

  const prefix = normRoot.endsWith('/') ? normRoot : `${normRoot}/`;
  const foldedFile = foldForComparison(normFile);
  const foldedPrefix = foldForComparison(prefix);

  if (foldedFile.startsWith(foldedPrefix) && normFile.length > prefix.length) {
    return normFile.slice(prefix.length);
  }
  return formatShortPathTail(filePath, 2);
}

/**
 * Compare two file paths from snapshot state across POSIX / Windows slash & drive-case variants.
 */
export function isSameDisplayPath(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  if (!a || !b) return false;
  const na = stripTrailingSlash(toPosixSlashes(a));
  const nb = stripTrailingSlash(toPosixSlashes(b));
  return foldForComparison(na) === foldForComparison(nb);
}

export function detectWindowsClient(userAgent?: string, platform?: string): boolean {
  const p =
    platform ??
    (typeof navigator !== 'undefined' ? navigator.platform || '' : '');
  const ua =
    userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  // Use `^win` so POSIX `'darwin'` is never misclassified as Windows!
  return /^win/i.test(p) || /\bwindows\b/i.test(ua);
}

export interface ShortcutLabels {
  save: string;
  cjkFormat: string;
  tocOutline: string;
}

export function getShortcutLabels(isWindows = detectWindowsClient()): ShortcutLabels {
  return isWindows
    ? { save: 'Ctrl+S', cjkFormat: 'Alt+Shift+F', tocOutline: 'Ctrl+Shift+O' }
    : { save: '⌘S', cjkFormat: '⌥⇧F', tocOutline: '⌘⇧O' };
}
