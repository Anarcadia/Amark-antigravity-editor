import { findFencedCodeRegions } from './vmarkCjk/cjkFormatter/fencedCode.js';
import { scanInlineCode } from './vmarkCjk/cjkFormatter/inlineSpanScanners.js';
import { createRegionLookup } from './vmarkCjk/cjkFormatter/protectedRegionSearch.js';
import type { ProtectedRegion } from './vmarkCjk/cjkFormatter/types.js';

export type RawPassthroughKind =
  | 'math_block'
  | 'math_inline'
  | 'footnote_def'
  | 'footnote_ref'
  | 'ref_def'
  | 'ref_link'
  | 'obsidian_embed'
  | 'html_comment'
  | 'html_block'
  | 'html_inline';

interface ReplacementSpan {
  start: number;
  end: number;
  isBlock: boolean;
  kind: RawPassthroughKind;
}

export function encodeUtf8Base64(text: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(text, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function decodeUtf8Base64(b64: string): string {
  if (!b64) return '';
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(b64, 'base64').toString('utf8');
    }
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return '';
  }
}

function overlapsAny(spans: ReplacementSpan[], start: number, end: number): boolean {
  for (const s of spans) {
    if (start < s.end && end > s.start) return true;
  }
  return false;
}

function isSimpleNativeInlineHtmlTag(tagSnippet: string): boolean {
  return /^<\/?(?:br|strong|b|em|i|s|del|code|ruby|rb|rt|rp)\s*\/?>$/i.test(tagSnippet.trim());
}

function isSimpleStandardImgTag(tagSnippet: string): boolean {
  const trimmed = tagSnippet.trim();
  if (!/^<img\b[^>]*\/?>$/i.test(trimmed)) return false;
  // Allow TipTap's native MarkdownImage to handle simple `<img src="..." alt="..." title="...">`;
  // if custom layout attributes (`style=`, `width=`, `height=`, `class=`, `align=`) are present,
  // preserve the exact HTML tag via passthrough capsule (which still renders the live image visually!).
  return !/\b(?:style|width|height|align|class|id)\s*=/i.test(trimmed);
}

/**
 * Checks whether all `<ruby>` / `</ruby>` tags outside code spans are balanced.
 */
