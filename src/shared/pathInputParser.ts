/**
 * Pure browser + Node safe parser for user input in WorkspaceHome's unified
 * "Create New File / Open Existing Document by Path" input box.
 *
 * Tolerantly recognizes and normalizes diverse copy-paste formats:
 * - Raw POSIX & Windows paths (`/Users/.../doc.md`, `C:\Users\...\doc.md`, `~/Documents/doc.md`, `../issue/doc.md`)
 * - `file://` URIs including URL-encoded CJK/spaces & Windows drive colons (`file:///c%3A/...`, `file:///Users/.../%E7%AC%94%E8%AE%B0.md`)
 * - IDE file links (`vscode://file/...`, `cursor://file/...`, `antigravity://file/...`)
 * - Obsidian links (`obsidian://open?path=...` and `obsidian://open?vault=...&file=...`)
 * - Markdown links (`[doc.md](file:///Users/.../doc.md#L112)`, `[doc](/Users/.../doc.md)`)
 * - Angle-bracket / quote / backtick wrappers (`` `/Users/.../doc.md` ``, `"/Users/.../doc.md"`, `'/Users/.../doc.md'`)
 * - POSIX terminal drag-and-drop backslash escapes (`/Users/.../长文章\ 待分发/test\ \(1\).md`)
 * - Line & column anchors (`#L112`, `#L112-L120`, `:112`, `:112:8`)
 */

export type FileInputKind = 'empty' | 'filename' | 'local_path' | 'web_url';

export interface LineAnchorInfo {
  startLine: number;
  endLine?: number;
}

export interface ObsidianVaultRef {
  vault: string;
  file: string;
}

export interface ParsedFileInput {
  raw: string;
  cleaned: string;
  kind: FileInputKind;
  wasFormattedLink: boolean;
  lineAnchor: LineAnchorInfo | null;
  obsidianVaultRef?: ObsidianVaultRef | null;
}

