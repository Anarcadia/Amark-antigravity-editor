import { splitFrontmatter } from './frontmatter.js';

export interface DocumentStats {
  /** Combined CJK characters + Latin/numeric words (standard CJK writer word count) */
  totalUnits: number;
  /** CJK ideographs, kana, and Hangul syllables */
  cjkChars: number;
  /** Space/punctuation-delimited Latin, Cyrillic, or numeric words */
  latinWords: number;
  /** All characters excluding whitespace (common publisher / platform character count) */
  nonWhitespaceChars: number;
  /** Raw character count of body (excluding YAML frontmatter) */
  totalChars: number;
  /** Non-empty prose/block paragraphs in body */
  paragraphs: number;
  /** Total lines in full document */
  lines: number;
  /** Estimated reading time in minutes (0 when empty; >= 1 rounded, < 1 flagged via `underOneMinute`) */
  readingMinutes: number;
  underOneMinute: boolean;
  /** Selection unit count when non-empty selection is active */
  selectionUnits: number;
  selectionNonWhitespaceChars: number;
}

export interface TocHeadingItem {
  id: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  rawText: string;
  /** 1-based line number in `fullMarkdown` (including frontmatter offset) */
  lineNumber: number;
  /** 0-based index among rendered headings in bodyMarkdown */
  headingIndex: number;
}

// Han ideographs (BMP + Iteration marks 々〆〇 + Ext-A + Compatibility + Astral Ext-B..I),
// Hiragana, Katakana (full & half-width), Hangul syllables & Jamo
const CJK_CHAR_RE =
  /[\u1100-\u11FF\u3005-\u3007\u3041-\u3096\u309D-\u309F\u30A1-\u30FA\u30FC-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\uFF66-\uFF9F]|[\u{20000}-\u{323AF}]/gu;

