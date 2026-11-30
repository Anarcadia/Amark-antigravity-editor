import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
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
  | 'html_inline'
  | 'escaped_char';

interface OffsetRange {
  start: number;
  end: number;
}

interface ReplacementSpan {
  start: number;
  end: number;
  isBlock: boolean;
  kind: RawPassthroughKind;
}

interface AstNode {
  type: string;
  children?: AstNode[];
  position?: {
    start?: { offset?: number; line?: number; column?: number };
    end?: { offset?: number; line?: number; column?: number };
  };
}

const astScanner = unified().use(remarkParse).use(remarkGfm);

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

function overlapsRangeList(ranges: OffsetRange[], start: number, end: number): boolean {
  for (const r of ranges) {
    if (r.end <= start) continue;
    if (r.start >= end) break;
    if (start < r.end && end > r.start) return true;
  }
  return false;
}

/**
 * True iff `[start, end)` partially straddles (crosses one boundary without containing or being contained by)
 * any inline formatting/link span — preventing false `$...$` matches like `**价格$5**，另一个$`.
 */
function partiallyStraddlesPhrasingSpan(
  phrasingRanges: OffsetRange[],
  start: number,
  end: number
): boolean {
  for (const r of phrasingRanges) {
    if (r.end <= start || r.start >= end) continue;
    const spanInsideNode = start >= r.start && end <= r.end;
    const nodeInsideSpan = r.start >= start && r.end <= end;
    if (!spanInsideNode && !nodeInsideSpan) return true;
  }
  return false;
}

function isSimpleNativeInlineHtmlTag(tagSnippet: string): boolean {
  return /^<\/?(?:br|strong|b|em|i|s|del|code|ruby|rb|rt|rp)\s*\/?>$/i.test(tagSnippet.trim());
}

function isSimpleStandardImgTag(tagSnippet: string): boolean {
  const trimmed = tagSnippet.trim();
  if (!/^<img\b[^>]*\/?>$/i.test(trimmed)) return false;
  return !/\b(?:style|width|height|align|class|id)\s*=/i.test(trimmed);
}