function hasBalancedRubyTags(text: string, isCodeOffset: (pos: number) => boolean): boolean {
  let depth = 0;
  for (const m of text.matchAll(/<\/?ruby\b[^>]*>/gi)) {
    if (m.index === undefined || isCodeOffset(m.index)) continue;
    if (/^<ruby\b/i.test(m[0])) {
      depth += 1;
    } else {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * Wraps Markdown constructs that TipTap/Turndown lacks native lossless schema support for
 * (LaTeX math, footnotes, HTML comments, custom HTML blocks/tags, reference links, Obsidian `![[embeds]]`)
 * into base64-backed HTML passthrough tokens BEFORE `remark` parses the Markdown body.
 *
 * Fenced code blocks and inline code spans are strictly excluded so code is never touched.
 */
export function encodeMarkdownPassthroughTokens(lfBody: string): string {
  if (!lfBody) return lfBody;

  // 1. Identify fenced code blocks & inline code spans so we NEVER touch anything inside code
  const codeRegions: ProtectedRegion[] = [...findFencedCodeRegions(lfBody)];
  const inFence = createRegionLookup(codeRegions);
  for (const ic of scanInlineCode(lfBody)) {
    if (!inFence(ic.start)) {
      codeRegions.push({ start: ic.start, end: ic.end, type: 'inline_code' });
    }
  }
  codeRegions.sort((a, b) => a.start - b.start);

  const isInsideCode = (start: number, end: number): boolean => {
    for (const r of codeRegions) {
      if (r.end <= start) continue;
      if (r.start >= end) break;
      if (start < r.end && end > r.start) return true;
    }
    return false;
  };

  const rubyBalanced = hasBalancedRubyTags(lfBody, (pos) => isInsideCode(pos, pos + 1));
  const spans: ReplacementSpan[] = [];

  const tryAddSpan = (start: number, end: number, isBlock: boolean, kind: RawPassthroughKind) => {
    if (start >= end) return;
    if (isInsideCode(start, end)) return;
    if (overlapsAny(spans, start, end)) return;
    spans.push({ start, end, isBlock, kind });
  };

  // 2. HTML comments `<!-- ... -->` (block if standalone on line(s), inline otherwise)
  for (const m of lfBody.matchAll(/<!--[\s\S]*?-->/g)) {
    if (m.index === undefined) continue;
    const start = m.index;
    const end = start + m[0].length;
    const lineStart = lfBody.lastIndexOf('\n', start - 1) + 1;
    const nextNl = lfBody.indexOf('\n', end);
    const lineEnd = nextNl === -1 ? lfBody.length : nextNl;
    const beforeOnLine = lfBody.slice(lineStart, start).trim();
    const afterOnLine = lfBody.slice(end, lineEnd).trim();
    const isStandaloneLine = !beforeOnLine && !afterOnLine;
    tryAddSpan(start, end, isStandaloneLine || m[0].includes('\n'), 'html_comment');
  }

  // 3. Paired HTML block containers (`<details>...</details>`, `<figure>...</figure>`, `<div ...>...</div>`, `<a ...><img .../></a>`, etc.)
  const pairedBlockHtmlRe =
    /<(details|figure|div|section|aside|iframe|video|audio|svg|center|callout|blockquote)\b[^>]*>[\s\S]*?<\/\1>/gi;
  for (const m of lfBody.matchAll(pairedBlockHtmlRe)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, true, 'html_block');
  }

  // Linked HTML image `<a ...><img .../></a>` (common in Clippings!)
  for (const m of lfBody.matchAll(/<a\b[^>]*>\s*<img\b[^>]*\/?>\s*<\/a>/gi)) {
    if (m.index === undefined) continue;
    const start = m.index;
    const end = start + m[0].length;
    const lineStart = lfBody.lastIndexOf('\n', start - 1) + 1;
    const nextNl = lfBody.indexOf('\n', end);
    const lineEnd = nextNl === -1 ? lfBody.length : nextNl;
    const isStandalone = !lfBody.slice(lineStart, start).trim() && !lfBody.slice(end, lineEnd).trim();
    tryAddSpan(start, end, isStandalone, isStandalone ? 'html_block' : 'html_inline');
  }

  // 4. Display Math `$$...$$`
  for (const m of lfBody.matchAll(/\$\$[\s\S]*?\$\$/g)) {
    if (m.index === undefined) continue;
    const start = m.index;
    const end = start + m[0].length;
    const lineStart = lfBody.lastIndexOf('\n', start - 1) + 1;
    const nextNl = lfBody.indexOf('\n', end);
    const lineEnd = nextNl === -1 ? lfBody.length : nextNl;
    const isStandalone =
      m[0].includes('\n') ||
      (!lfBody.slice(lineStart, start).trim() && !lfBody.slice(end, lineEnd).trim());
    tryAddSpan(start, end, isStandalone, isStandalone ? 'math_block' : 'math_inline');
  }

  // 5. Footnote definitions `[^id]: ...` (including indented multi-line continuations)
  const fnDefRe = /^[ \t]{0,3}\[\^[^\]\s]+\]:[ \t]*[^\n]*(?:\n(?:[ \t]{2,}[^\n]*|[ \t]*))*/gm;
  for (const m of lfBody.matchAll(fnDefRe)) {
    if (m.index === undefined) continue;
    const rawTrimmedEnd = m[0].replace(/\n+$/, '');
    tryAddSpan(m.index, m.index + rawTrimmedEnd.length, true, 'footnote_def');
  }

  // 6. Reference-style link definitions `^[id]: url ...`
  const refDefRe = /^[ \t]{0,3}\[[^\^\]\r\n]+\]:[ \t]+\S+[^\n]*/gm;
  for (const m of lfBody.matchAll(refDefRe)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, true, 'ref_def');
  }

  // 7. Obsidian wikilink embeds `![[target]]` / `![[target|width]]`
  for (const m of lfBody.matchAll(/!\[\[[^\r\n\]]+\]\]/g)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, false, 'obsidian_embed');
  }

  // 8. Inline footnote references `[^id]` (not followed by `:`)
  for (const m of lfBody.matchAll(/\[\^[^\]\s]+\](?!:)/g)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, false, 'footnote_ref');
  }

  // 9. Reference-style inline links `[text][ref]` or `[text][]`
  for (const m of lfBody.matchAll(/(?<!!)\[[^\[\]\r\n]+\]\[[^\[\]\r\n]*\]/g)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, false, 'ref_link');
  }

  // 10. Inline Math `$...$` (satisfying micromark symmetric-padding rule so `$100 and $200` is NOT treated as math!)
  for (const m of lfBody.matchAll(/(?<![\\$])\$(?!\$)([^$\n]+)\$(?!\$)/g)) {
    if (m.index === undefined) continue;
    const content = m[1];
    const paddedLeft = /^[ \t]/.test(content);
    const paddedRight = /[ \t]$/.test(content);
    if (paddedLeft !== paddedRight) continue;
    if (paddedLeft && content.trim() === '') continue;
    if (content.endsWith('\\')) continue;
    // Extra currency guard: `$100` followed immediately by digit after closing `$` is not math
    const afterChar = lfBody[m.index + m[0].length] ?? '';
    if (/^[0-9]/.test(afterChar)) continue;
    tryAddSpan(m.index, m.index + m[0].length, false, 'math_inline');
  }

  // 11. Paired inline non-TipTap HTML elements (`<kbd>...</kbd>`, `<mark>...</mark>`, `<sup>...</sup>`, `<sub>...</sub>`, `<u>...</u>`, `<span ...>...</span>`)
  const pairedInlineHtmlRe = /<(kbd|mark|sup|sub|u|ins|abbr|cite|q|samp|var|span)\b[^>]*>[^\n]*?<\/\1>/gi;
  for (const m of lfBody.matchAll(pairedInlineHtmlRe)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, false, 'html_inline');
  }

  // 12. Remaining raw HTML tags (e.g. `<img ... style="...">`, `<hr class="...">`, or unbalanced `<ruby>`/`<rt>` tags)
  for (const m of lfBody.matchAll(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^>\n]*)?\s*\/?>/g)) {
    if (m.index === undefined) continue;
    const snippet = m[0];
    if (isSimpleStandardImgTag(snippet)) continue;
    if (isSimpleNativeInlineHtmlTag(snippet)) {
      if (!rubyBalanced && /^<\/?(?:ruby|rb|rt|rp)\b/i.test(snippet.trim())) {
        tryAddSpan(m.index, m.index + snippet.length, false, 'html_inline');
      }
      continue;
    }
    // Skip standard `<a href="...">` / `</a>` when balanced on the same line without custom non-href/title attributes
    if (/^<\/a\s*>$/i.test(snippet.trim())) continue;
    if (
      /^<a\s+href=(?:"[^"]*"|'[^']*')(?:\s+title=(?:"[^"]*"|'[^']*'))?\s*>$/i.test(
        snippet.trim()
      )
    ) {
      continue;
    }

    const start = m.index;
    const end = start + snippet.length;
    const lineStart = lfBody.lastIndexOf('\n', start - 1) + 1;
    const nextNl = lfBody.indexOf('\n', end);
    const lineEnd = nextNl === -1 ? lfBody.length : nextNl;
    const isStandaloneImgOrBlock =
      /^<img\b/i.test(snippet) &&
      !lfBody.slice(lineStart, start).trim() &&
      !lfBody.slice(end, lineEnd).trim();
    tryAddSpan(
      start,
      end,
      isStandaloneImgOrBlock,
      isStandaloneImgOrBlock ? 'html_block' : 'html_inline'
    );
  }

  if (spans.length === 0) return lfBody;

  spans.sort((a, b) => a.start - b.start);

  let out = '';
  let cursor = 0;
  for (const s of spans) {
    out += lfBody.slice(cursor, s.start);
    const rawSlice = lfBody.slice(s.start, s.end);
    const b64 = encodeUtf8Base64(rawSlice);
    if (s.isBlock) {
      const needLeadingBreak = out.length > 0 && !out.endsWith('\n\n');
      const lead = !out.length ? '' : out.endsWith('\n') ? (needLeadingBreak ? '\n' : '') : '\n\n';
      const nextSlice = lfBody.slice(s.end, s.end + 2);
      const trail = nextSlice.startsWith('\n\n') ? '' : nextSlice.startsWith('\n') ? '\n' : '\n\n';
      out += `${lead}<div data-amark-raw-block="${b64}" data-amark-raw-kind="${s.kind}">✦</div>${trail}`;
    } else {
      out += `<span data-amark-raw-inline="${b64}" data-amark-raw-kind="${s.kind}">✦</span>`;
    }
    cursor = s.end;
  }
  out += lfBody.slice(cursor);
  return out;
}