// Contiguous Latin/Cyrillic/Greek/alphanumeric word tokens (including internal apostrophes/hyphens like don't, state-of-the-art)
const LATIN_WORD_RE =
  /[A-Za-z0-9\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]+(?:['’_-][A-Za-z0-9\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]+)*/g;

/**
 * Strip Markdown structural URLs, HTML comments, and fence markers before counting
 * prose units so long base64/HTTPS links never inflate writer word counts.
 * Uses strictly disjoint single-char branches (zero nested `+` inside `*`) to guarantee O(N) linear time without ReDoS.
 */
function sanitizeProseForCounting(markdownBody: string): string {
  return (
    markdownBody
      // Remove HTML comments
      .replace(/<!--[\s\S]*?-->/g, ' ')
      // Replace `![alt](url)` and `[label](url)` with `alt` / `label` (disjoint branches -> O(N) guaranteed)
      .replace(/!?\[([^\][\n]{0,500})\]\((?:[^()\s]|\([^()\s]{0,500}\))*\)/g, '$1')
      // Strip reference link definitions `[id]: https://...` (but keep `[^id]: footnote prose`!)
      .replace(/^[ \t]{0,3}\[(?!\^)[^\][\n]{1,200}\]:[ \t]*\S+[^\n]*$/gm, ' ')
      // Strip footnote markers `[^id]:` and `[^id]` while keeping footnote body words
      .replace(/\[\^[^\][\n]{1,200}\]:?/g, ' ')
      // Strip fence delimiter lines (` ```ts ` / ` ~~~ `) while keeping code content lines
      .replace(/^[ \t]{0,3}(?:`{3,}|~{3,})[^\n]*$/gm, ' ')
  );
}

export function countTextUnits(text: string): {
  totalUnits: number;
  cjkChars: number;
  latinWords: number;
  nonWhitespaceChars: number;
} {
  if (!text) {
    return { totalUnits: 0, cjkChars: 0, latinWords: 0, nonWhitespaceChars: 0 };
  }
  const nonWhitespaceChars = text.replace(/\s+/g, '').length;
  const cleaned = sanitizeProseForCounting(text);
  const cjkMatches = cleaned.match(CJK_CHAR_RE);
  const cjkChars = cjkMatches ? cjkMatches.length : 0;
  const withoutCjk = cleaned.replace(CJK_CHAR_RE, ' ');
  const latinMatches = withoutCjk.match(LATIN_WORD_RE);
  const latinWords = latinMatches ? latinMatches.length : 0;
  return {
    totalUnits: cjkChars + latinWords,
    cjkChars,
    latinWords,
    nonWhitespaceChars,
  };
}

export function computeDocumentStats(
  fullMarkdown: string,
  selectionText?: string | null
): DocumentStats {
  const normalized = (fullMarkdown || '').replace(/\r\n/g, '\n');
  const lines = normalized.length === 0 ? 1 : normalized.split('\n').length;
  const { body } = splitFrontmatter(normalized);

  const bodyCounts = countTextUnits(body);
  const totalChars = body.length;

  const paragraphs = body
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0 && !/^(?:---+|\*\*\*+|___+)$/.test(b)).length;

  // Reading speed model: ~420 CJK chars/min + ~230 Latin words/min
  const rawMinutes = bodyCounts.cjkChars / 420 + bodyCounts.latinWords / 230;
  const isEmpty = bodyCounts.totalUnits === 0 && bodyCounts.nonWhitespaceChars === 0;
  const underOneMinute = !isEmpty && rawMinutes < 1;
  const readingMinutes = isEmpty ? 0 : Math.max(1, Math.round(rawMinutes));

  const selCounts =
    selectionText && selectionText.trim().length > 0
      ? countTextUnits(selectionText)
      : { totalUnits: 0, nonWhitespaceChars: 0 };

  return {
    totalUnits: bodyCounts.totalUnits,
    cjkChars: bodyCounts.cjkChars,
    latinWords: bodyCounts.latinWords,
    nonWhitespaceChars: bodyCounts.nonWhitespaceChars,
    totalChars,
    paragraphs,
    lines,
    readingMinutes,
    underOneMinute,
    selectionUnits: selCounts.totalUnits,
    selectionNonWhitespaceChars: selCounts.nonWhitespaceChars,
  };
}

/**
 * Clean inline Markdown formatting from a heading title for clean TOC display.
 */
export function cleanHeadingDisplayText(raw: string): string {
  let s = raw.trim();
  // Strip optional closing ATX hashes (`## Title ##` -> `Title`)
  s = s.replace(/\s+#+\s*$/, '');
  // Strip Japanese ruby (`<ruby>漢字<rt>かんじ</rt></ruby>` -> `漢字`, `｜漢字《かんじ》` -> `漢字`)
  s = s
    .replace(/<ruby\b[^>]*>([\s\S]*?)<rt\b[^>]*>[\s\S]*?<\/rt>(?:<rp\b[^>]*>[\s\S]*?<\/rp>)*<\/ruby>/gi, '$1')
    .replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/gi, '')
    .replace(/[｜|]([^《\n]+)《[^》\n]+》/g, '$1');
  // Strip images `![alt](url)` -> `alt` and links `[text](url)` -> `text`
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // Strip inline code backticks, bold/italic/strikethrough/highlight markers, and stray HTML tags
  s = s
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/==(.*?)==/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim();
  return s || raw.trim();
}

/**
 * Fence-aware & Frontmatter-aware Markdown TOC extractor.
 * Supports ATX (`#`..`######`) and Setext (`===` / `---`) headings while ignoring
 * headings inside fenced code blocks (` ``` ` / ` ~~~ `) or HTML comment blocks.
 */
export function extractMarkdownToc(fullMarkdown: string): TocHeadingItem[] {
  const normalized = (fullMarkdown || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [];

  const { frontmatter, body } = splitFrontmatter(normalized);
  // Compute 0-based line offset contributed by frontmatter (even when frontmatter is empty `""`)
  let lineOffset = 0;
  if (frontmatter !== null) {
    // Locate exact start of `body` inside `normalized`
    const prefixLen = normalized.length - body.length;
    if (prefixLen > 0) {
      const prefixSlice = normalized.slice(0, prefixLen);
      lineOffset = prefixSlice.split('\n').length - 1;
    }
  }

  const bodyLines = body.split('\n');
  const items: TocHeadingItem[] = [];

  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;
  let inHtmlComment = false;
  let inDisplayMath = false;
  let activeHtmlBlockTag: string | null = null;
  let headingIndex = 0;

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const trimmed = line.trim();

    // Track multi-line HTML comments
    if (inHtmlComment) {
      if (trimmed.includes('-->')) {
        inHtmlComment = false;
      }
      continue;
    }
    if (!activeFenceChar && trimmed.startsWith('<!--')) {
      if (!trimmed.includes('-->')) {
        inHtmlComment = true;
      }
      continue;
    }

    // Track fenced code blocks (` ``` ` or ` ~~~ `, up to 3 leading spaces)
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0] as '`' | '~';
      const tail = fenceMatch[2] ?? '';
      if (!activeFenceChar) {
        // Backtick info strings cannot contain backticks per CommonMark
        if (ch === '~' || !tail.includes('`')) {
          activeFenceChar = ch;
          activeFenceLen = marker.length;
          continue;
        }
      } else if (ch === activeFenceChar && marker.length >= activeFenceLen && tail.trim() === '') {
        activeFenceChar = null;
        activeFenceLen = 0;
        continue;
      }
    }

    if (activeFenceChar) continue;

    // Track `$$` display math blocks so `#` inside LaTeX math is never treated as a heading
    if (inDisplayMath) {
      if (trimmed.endsWith('$$')) {
        inDisplayMath = false;
      }
      continue;
    }
    if (/^ {0,3}\$\$/.test(line)) {
      const rest = trimmed.slice(2).trim();
      if (!rest.endsWith('$$') || rest === '') {
        inDisplayMath = true;
      }
      continue;
    }

    // Track multi-line raw HTML container blocks (`<div>`, `<details>`, `<table>`, `<pre>`, `<script>`, `<style>`)
    if (activeHtmlBlockTag) {
      const closeRe = new RegExp(`</${activeHtmlBlockTag}\\b[^>]*>`, 'i');
      if (closeRe.test(trimmed)) {
        activeHtmlBlockTag = null;
      }
      continue;
    }
    const htmlBlockMatch = line.match(
      /^ {0,3}<(div|details|table|pre|script|style|svg|blockquote)\b[^>]*>/i
    );
    if (htmlBlockMatch) {
      const tag = htmlBlockMatch[1].toLowerCase();
      const closeRe = new RegExp(`</${tag}\\b[^>]*>`, 'i');
      if (!closeRe.test(trimmed)) {
        activeHtmlBlockTag = tag;
      }
      continue;
    }

    // 1. ATX Heading: `^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)`
    const atxMatch = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/);
    if (atxMatch) {
      const level = atxMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      const rawText = (atxMatch[2] ?? '').replace(/\s+#+\s*$/, '').trim();
      if (rawText.length > 0) {
        const text = cleanHeadingDisplayText(rawText);
        if (text.length > 0) {
          const lineNumber = lineOffset + i + 1;
          items.push({
            id: `toc-${lineNumber}-${headingIndex}`,
            level,
            text,
            rawText,
            lineNumber,
            headingIndex,
          });
          headingIndex += 1;
        }
      }
      continue;
    }

    // 2. Setext Heading: single non-indented paragraph line followed by `===+` (H1) or `---+` (H2)
    if (
      i + 1 < bodyLines.length &&
      trimmed.length > 0 &&
      !/^(?: {4,}|\t)/.test(line) &&
      !/^(?:>|-|\*|\+|\d+\.|\[|\||<)/.test(trimmed)
    ) {
      const nextLine = bodyLines[i + 1];
      const setextMatch = nextLine.match(/^ {0,3}(=+|-+)\s*$/);
      if (setextMatch) {
        // Guard against horizontal rule after empty line (`trimmed.length > 0` already ensures non-empty)
        const level: 1 | 2 = setextMatch[1][0] === '=' ? 1 : 2;
        const text = cleanHeadingDisplayText(trimmed);
        if (text.length > 0) {
          const lineNumber = lineOffset + i + 1;
          items.push({
            id: `toc-${lineNumber}-${headingIndex}`,
            level,
            text,
            rawText: trimmed,
            lineNumber,
            headingIndex,
          });
          headingIndex += 1;
          i += 1; // Consume underline
        }
      }
    }
  }

  return items;
}

/**
 * Determine the active TOC heading index for a given 1-based cursor/viewport line number.
 */
export function findActiveTocIndexByLine(
  items: ReadonlyArray<TocHeadingItem>,
  currentLine: number
): number {
  if (items.length === 0) return -1;
  let active = -1;
  for (let i = 0; i < items.length; i++) {
    if (items[i].lineNumber <= currentLine) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}