const ZERO_WIDTH_RE = /[\u200b-\u200d\ufeff]/g;
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const IDE_FILE_URI_RE = /^(?:vscode|vscode-insiders|cursor|windsurf|antigravity):\/\/file(\/.*)$/i;
const POSIX_SHELL_ESCAPE_RE = /\\([ ()[\]&'";!$#~,`{}])/g;

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // Fallback segment-by-segment if a literal `%` exists alongside valid `%XX` sequences
    return value.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

function looksLikePathOrUriTarget(candidate: string): boolean {
  const s = candidate.trim().replace(/^<|>$/g, '').trim();
  if (!s) return false;
  if (URI_SCHEME_RE.test(s)) return true;
  if (
    s.startsWith('/') ||
    s.startsWith('~/') ||
    s.startsWith('~\\') ||
    s.startsWith('./') ||
    s.startsWith('../') ||
    s.startsWith('.\\') ||
    s.startsWith('..\\') ||
    /^[a-zA-Z]:[\\/]/.test(s) ||
    s.startsWith('\\\\')
  ) {
    return true;
  }
  return s.includes('/') || s.includes('\\');
}

function unwrapOuterWrappers(input: string): { text: string; unwrapped: boolean } {
  let cur = input.trim();
  let unwrapped = false;

  for (let i = 0; i < 4; i++) {
    if (cur.length < 2) break;
    const first = cur[0];
    const last = cur[cur.length - 1];
    if (
      (first === '`' && last === '`') ||
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === '“' && last === '”') ||
      (first === '‘' && last === '’')
    ) {
      cur = cur.slice(1, -1).trim();
      unwrapped = true;
      continue;
    }
    if (first === '<' && last === '>') {
      const inner = cur.slice(1, -1).trim();
      if (looksLikePathOrUriTarget(inner)) {
        cur = inner;
        unwrapped = true;
        continue;
      }
    }
    break;
  }

  return { text: cur, unwrapped };
}

function parseFragmentLineAnchor(fragment: string): LineAnchorInfo | null {
  if (!fragment) return null;
  const cleaned = fragment.replace(/^#/, '').trim();
  // Match `#L112`, `#L112-L120`, `#L112-120`, `#112`
  const m = /^(?:L|line=)?(\d+)(?:-(?:L)?(\d+))?$/i.exec(cleaned);
  if (!m) return null;
  const startLine = Number.parseInt(m[1], 10);
  if (!Number.isFinite(startLine) || startLine < 1) return null;
  const endLine = m[2] ? Number.parseInt(m[2], 10) : undefined;
  return {
    startLine,
    ...(endLine && Number.isFinite(endLine) && endLine >= startLine ? { endLine } : {}),
  };
}

function stripTrailingColonLineAnchor(
  pathStr: string,
  allowBareFileWithExt: boolean
): { pathPart: string; anchor: LineAnchorInfo | null } {
  // Match trailing `:123` or `:123:45` (from rg -n, compiler errors, IDE copy path:line)
  const m = /^(.+?):(\d+)(?::(\d+))?$/.exec(pathStr);
  if (!m) return { pathPart: pathStr, anchor: null };

  const prefix = m[1];
  // Never mistake Windows drive root `C:` for a prefix, and require either a path slash or a known text extension
  if (/^[a-zA-Z]$/.test(prefix)) {
    return { pathPart: pathStr, anchor: null };
  }
  const hasSlash = prefix.includes('/') || prefix.includes('\\') || prefix.startsWith('~');
  const hasDocExt = /\.(?:md|markdown|mdx|txt)$/i.test(prefix);
  if (!hasSlash && !(allowBareFileWithExt && hasDocExt)) {
    return { pathPart: pathStr, anchor: null };
  }

  const startLine = Number.parseInt(m[2], 10);
  if (!Number.isFinite(startLine) || startLine < 1) {
    return { pathPart: pathStr, anchor: null };
  }
  return {
    pathPart: prefix,
    anchor: { startLine },
  };
}

function decodeFileUriToPath(uriWithoutHash: string): string {
  // Strip `file://`
  const rest = uriWithoutHash.slice('file://'.length);
  if (rest.startsWith('/')) {
    const decoded = safeDecodeURIComponent(rest);
    // Windows drive URI: `/C:/Users/...` or `/c:/Users/...`
    if (/^\/[a-zA-Z]:(?:\/|$)/.test(decoded)) {
      return decoded[1].toUpperCase() + decoded.slice(2);
    }
    return decoded;
  }
  if (/^localhost\//i.test(rest)) {
    const afterHost = rest.slice('localhost'.length);
    const decoded = safeDecodeURIComponent(afterHost);
    if (/^\/[a-zA-Z]:(?:\/|$)/.test(decoded)) {
      return decoded[1].toUpperCase() + decoded.slice(2);
    }
    return decoded;
  }
  // UNC share `file://server/share/doc.md` -> `\\server\share\doc.md`
  const decodedUnc = safeDecodeURIComponent(rest);
  return `//${decodedUnc}`;
}

function stripTrailingSentencePunctuation(input: string): string {
  const isPathOrUri = looksLikePathOrUriTarget(input);
  if (!isPathOrUri) return input;
  let cur = input.trim();
  // Strip trailing CJK / ASCII prose punctuation accidentally selected after a path in chat
  cur = cur.replace(/[，。、；！？,;]+$/g, '').trim();
  // Strip unbalanced trailing closing brackets/parens (e.g. `（见 /Users/.../doc.md）` copied without `（`)
  const pairs: Array<[string, string]> = [
    ['（', '）'],
    ['(', ')'],
    ['【', '】'],
    ['[', ']'],
    ['《', '》'],
  ];
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (const [openCh, closeCh] of pairs) {
      if (cur.endsWith(closeCh)) {
        const openCount = cur.split(openCh).length - 1;
        const closeCount = cur.split(closeCh).length - 1;
        if (closeCount > openCount) {
          cur = cur.slice(0, -closeCh.length).trim();
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return cur;
}

export function parseUserFileInput(rawInput: string): ParsedFileInput {
  const raw = String(rawInput ?? '');
  // Take first non-empty line if multiline clipboard text was pasted, strip zero-width chars
  const firstLine =
    raw
      .replace(ZERO_WIDTH_RE, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';

  if (!firstLine) {
    return {
      raw,
      cleaned: '',
      kind: 'empty',
      wasFormattedLink: false,
      lineAnchor: null,
      obsidianVaultRef: null,
    };
  }

  let wasFormattedLink = false;
  let lineAnchor: LineAnchorInfo | null = null;
  let obsidianVaultRef: ObsidianVaultRef | null = null;

  const firstUnwrap = unwrapOuterWrappers(stripTrailingSentencePunctuation(firstLine));
  let cur = firstUnwrap.text;

  // 1. Unwrap Markdown link `[label](target)` ONLY if `target` looks like a URI or path
  //    (protects filenames like `[p站]作品(番外).md` or `[tag](draft)` from false unwrapping)
  const mdLinkMatch = /^\[[^\]]*\]\(\s*(.+?)\s*\)$/.exec(cur);
  if (mdLinkMatch) {
    let targetCandidate = mdLinkMatch[1].trim();
    // Optional Markdown link title `[label](/path/doc.md "Title")`
    const titleStrip = /^(.+?)\s+(?:"[^"]*"|'[^']*')$/.exec(targetCandidate);
    if (titleStrip && looksLikePathOrUriTarget(titleStrip[1])) {
      targetCandidate = titleStrip[1].trim();
    }
    const innerUnwrapped = unwrapOuterWrappers(targetCandidate).text;
    if (looksLikePathOrUriTarget(innerUnwrapped)) {
      cur = innerUnwrapped;
      wasFormattedLink = true;
    }
  }

  // Re-unwrap quotes/angle brackets in case input was `"[label](file:///...)"` or `<file:///...>`
  const secondUnwrap = unwrapOuterWrappers(cur);
  cur = secondUnwrap.text;

  if (!cur) {
    return {
      raw,
      cleaned: '',
      kind: 'empty',
      wasFormattedLink,
      lineAnchor: null,
      obsidianVaultRef: null,
    };
  }

  // 2. Check remote HTTP/HTTPS URLs early
  if (/^https?:\/\//i.test(cur)) {
    return {
      raw,
      cleaned: cur.normalize('NFC'),
      kind: 'web_url',
      wasFormattedLink: true,
      lineAnchor: null,
      obsidianVaultRef: null,
    };
  }

  // 3. Obsidian URI (`obsidian://open?path=...` or `obsidian://open?vault=...&file=...`)
  if (/^obsidian:\/\//i.test(cur)) {
    wasFormattedLink = true;
    const qIdx = cur.indexOf('?');
    if (qIdx !== -1) {
      const hashIdx = cur.indexOf('#', qIdx);
      const queryRaw = hashIdx === -1 ? cur.slice(qIdx + 1) : cur.slice(qIdx + 1, hashIdx);
      const hashRaw = hashIdx === -1 ? '' : cur.slice(hashIdx + 1);
      if (hashRaw) {
        lineAnchor = parseFragmentLineAnchor(hashRaw);
      }
      const params = new URLSearchParams(queryRaw);
      const pathParam = params.get('path');
      const vaultParam = params.get('vault');
      const fileParam = params.get('file');
      if (pathParam) {
        cur = safeDecodeURIComponent(pathParam).trim();
      } else if (vaultParam && fileParam) {
        obsidianVaultRef = {
          vault: safeDecodeURIComponent(vaultParam).trim().normalize('NFC'),
          file: safeDecodeURIComponent(fileParam).trim().normalize('NFC'),
        };
        return {
          raw,
          cleaned: `${obsidianVaultRef.vault}/${obsidianVaultRef.file}`,
          kind: 'local_path',
          wasFormattedLink: true,
          lineAnchor,
          obsidianVaultRef,
        };
      } else {
        return {
          raw,
          cleaned: cur.normalize('NFC'),
          kind: 'web_url',
          wasFormattedLink: true,
          lineAnchor: null,
          obsidianVaultRef: null,
        };
      }
    } else {
      return {
        raw,
        cleaned: cur.normalize('NFC'),
        kind: 'web_url',
        wasFormattedLink: true,
        lineAnchor: null,
        obsidianVaultRef: null,
      };
    }
  }

  // 4. IDE file URIs (`vscode://file/...`, `cursor://file/...`, `antigravity://file/...`)
  const ideMatch = IDE_FILE_URI_RE.exec(cur);
  if (ideMatch) {
    wasFormattedLink = true;
    const rawRest = ideMatch[1];
    const hashIdx = rawRest.indexOf('#');
    const pathPartRaw = hashIdx === -1 ? rawRest : rawRest.slice(0, hashIdx);
    if (hashIdx !== -1) {
      lineAnchor = parseFragmentLineAnchor(rawRest.slice(hashIdx + 1)) ?? lineAnchor;
    }
    let decoded = safeDecodeURIComponent(pathPartRaw);
    if (/^\/[a-zA-Z]:(?:\/|$)/.test(decoded)) {
      decoded = decoded[1].toUpperCase() + decoded.slice(2);
    }
    const colonStripped = stripTrailingColonLineAnchor(decoded, true);
    cur = colonStripped.pathPart;
    lineAnchor = colonStripped.anchor ?? lineAnchor;
  } else if (/^file:\/\//i.test(cur)) {
    // 5. Standard `file://` URI
    wasFormattedLink = true;
    const hashIdx = cur.indexOf('#');
    const uriWithoutHash = hashIdx === -1 ? cur : cur.slice(0, hashIdx);
    if (hashIdx !== -1) {
      lineAnchor = parseFragmentLineAnchor(cur.slice(hashIdx + 1)) ?? lineAnchor;
    }
    const decoded = decodeFileUriToPath(uriWithoutHash);
    const colonStripped = stripTrailingColonLineAnchor(decoded, true);
    cur = colonStripped.pathPart;
    lineAnchor = colonStripped.anchor ?? lineAnchor;
  } else if (URI_SCHEME_RE.test(cur)) {
    // Unknown non-file URI scheme (e.g. `notion://...`, `feishu://...`)
    return {
      raw,
      cleaned: cur.normalize('NFC'),
      kind: 'web_url',
      wasFormattedLink: true,
      lineAnchor: null,
      obsidianVaultRef: null,
    };
  } else {
    // 6. Plain path or filename
    cur = stripTrailingSentencePunctuation(cur);
    // Unescape POSIX shell backslash sequences (`\ `, `\(`, `\)`, etc.) on any non-Windows slash path
    const isWinDriveOrUnc = /^[a-zA-Z]:\\/.test(cur) || cur.startsWith('\\\\');
    if (!isWinDriveOrUnc && (cur.includes('/') || cur.startsWith('~'))) {
      const unescaped = cur.replace(POSIX_SHELL_ESCAPE_RE, '$1');
      if (unescaped !== cur) {
        cur = unescaped;
      }
    }

    // Extract `#L112` / `#L112-L120` anchor at the end if present
    const hashAnchorMatch = /^(.+?)#(L?\d+(?:-L?\d+)?)$/i.exec(cur);
    if (hashAnchorMatch) {
      const parsedAnchor = parseFragmentLineAnchor(hashAnchorMatch[2]);
      if (parsedAnchor) {
        cur = hashAnchorMatch[1];
        lineAnchor = parsedAnchor;
      }
    }

    // Extract `:112` / `:112:8` anchor at the end if present
    const colonStripped = stripTrailingColonLineAnchor(cur, true);
    if (colonStripped.anchor) {
      cur = colonStripped.pathPart;
      lineAnchor = lineAnchor ?? colonStripped.anchor;
    }
  }

  const cleaned = cur.trim().normalize('NFC');
  if (!cleaned) {
    return {
      raw,
      cleaned: '',
      kind: 'empty',
      wasFormattedLink,
      lineAnchor: null,
      obsidianVaultRef: null,
    };
  }

  const isPathLike =
    wasFormattedLink ||
    cleaned === '~' ||
    cleaned.startsWith('/') ||
    cleaned.startsWith('~/') ||
    cleaned.startsWith('~\\') ||
    cleaned.startsWith('./') ||
    cleaned.startsWith('../') ||
    cleaned.startsWith('.\\') ||
    cleaned.startsWith('..\\') ||
    /^[a-zA-Z]:(?:[\\/]|$)/.test(cleaned) ||
    cleaned.startsWith('\\\\') ||
    cleaned.includes('/') ||
    cleaned.includes('\\');

  return {
    raw,
    cleaned,
    kind: isPathLike ? 'local_path' : 'filename',
    wasFormattedLink,
    lineAnchor,
    obsidianVaultRef: null,
  };
}

/**
 * Quick heuristic on the frontend to tell whether pasted or typed text
 * looks like an explicit path / link (skipping typing debounce on paste).
 */
export function isLikelyAddressInput(rawInput: string): boolean {
  const parsed = parseUserFileInput(rawInput);
  return parsed.kind === 'local_path' || parsed.kind === 'web_url';
}