function hasBalancedRubyTags(text: string, isExcluded: (s: number, e: number) => boolean): boolean {
  let depth = 0;
  for (const m of text.matchAll(/<\/?ruby\b[^>]*>/gi)) {
    if (m.index === undefined || isExcluded(m.index, m.index + m[0].length)) continue;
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
 * Balanced tag-depth scanner for paired HTML block containers (`<div><div>...</div>外层</div>`)
 * so nested same-name tags are never truncated at the first inner closing tag (`P0-3`).
 */
const BLOCK_HTML_TAG_NAMES = new Set([
  'details',
  'figure',
  'div',
  'section',
  'aside',
  'iframe',
  'video',
  'audio',
  'svg',
  'center',
  'callout',
]);

function scanBalancedHtmlBlocks(
  text: string,
  isExcluded: (s: number, e: number) => boolean
): OffsetRange[] {
  const results: OffsetRange[] = [];
  const openTagRe =
    /<(details|figure|div|section|aside|iframe|video|audio|svg|center|callout)\b[^>]*>/gi;

  let searchFrom = 0;
  while (searchFrom < text.length) {
    openTagRe.lastIndex = searchFrom;
    const openMatch = openTagRe.exec(text);
    if (!openMatch || openMatch.index === undefined) break;

    const start = openMatch.index;
    const openEnd = start + openMatch[0].length;
    if (isExcluded(start, openEnd)) {
      searchFrom = openEnd;
      continue;
    }
    // Self-closing `<svg ... />`
    if (/\/\s*>$/.test(openMatch[0])) {
      results.push({ start, end: openEnd });
      searchFrom = openEnd;
      continue;
    }

    const tagName = openMatch[1].toLowerCase();
    if (!BLOCK_HTML_TAG_NAMES.has(tagName)) {
      searchFrom = openEnd;
      continue;
    }

    const pairRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, 'gi');
    pairRe.lastIndex = openEnd;
    let depth = 1;
    let matchedEnd = -1;

    while (depth > 0) {
      const next = pairRe.exec(text);
      if (!next || next.index === undefined) break;
      const nStart = next.index;
      const nEnd = nStart + next[0].length;
      if (isExcluded(nStart, nEnd)) continue;
      if (next[1] === '/') {
        depth -= 1;
        if (depth === 0) {
          matchedEnd = nEnd;
          break;
        }
      } else if (!/\/\s*>$/.test(next[0])) {
        depth += 1;
      }
    }

    if (matchedEnd !== -1) {
      results.push({ start, end: matchedEnd });
      searchFrom = matchedEnd;
    } else {
      // Unbalanced outer tag: do NOT swallow lines blindly; let individual tag fallback handle it
      searchFrom = openEnd;
    }
  }

  return results;
}

export function encodeMarkdownPassthroughTokens(lfBody: string): string {
  if (!lfBody) return lfBody;

  // 1. Build exact AST-informed exclusion & structural maps (`P0-1`, `P0-2`, `P0-4`, `P1-6`, `P1-7`)
  const excludedCodeAndUrlRanges: OffsetRange[] = [];
  const phrasingSpanRanges: OffsetRange[] = [];
  const topLevelContainers: Array<OffsetRange & { type: string }> = [];
  const commonMarkDefinitions: OffsetRange[] = [];

  for (const fc of findFencedCodeRegions(lfBody)) {
    excludedCodeAndUrlRanges.push({ start: fc.start, end: fc.end });
  }
  const inFence = createRegionLookup(
    excludedCodeAndUrlRanges.map((r) => ({ ...r, type: 'fenced_code' as ProtectedRegion['type'] }))
  );
  for (const ic of scanInlineCode(lfBody)) {
    if (!inFence(ic.start)) {
      excludedCodeAndUrlRanges.push({ start: ic.start, end: ic.end });
    }
  }

  try {
    const ast = astScanner.parse(lfBody) as AstNode;
    const walkAst = (node: AstNode, isTopLevel = false) => {
      const sOff = node.position?.start?.offset;
      const eOff = node.position?.end?.offset;
      if (typeof sOff === 'number' && typeof eOff === 'number' && eOff > sOff) {
        if (isTopLevel && (node.type === 'blockquote' || node.type === 'list')) {
          topLevelContainers.push({ start: sOff, end: eOff, type: node.type });
        }
        // Indented 4-space code blocks (`P0-2`), fenced code, inlineCode, and full `image` syntax (`![$x$](a.png)`, `P0-4`)
        if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'image') {
          excludedCodeAndUrlRanges.push({ start: sOff, end: eOff });
          return;
        }
        // Genuine CommonMark link reference definitions `[ref]: https://...` (`P1-6`)
        if (node.type === 'definition') {
          commonMarkDefinitions.push({ start: sOff, end: eOff });
          return;
        }
        // Exclude link destination `(url "title")` while still allowing passthrough inside `[link text]` (`P0-4`)
        if (node.type === 'link') {
          phrasingSpanRanges.push({ start: sOff, end: eOff });
          const rawLink = lfBody.slice(sOff, eOff);
          if (rawLink.startsWith('[')) {
            const lastChild = node.children?.[node.children.length - 1];
            const childEnd = lastChild?.position?.end?.offset;
            const destSearchStart = typeof childEnd === 'number' ? childEnd : sOff + 1;
            const closeBracketIdx = lfBody.indexOf('](', destSearchStart);
            if (closeBracketIdx !== -1 && closeBracketIdx < eOff) {
              // Exclude `](url "title")` including `](` so `]` is never split from `(`!
              excludedCodeAndUrlRanges.push({ start: closeBracketIdx, end: eOff });
            }
          } else {
            // Autolink `<https://...>` or bare URL `https://a.com/[^1]` -> exclude entire autolink!
            excludedCodeAndUrlRanges.push({ start: sOff, end: eOff });
          }
        } else if (
          node.type === 'strong' ||
          node.type === 'emphasis' ||
          node.type === 'delete'
        ) {
          phrasingSpanRanges.push({ start: sOff, end: eOff });
        }
      }
      for (const child of node.children ?? []) {
        walkAst(child, false);
      }
    };
    for (const topChild of ast.children ?? []) {
      walkAst(topChild, true);
    }
  } catch {
    // Fallback to fence/inline-code exclusions if AST parse fails
  }

  excludedCodeAndUrlRanges.sort((a, b) => a.start - b.start);
  topLevelContainers.sort((a, b) => a.start - b.start);

  const isExcluded = (start: number, end: number): boolean =>
    overlapsRangeList(excludedCodeAndUrlRanges, start, end);

  const findEnclosingContainer = (start: number, end: number): OffsetRange | null => {
    for (const c of topLevelContainers) {
      if (c.end <= start) continue;
      if (c.start >= end) break;
      if (start >= c.start && end <= c.end) return c;
    }
    return null;
  };

  const rubyBalanced = hasBalancedRubyTags(lfBody, isExcluded);
  const spans: ReplacementSpan[] = [];

  /**
   * Safe span registration (`P0-1`):
   * - A block capsule (`<div data-amark-raw-block>`) is ONLY emitted at top level (never inside a `blockquote` or `list`!).
   * - If a single-line block candidate sits inside a `blockquote` or `list` (e.g. `- a\n  <!-- c -->` or `> <div>x</div>`),
   *   downgrade it to an inline capsule (`<span data-amark-raw-inline>`) so container indentation/`>` prefixes stay intact!
   * - If a multi-line block candidate sits inside a `blockquote` or `list` (e.g. `> $$\n> a+b\n> $$`),
   *   promote protection to the enclosing top-level `blockquote`/`list` so neither container nor formula is ever torn apart!
   */
  const tryAddSpan = (start: number, end: number, wantBlock: boolean, kind: RawPassthroughKind) => {
    if (start >= end) return;
    if (isExcluded(start, end)) return;

    if (wantBlock) {
      const container = findEnclosingContainer(start, end);
      if (container) {
        const rawCandidate = lfBody.slice(start, end);
        if (!rawCandidate.includes('\n')) {
          if (!overlapsAny(spans, start, end)) {
            spans.push({
              start,
              end,
              isBlock: false,
              kind: kind === 'math_block' ? 'math_inline' : kind === 'html_block' ? 'html_inline' : kind,
            });
          }
          return;
        }
        // Multi-line block construct inside blockquote/list -> encapsulate enclosing top-level container intact!
        if (!overlapsAny(spans, container.start, container.end)) {
          // Remove any inner spans already collected inside `container` before adding container span
          for (let i = spans.length - 1; i >= 0; i -= 1) {
            if (spans[i].start >= container.start && spans[i].end <= container.end) {
              spans.splice(i, 1);
            }
          }
          spans.push({
            start: container.start,
            end: container.end,
            isBlock: true,
            kind: 'html_block',
          });
        }
        return;
      }
    }

    if (overlapsAny(spans, start, end)) return;
    spans.push({ start, end, isBlock: wantBlock, kind });
  };

  // 2. HTML comments `<!-- ... -->`
  for (const m of lfBody.matchAll(/<!--[\s\S]*?-->/g)) {
    if (m.index === undefined) continue;
    const start = m.index;
    const end = start + m[0].length;
    const lineStart = lfBody.lastIndexOf('\n', start - 1) + 1;
    const nextNl = lfBody.indexOf('\n', end);
    const lineEnd = nextNl === -1 ? lfBody.length : nextNl;
    const isStandaloneLine = !lfBody.slice(lineStart, start).trim() && !lfBody.slice(end, lineEnd).trim();
    tryAddSpan(start, end, isStandaloneLine || m[0].includes('\n'), 'html_comment');
  }

  // 3. Balanced nested HTML block containers (`P0-3`)
  for (const blk of scanBalancedHtmlBlocks(lfBody, isExcluded)) {
    const lineStart = lfBody.lastIndexOf('\n', blk.start - 1) + 1;
    const nextNl = lfBody.indexOf('\n', blk.end);
    const lineEnd = nextNl === -1 ? lfBody.length : nextNl;
    const isStandalone =
      lfBody.slice(blk.start, blk.end).includes('\n') ||
      (!lfBody.slice(lineStart, blk.start).trim() && !lfBody.slice(blk.end, lineEnd).trim());
    tryAddSpan(blk.start, blk.end, isStandalone, isStandalone ? 'html_block' : 'html_inline');
  }

  // Linked HTML image `<a ...><img .../></a>`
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

  // 5. Footnote definitions `[^id]: ...` (coalesce consecutive adjacent definitions to avoid blank-line inflation, `P1-6`)
  const fnDefRe =
    /^[ \t]{0,3}\[\^[^\]\s]+\]:[ \t]*[^\n]*(?:\n(?:[ \t]{2,}[^\n]*|[ \t]{0,3}\[\^[^\]\s]+\]:[ \t]*[^\n]*))*/gm;
  for (const m of lfBody.matchAll(fnDefRe)) {
    if (m.index === undefined) continue;
    const rawTrimmedEnd = m[0].replace(/\n+$/, '');
    tryAddSpan(m.index, m.index + rawTrimmedEnd.length, true, 'footnote_def');
  }

  // 6. Genuine CommonMark link reference definitions from AST (`P1-6`: coalesce consecutive single-newline definitions)
  if (commonMarkDefinitions.length > 0) {
    commonMarkDefinitions.sort((a, b) => a.start - b.start);
    let grpStart = commonMarkDefinitions[0].start;
    let grpEnd = commonMarkDefinitions[0].end;
    for (let i = 1; i < commonMarkDefinitions.length; i += 1) {
      const cur = commonMarkDefinitions[i];
      const between = lfBody.slice(grpEnd, cur.start);
      if (between === '\n') {
        grpEnd = cur.end;
      } else {
        tryAddSpan(grpStart, grpEnd, true, 'ref_def');
        grpStart = cur.start;
        grpEnd = cur.end;
      }
    }
    tryAddSpan(grpStart, grpEnd, true, 'ref_def');
  }

  // 7. Explicit escaped dollar `\$` (`P0-5`: prevents `\$100` or `\$x\$` from losing `\` and turning into math on second save!)
  for (const m of lfBody.matchAll(/(?<!\\)\\\$/g)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + 2, false, 'escaped_char');
  }

  // 8. Obsidian wikilink embeds `![[target]]` / `![[target|width]]`
  for (const m of lfBody.matchAll(/!\[\[[^\r\n\]]+\]\]/g)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, false, 'obsidian_embed');
  }

  // 9. Inline footnote references `[^id]` (not followed by `:`)
  for (const m of lfBody.matchAll(/\[\^[^\]\s]+\](?!:)/g)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, false, 'footnote_ref');
  }

  // 10. Reference-style inline links `[text][ref]` or `[text][]`
  for (const m of lfBody.matchAll(/(?<!!)\[[^\[\]\r\n]+\]\[[^\[\]\r\n]*\]/g)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, false, 'ref_link');
  }

  // 11. Inline Math `$...$` (satisfying symmetric padding + AST phrasing non-straddle rule `P1-7`)
  for (const m of lfBody.matchAll(/(?<![\\$])\$(?!\$)([^$\n]+)\$(?!\$)/g)) {
    if (m.index === undefined) continue;
    const start = m.index;
    const end = start + m[0].length;
    const content = m[1];
    const paddedLeft = /^[ \t]/.test(content);
    const paddedRight = /[ \t]$/.test(content);
    if (paddedLeft !== paddedRight) continue;
    if (paddedLeft && content.trim() === '') continue;
    if (content.endsWith('\\')) continue;
    const afterChar = lfBody[end] ?? '';
    if (/^[0-9]/.test(afterChar)) continue;
    if (partiallyStraddlesPhrasingSpan(phrasingSpanRanges, start, end)) continue;
    // On GFM table rows (`| col1 | col2 |`), never let `$5 | $1` straddle an unescaped cell pipe `|` (`P1-5`)
    const lineStart = lfBody.lastIndexOf('\n', start - 1) + 1;
    const nextNl = lfBody.indexOf('\n', end);
    const lineText = lfBody.slice(lineStart, nextNl === -1 ? lfBody.length : nextNl);
    if (/^\s*\|/.test(lineText) && /(?<!\\)\|/.test(content)) continue;
    tryAddSpan(start, end, false, 'math_inline');
  }

  // 12. Paired inline non-TipTap HTML elements
  const pairedInlineHtmlRe =
    /<(kbd|mark|sup|sub|u|ins|abbr|cite|q|samp|var|span)\b[^>]*>[^\n]*?<\/\1>/gi;
  for (const m of lfBody.matchAll(pairedInlineHtmlRe)) {
    if (m.index === undefined) continue;
    tryAddSpan(m.index, m.index + m[0].length, false, 'html_inline');
  }

  // 13. Remaining raw HTML tags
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
