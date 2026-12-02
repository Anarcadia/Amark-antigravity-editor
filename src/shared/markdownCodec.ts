import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';
import TurndownService from 'turndown';
import { joinFrontmatter, splitFrontmatter } from './frontmatter.js';
import {
  decodeUtf8Base64,
  encodeMarkdownPassthroughTokens,
  encodeUtf8Base64,
} from './markdownPassthrough.js';

interface MdastNode {
  type: string;
  url?: string;
  title?: string | null;
  value?: string;
  children?: MdastNode[];
  data?: {
    hProperties?: Record<string, string>;
  };
  position?: {
    start?: { offset?: number };
    end?: { offset?: number };
  };
}

function safeDecodeUrlForCompare(val: string): string {
  try {
    return decodeURI(val);
  } catch {
    return val;
  }
}

function hasUnbalancedParens(val: string): boolean {
  let depth = 0;
  for (let i = 0; i < val.length; i += 1) {
    const ch = val[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return true;
    }
  }
  return depth !== 0;
}

const CJK_LETTER_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const CJK_OPEN_PUNCT_RE = /[「『【《〈（“‘〔［｛"'(]/;
const CJK_CLOSE_PUNCT_RE = /[」』】》〉）”’〕］｝"')！？。，、：；…—～]/;
const CJK_BOLD_CANDIDATE_RE = /(?<!\*)\*\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*\*(?!\*)/g;
const COMMONMARK_ASCII_PUNCT_RE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

function buildEscapedCharMask(rawSlice: string, expectedValue: string): boolean[] | null {
  if (!rawSlice.includes('\\')) return null;
  const mask: boolean[] = [];
  let decoded = '';
  for (let i = 0; i < rawSlice.length; i += 1) {
    if (
      rawSlice[i] === '\\' &&
      i + 1 < rawSlice.length &&
      COMMONMARK_ASCII_PUNCT_RE.test(rawSlice[i + 1])
    ) {
      decoded += rawSlice[i + 1];
      mask.push(true);
      i += 1;
    } else {
      decoded += rawSlice[i];
      mask.push(false);
    }
  }
  return decoded === expectedValue ? mask : null;
}

/**
 * Recover CommonMark-rejected CJK bold spans where a CJK character sits immediately adjacent to
 * CJK/curly punctuation inside `**...**` (e.g. `克制的**「活字微润墨」效果**。` or `**「重点」**是`),
 * while strictly ignoring escaped `\*\*` literals via per-character raw source slice inspection.
 */
function expandCjkPunctuationBoldText(node: MdastNode, rawDoc: string): MdastNode[] | null {
  if (node.type !== 'text' || typeof node.value !== 'string' || !node.value.includes('**')) {
    return null;
  }
  const val = node.value;
  let escapedMask: boolean[] | null = null;
  const startOff = node.position?.start?.offset;
  const endOff = node.position?.end?.offset;
  if (typeof startOff === 'number' && typeof endOff === 'number' && rawDoc) {
    const rawSlice = rawDoc.slice(startOff, endOff);
    if (rawSlice.includes('\\*')) {
      escapedMask = buildEscapedCharMask(rawSlice, val);
      // If HTML entities or other escapes prevent exact alignment, bail conservatively on `\*`
      if (!escapedMask) {
        return null;
      }
    }
  }

  CJK_BOLD_CANDIDATE_RE.lastIndex = 0;
  const out: MdastNode[] = [];
  let cursor = 0;
  let matchedAny = false;

  let m: RegExpExecArray | null;
  while ((m = CJK_BOLD_CANDIDATE_RE.exec(val)) !== null) {
    const full = m[0];
    const inner = m[1];
    const idx = m.index;
    const closeStart = idx + full.length - 2;

    if (
      escapedMask &&
      (escapedMask[idx] || escapedMask[idx + 1] || escapedMask[closeStart] || escapedMask[closeStart + 1])
    ) {
      continue;
    }

    const prevChar = idx > 0 ? val[idx - 1] : '';
    const nextChar = idx + full.length < val.length ? val[idx + full.length] : '';
    const firstInner = inner[0];
    const lastInner = inner[inner.length - 1];

    const isCjkLeftBoundary = CJK_LETTER_RE.test(prevChar) && CJK_OPEN_PUNCT_RE.test(firstInner);
    const isCjkRightBoundary = CJK_CLOSE_PUNCT_RE.test(lastInner) && CJK_LETTER_RE.test(nextChar);
    if (!isCjkLeftBoundary && !isCjkRightBoundary) {
      continue;
    }

    if (idx > cursor) {
      out.push({ type: 'text', value: val.slice(cursor, idx) });
    }
    out.push({
      type: 'strong',
      children: [{ type: 'text', value: inner }],
    });
    cursor = idx + full.length;
    matchedAny = true;
  }

  if (!matchedAny) return null;
  if (cursor < val.length) {
    out.push({ type: 'text', value: val.slice(cursor) });
  }
  return out;
}

/**
 * Fix `remark-gfm` autolink greedily swallowing trailing CJK punctuation & Chinese prose
 * when no space separates a bare URL from Chinese text (e.g. `http://Claude.md，依托文件...`),
 * preserve exact raw UTF-8 Markdown image `src` before `remark-rehype` percent-encoding,
 * recover CJK-punctuation-flanked `**...**` bold spans, and convert single `\n` line breaks
 * inside Markdown paragraphs into `<br>` nodes.
 */
function remarkPreserveParagraphLineBreaks() {
  const cjkAutolinkSplitRe =
    /^(https?:\/\/[^\s\u3000-\u303f\uff00-\uffef\u4e00-\u9fff\u3040-\u30ff「」『』【】《》“”‘’（）]+)([\u3000-\u303f\uff00-\uffef\u4e00-\u9fff\u3040-\u30ff「」『』【】《》“”‘’（）][\s\S]*)$/i;

  return (tree: MdastNode, file?: { value?: unknown }) => {
    const rawDoc = typeof file?.value === 'string' ? file.value : '';
    const walk = (node: MdastNode, inTableCell = false, inStrong = false) => {
      // Preserve exact untouched Markdown image `src` (UTF-8 CJK paths, `%20`, query params)
      // before `mdast-util-to-hast` runs `normalizeUri` percent-encoding!
      if (node.type === 'image' && typeof node.url === 'string' && node.url.length > 0) {
        node.data = {
          ...(node.data ?? {}),
          hProperties: {
            ...(node.data?.hProperties ?? {}),
            'data-amark-raw-src': node.url,
          },
        };
      }

      const nextInTable =
        inTableCell || node.type === 'tableCell' || node.type === 'tableRow' || node.type === 'table';
      const nextInStrong = inStrong || node.type === 'strong';
      if (!node.children) return;

      // Split greedy GFM bare autolinks at CJK punctuation/prose boundary and recover CJK-flanked bold spans
      const normalizedChildren: MdastNode[] = [];
      for (const child of node.children) {
        if (
          child.type === 'link' &&
          !child.title &&
          child.children?.length === 1 &&
          child.children[0].type === 'text' &&
          typeof child.children[0].value === 'string'
        ) {
          const linkText = child.children[0].value;
          const startOff = child.position?.start?.offset;
          const isBareAutolink =
            typeof startOff === 'number' && rawDoc ? rawDoc[startOff] !== '[' : true;
          const m = isBareAutolink ? cjkAutolinkSplitRe.exec(linkText) : null;
          if (
            m &&
            child.url &&
            safeDecodeUrlForCompare(child.url).toLowerCase() === linkText.toLowerCase()
          ) {
            normalizedChildren.push({
              type: 'link',
              url: m[1],
              title: null,
              children: [{ type: 'text', value: m[1] }],
            });
            normalizedChildren.push({
              type: 'text',
              value: m[2],
            });
            continue;
          }
        }
        if (!nextInStrong && child.type === 'text') {
          const cjkBoldParts = expandCjkPunctuationBoldText(child, rawDoc);
          if (cjkBoldParts) {
            normalizedChildren.push(...cjkBoldParts);
            continue;
          }
        }
        normalizedChildren.push(child);
      }
      node.children = normalizedChildren;

      if (node.type === 'paragraph' && !nextInTable) {
        const expanded: MdastNode[] = [];
        for (const child of node.children) {
          if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('\n')) {
            const lines = child.value.split('\n');
            lines.forEach((seg, idx) => {
              if (seg.length > 0) {
                expanded.push({ type: 'text', value: seg });
              }
              if (idx < lines.length - 1) {
                expanded.push({ type: 'break' });
              }
            });
          } else {
            walk(child, nextInTable, nextInStrong);
            expanded.push(child);
          }
        }
        node.children = expanded;
        return;
      }

      for (const child of node.children) {
        walk(child, nextInTable, nextInStrong);
      }

      // Transform Obsidian Callout blockquotes (`> [!note]`, `> [!faq]- Title`, nested callouts)
      if (node.type === 'blockquote' && node.children.length > 0) {
        const firstChild = node.children[0];
        if (firstChild.type === 'paragraph' && firstChild.children && firstChild.children.length > 0) {
          let firstLineRaw = '';
          let hasSubsequentBreakInFirstPara = false;
          const breakIdx = firstChild.children.findIndex((c) => c.type === 'break');
          hasSubsequentBreakInFirstPara = breakIdx !== -1;

          if (
            typeof firstChild.position?.start?.offset === 'number' &&
            typeof firstChild.position?.end?.offset === 'number' &&
            rawDoc
          ) {
            const paraSlice = rawDoc.slice(
              firstChild.position.start.offset,
              firstChild.position.end.offset
            );
            const nlPos = paraSlice.indexOf('\n');
            firstLineRaw = nlPos === -1 ? paraSlice : paraSlice.slice(0, nlPos);
          } else {
            const headNodes =
              breakIdx === -1 ? firstChild.children : firstChild.children.slice(0, breakIdx);
            firstLineRaw = headNodes.map((n) => n.value ?? '').join('');
          }

          const calloutMatch = /^\[\!([A-Za-z0-9_-]+)\]([+-])?(?:[ \t]+(.*))?$/.exec(
            firstLineRaw.trimEnd()
          );
          if (calloutMatch) {
            const calloutType = calloutMatch[1];
            const calloutFold = calloutMatch[2] ?? '';
            const calloutTitle = (calloutMatch[3] ?? '').trimEnd();
            let calloutSep: 'newline' | 'blank' | 'empty' = 'newline';

            if (hasSubsequentBreakInFirstPara) {
              calloutSep = 'newline';
              firstChild.children = firstChild.children.slice(breakIdx + 1);
              if (firstChild.children.length === 0 && node.children.length === 1) {
                calloutSep = 'empty';
                firstChild.data = {
                  ...(firstChild.data ?? {}),
                  hProperties: {
                    ...(firstChild.data?.hProperties ?? {}),
                    'data-callout-empty': '1',
                  },
                };
              }
            } else if (node.children.length > 1) {
              const secondChild = node.children[1];
              const endOff = firstChild.position?.end?.offset;
              const nextStartOff = secondChild?.position?.start?.offset;
              let hadBlankQuoteLine = true;
              if (
                typeof endOff === 'number' &&
                typeof nextStartOff === 'number' &&
                nextStartOff >= endOff &&
                rawDoc
              ) {
                const gap = rawDoc.slice(endOff, nextStartOff);
                const nlCount = (gap.match(/\n/g) ?? []).length;
                hadBlankQuoteLine = nlCount >= 2;
              }
              calloutSep = hadBlankQuoteLine ? 'blank' : 'newline';
              node.children = node.children.slice(1);
            } else {
              calloutSep = 'empty';
              firstChild.children = [];
              firstChild.data = {
                ...(firstChild.data ?? {}),
                hProperties: {
                  ...(firstChild.data?.hProperties ?? {}),
                  'data-callout-empty': '1',
                },
              };
            }

            node.data = {
              ...(node.data ?? {}),
              hProperties: {
                ...(node.data?.hProperties ?? {}),
                'data-callout': calloutType,
                'data-callout-fold': calloutFold,
                'data-callout-title': calloutTitle,
                'data-callout-sep': calloutSep,
              },
            };
          }
        }
      }
    };
    walk(tree, false);
  };
}

/**
 * Defense-in-depth safeguard: if any `footnoteDefinition` or `footnoteReference` somehow reaches
 * `remark-gfm` unencoded, convert it into a lossless raw passthrough capsule BEFORE `remarkRehype`
 * runs — preventing `mdast-util-to-hast` from silently discarding unreferenced footnote definitions.
 */
function remarkRescueUnencodedFootnotes() {
  return (tree: MdastNode, file: { value?: unknown }) => {
    const src = typeof file?.value === 'string' ? file.value : '';
    if (!src) return;
    const walk = (parent: MdastNode, insideContainer = false) => {
      if (!parent.children) return;
      for (let i = 0; i < parent.children.length; i += 1) {
        const child = parent.children[i];
        const sOff = child.position?.start?.offset;
        const eOff = child.position?.end?.offset;
        if (
          (child.type === 'footnoteDefinition' || child.type === 'footnoteReference') &&
          typeof sOff === 'number' &&
          typeof eOff === 'number' &&
          eOff > sOff
        ) {
          const rawSlice = src.slice(sOff, eOff).replace(/\n+$/, '');
          const b64 = encodeUtf8Base64(rawSlice);
          const emitInline = child.type === 'footnoteReference' || insideContainer;
          parent.children[i] = emitInline
            ? {
                type: 'html',
                value: `<span data-amark-raw-inline="${b64}" data-amark-raw-kind="${
                  child.type === 'footnoteDefinition' ? 'footnote_def' : 'footnote_ref'
                }">✦</span>`,
              }
            : {
                type: 'html',
                value: `<div data-amark-raw-block="${b64}" data-amark-raw-kind="footnote_def">✦</div>`,
              };
          continue;
        }
        const nextContainer =
          insideContainer || child.type === 'blockquote' || child.type === 'list';
        walk(child, nextContainer);
      }
    };
    walk(tree, false);
  };
}

const mdToHtmlProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRescueUnencodedFootnotes)
  .use(remarkPreserveParagraphLineBreaks)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeStringify, { allowDangerousHtml: true });

/**
 * Convert Markdown body (without frontmatter) into Tiptap-compatible HTML.
 * Converts remark-gfm task list items into Tiptap `<ul data-type="taskList">` / `<li data-type="taskItem">`.
 */
let lastMarkdownHtmlCache: { normalized: string; html: string } | null = null;

export function markdownBodyToHtml(markdownBody: string): string {
  const normalized = markdownBody.replace(/\r\n/g, '\n');
  if (!normalized.trim()) return '<p></p>';
  if (lastMarkdownHtmlCache && lastMarkdownHtmlCache.normalized === normalized) {
    return lastMarkdownHtmlCache.html;
  }
  const protectedMd = encodeMarkdownPassthroughTokens(normalized);
  let html = String(mdToHtmlProcessor.processSync(protectedMd));

  // Transform remark-gfm task lists into Tiptap TaskList/TaskItem structure
  html = html.replace(
    /<ul class="contains-task-list">([\s\S]*?)<\/ul>/g,
    (_m, inner: string) => `<ul data-type="taskList">${inner}</ul>`
  );
  html = html.replace(
    /<li class="task-list-item">\s*(?:<p>)?\s*<input([^>]*)>\s*/g,
    (_m, attrs: string) => {
      const checked = /\bchecked\b/i.test(attrs) ? 'true' : 'false';
      const hadParagraph = _m.includes('<p>');
      return `<li data-type="taskItem" data-checked="${checked}">${hadParagraph ? '<p>' : ''}`;
    }
  );
  if (normalized.length <= 600_000) {
    lastMarkdownHtmlCache = { normalized, html };
  }
  return html;
}

/**
 * Surgical Markdown text escaping that preserves `snake_case` identifiers and `[[Obsidian wiki links]]`
 * while still escaping genuine CommonMark structural triggers in plain text.
 */
function surgicalMarkdownEscape(text: string): string {
  return (
    text
      .replace(/\\/g, '\\\\')
      .replace(/`/g, '\\`')
      // Escape `*` so literal asterisks in prose don't trigger accidental emphasis
      .replace(/\*/g, '\\*')
      // Only escape `_` when NOT flanked on both sides by word/CJK/kana chars (`snake_case` & `テスト_1` stay clean!)
      .replace(/(?<![A-Za-z0-9\u4e00-\u9fff\u3040-\u30ff])_|_(?![A-Za-z0-9\u4e00-\u9fff\u3040-\u30ff])/gu, '\\_')
      // Line-leading block syntax triggers
      .replace(/^(\s*)(#{1,6})(?=\s)/gm, '$1\\$2')
      .replace(/^(\s*)>/gm, '$1\\>')
      .replace(/^(\s*)([-+])(?=\s)/gm, '$1\\$2')
      .replace(/^(\s*)(\d+)\.(?=\s)/gm, '$1$2\\.')
      // Preserve `[[wiki]]` and `![[embed]]`; only escape `](` in plain text so non-links don't turn into links
      .replace(/\](?=\()/g, '\\]')
  );
}

let serializingTableCellDepth = 0;

function isInsideTableCell(node: Node | null): boolean {
  if (serializingTableCellDepth > 0) return true;
  let cur: Node | null = node?.parentNode ?? null;
  while (cur) {
    if (cur.nodeName === 'TD' || cur.nodeName === 'TH') return true;
    cur = cur.parentNode;
  }
  return false;
}

function extractCellAlign(cell: Element): 'left' | 'center' | 'right' | null {
  const alignAttr = cell.getAttribute('align')?.toLowerCase();
  if (alignAttr === 'left' || alignAttr === 'center' || alignAttr === 'right') {
    return alignAttr;
  }
  const styleAttr = cell.getAttribute('style') ?? '';
  const m = /text-align\s*:\s*(left|center|right)/i.exec(styleAttr);
  if (m) {
    return m[1].toLowerCase() as 'left' | 'center' | 'right';
  }
  return null;
}

function serializeCellChildren(td: TurndownService, cell: Element): string {
  // TipTap wraps cell contents in one or more `<p>` blocks; unwrap them cleanly without `\n\n` bloat
  const childElements = Array.from(cell.childNodes);
  const hasOnlyParagraphs =
    childElements.length > 0 &&
    childElements.every(
      (n) =>
        n.nodeName === 'P' ||
        (n.nodeType === 3 && !(n.nodeValue ?? '').trim())
    );

  let raw: string;
  serializingTableCellDepth += 1;
  try {
    if (hasOnlyParagraphs) {
      const parts = childElements
        .filter((n) => n.nodeName === 'P')
        .map((p) => td.turndown((p as Element).innerHTML).trim());
      raw = parts.join('<br>');
    } else {
      raw = td.turndown((cell as HTMLElement).innerHTML ?? '').trim();
    }
  } finally {
    serializingTableCellDepth -= 1;
  }

  return raw
    .replace(/\r?\n+/g, '<br>')
    .replace(/(?<!\\)\|/g, '\\|')
    .replace(/\uE07C/g, '|')
    .trim();
}

let turndownSingleton: TurndownService | null = null;

function getTurndown(): TurndownService {
  if (turndownSingleton) return turndownSingleton;
  const td = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    fence: '```',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
    br: '\n',
    blankReplacement: (_content, node) => {
      const el = node as Element;
      const rawBlock = el.getAttribute?.('data-amark-raw-block');
      if (rawBlock) {
        return `\n\n${decodeUtf8Base64(rawBlock)}\n\n`;
      }
      const rawInline = el.getAttribute?.('data-amark-raw-inline');
      if (rawInline) {
        const decoded = decodeUtf8Base64(rawInline);
        return isInsideTableCell(node) ? decoded.replace(/\|/g, '\uE07C') : decoded;
      }
      // Title-only Obsidian Callout (`> [!tip] 仅标题提示卡`) has an empty `<p></p>` body and is treated as blank by Turndown
      if (node.nodeName === 'BLOCKQUOTE' && el.getAttribute?.('data-callout')) {
        const calloutType = el.getAttribute('data-callout') ?? 'note';
        const fold = el.getAttribute('data-callout-fold') ?? '';
        const title = el.getAttribute('data-callout-title') ?? '';
        const headLine = `[!${calloutType}]${fold}${title ? ` ${title}` : ''}`;
        return `\n\n> ${headLine}\n\n`;
      }
      // Turndown classifies `<code>　</code>` or `<code> </code>` as "blank" (`^\s*$`) before rules run!
      if (
        node.nodeName === 'CODE' &&
        node.parentNode?.nodeName !== 'PRE' &&
        (node.textContent ?? '').length > 0
      ) {
        return `\`${node.textContent}\``;
      }
      return (node as unknown as { isBlock?: boolean }).isBlock ? '\n\n' : '';
    },
  });

  td.escape = surgicalMarkdownEscape;

  td.addRule('amarkRawBlock', {
    filter: (node) =>
      node.nodeName === 'DIV' && Boolean((node as Element).getAttribute?.('data-amark-raw-block')),
    replacement: (_content, node) => {
      const b64 = (node as Element).getAttribute('data-amark-raw-block') ?? '';
      const raw = decodeUtf8Base64(b64);
      return raw ? `\n\n${raw}\n\n` : '';
    },
  });

  td.addRule('amarkRawInline', {
    filter: (node) =>
      node.nodeName === 'SPAN' &&
      Boolean((node as Element).getAttribute?.('data-amark-raw-inline')),
    replacement: (_content, node) => {
      const b64 = (node as Element).getAttribute('data-amark-raw-inline') ?? '';
      const decoded = decodeUtf8Base64(b64);
      return isInsideTableCell(node) ? decoded.replace(/\|/g, '\uE07C') : decoded;
    },
  });

  // Lossless Obsidian Callout (`> [!type][+-] Title`) serialization
  td.addRule('obsidianCallout', {
    filter: (node) =>
      node.nodeName === 'BLOCKQUOTE' &&
      Boolean((node as Element).getAttribute?.('data-callout')),
    replacement: (content, node) => {
      const el = node as Element;
      const calloutType = el.getAttribute('data-callout') ?? 'note';
      const fold = el.getAttribute('data-callout-fold') ?? '';
      const title = el.getAttribute('data-callout-title') ?? '';
      const sep = el.getAttribute('data-callout-sep') ?? 'newline';
      const headLine = `[!${calloutType}]${fold}${title ? ` ${title}` : ''}`;

      const hasOnlyPlaceholder =
        el.children.length === 1 &&
        el.children[0].getAttribute?.('data-callout-empty') === '1' &&
        !(el.children[0].textContent ?? '').trim();

      const trimmedBody = hasOnlyPlaceholder ? '' : content.replace(/^\n+|\n+$/g, '');
      if (!trimmedBody) {
        return `\n\n> ${headLine}\n\n`;
      }

      const combined =
        sep === 'blank' ? `${headLine}\n\n${trimmedBody}` : `${headLine}\n${trimmedBody}`;
      const quoted = combined
        .split('\n')
        .map((line) => (line.length > 0 ? `> ${line}` : '>'))
        .join('\n');
      return `\n\n${quoted}\n\n`;
    },
  });

  // Lossless inline `<code>` serialization: never `.trim()` whitespace-only spans like `` `　` `` or `` ` ` ``,
  // and wrap spans containing N consecutive backticks with N+1 backticks so `verifyIntegrity` fence/backtick counts stay stable!
  td.addRule('losslessInlineCode', {
    filter: (node) =>
      node.nodeName === 'CODE' &&
      node.parentNode?.nodeName !== 'PRE',
    replacement: (_content, node) => {
      const raw = node.textContent ?? '';
      if (!raw) return '';
      let maxRun = 0;
      for (const m of raw.matchAll(/`+/g)) {
        if (m[0].length > maxRun) maxRun = m[0].length;
      }
      const ticks = '`'.repeat(maxRun + 1);
      const needsPad =
        raw.startsWith('`') ||
        raw.endsWith('`') ||
        (maxRun > 0) ||
        (raw.startsWith(' ') && raw.endsWith(' ') && raw.trim().length > 0);
      return needsPad ? `${ticks} ${raw} ${ticks}` : `${ticks}${raw}${ticks}`;
    },
  });

  // Soft / hard `<br>`: keep `<br>` inside table cells, emit clean `\n` in normal prose
  td.addRule('cleanLineBreak', {
    filter: 'br',
    replacement: (_content, node) => (isInsideTableCell(node) ? '<br>' : '\n'),
  });

  // Preserve GFM bare autolinks (`www.example.com`, `https://...`, `user@example.com`) as bare text
  // instead of expanding `www.foo.com` into `[www.foo.com](http://www.foo.com)` on WYSIWYG roundtrip.
  // Strictly requires zero child elements (`children.length === 0`) so `[**https://a.com**](https://a.com)`
  // keeps its bold formatting, and never strips explicit `[example.com](https://example.com)` links!
  td.addRule('cleanBareAutolink', {
    filter: (node) => {
      if (node.nodeName !== 'A') return false;
      const el = node as Element;
      if (el.getAttribute('title')) return false;
      if (el.children && el.children.length > 0) return false;
      const hasNonTextChild = Array.from(el.childNodes).some((c) => c.nodeType !== 3);
      if (hasNonTextChild) return false;
      const href = safeDecodeUrlForCompare((el.getAttribute('href') ?? '').trim().replace(/\/$/, ''));
      const rawText = safeDecodeUrlForCompare((el.textContent ?? '').trim().replace(/\/$/, ''));
      if (!href || !rawText) return false;
      if (/^https?:\/\/\S+$/i.test(rawText) && href.toLowerCase() === rawText.toLowerCase()) {
        return true;
      }
      if (
        /^www\.[^\s.]+\.\S+$/i.test(rawText) &&
        href.toLowerCase() === `http://${rawText}`.toLowerCase()
      ) {
        return true;
      }
      if (
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawText) &&
        href.toLowerCase() === `mailto:${rawText}`.toLowerCase()
      ) {
        return true;
      }
      return false;
    },
    replacement: (_content, node) => (node.textContent ?? '').trim(),
  });

  // Lossless Markdown image serialization (`![alt](src "title")`)
  td.addRule('markdownImage', {
    filter: 'img',
    replacement: (_content, node) => {
      const el = node as Element;
      const rawSrc = el.getAttribute('data-amark-raw-src') ?? el.getAttribute('src') ?? '';
      if (!rawSrc) return '';
      const alt = (el.getAttribute('alt') ?? '').replace(/\]/g, '\\]');
      const needsAngleWrap =
        !/^<[\s\S]*>$/.test(rawSrc) && (/\s/.test(rawSrc) || hasUnbalancedParens(rawSrc));
      const formattedSrc = needsAngleWrap ? `<${rawSrc}>` : rawSrc;
      const title = el.getAttribute('title');
      if (title && title.trim()) {
        const escapedTitle = title.replace(/"/g, '\\"');
        return `![${alt}](${formattedSrc} "${escapedTitle}")`;
      }
      return `![${alt}](${formattedSrc})`;
    },
  });

  td.addRule('strikethrough', {
    filter: ['del', 's'],
    replacement: (content) => `~~${content}~~`,
  });

  // Lossless Japanese `<ruby>` Furigana serialization (`<ruby>漢字<rt>かんじ</rt></ruby>`)
  td.addRule('japaneseRuby', {
    filter: 'ruby',
    replacement: (_content, node) => {
      const el = node as Element;
      let inner = '';
      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === 3) {
          inner += child.nodeValue ?? '';
        } else if (child.nodeType === 1) {
          const tag = (child as Element).tagName.toLowerCase();
          const txt = child.textContent ?? '';
          if (tag === 'rb' || tag === 'rt' || tag === 'rp') {
            inner += `<${tag}>${txt}</${tag}>`;
          } else {
            inner += txt;
          }
        }
      }
      return inner ? `<ruby>${inner}</ruby>` : '';
    },
  });

  td.addRule('tiptapTaskList', {
    filter: (node) =>
      node.nodeName === 'UL' &&
      (node as Element).getAttribute?.('data-type') === 'taskList',
    replacement: (content) => `\n${content.replace(/^\n+|\n+$/g, '')}\n`,
  });

  td.addRule('tiptapTaskItem', {
    filter: (node) =>
      node.nodeName === 'LI' &&
      ((node as Element).getAttribute?.('data-type') === 'taskItem' ||
        Boolean((node as Element).querySelector?.('input[type="checkbox"]'))),
    replacement: (content, node) => {
      const el = node as Element;
      const dataChecked = el.getAttribute?.('data-checked');
      let checked = dataChecked === 'true';
      if (dataChecked === null) {
        const cb = el.querySelector?.('input[type="checkbox"]');
        checked = cb ? cb.hasAttribute('checked') : false;
      }
      const clean = content
        .replace(/^\s*\[[ xX]\]\s*/, '')
        .replace(/\n+/g, '\n  ')
        .trim();
      return `- [${checked ? 'x' : ' '}] ${clean}\n`;
    },
  });

  td.addRule('tiptapParagraphInLi', {
    filter: (node) =>
      node.nodeName === 'P' &&
      node.parentNode !== null &&
      node.parentNode.nodeName === 'LI',
    replacement: (content, node) => {
      const el = node as Element;
      const hasNextBlock = Boolean(el.nextElementSibling);
      return hasNextBlock ? `${content.trim()}\n\n` : content.trim();
    },
  });

  // Deterministic GFM Table serializer supporting BOTH `<thead><tr><th>` (remark) AND `<tbody><tr><th><p>` (TipTap)
  td.addRule('deterministicGfmTable', {
    filter: 'table',
    replacement: (_content, node) => {
      const tableEl = node as Element;
      const rows = Array.from(tableEl.querySelectorAll('tr')).filter(
        (tr) => tr.closest('table') === tableEl
      );
      if (rows.length === 0) return '';

      const matrix: string[][] = [];
      const alignments: Array<'left' | 'center' | 'right' | null> = [];
      let colCount = 0;

      rows.forEach((tr, rowIdx) => {
        const cells = Array.from(tr.children).filter(
          (c) => c.nodeName === 'TH' || c.nodeName === 'TD'
        );
        colCount = Math.max(colCount, cells.length);
        const rowValues = cells.map((cell, colIdx) => {
          if (rowIdx === 0) {
            alignments[colIdx] = extractCellAlign(cell);
          }
          return serializeCellChildren(td, cell);
        });
        matrix.push(rowValues);
      });

      if (colCount === 0) return '';

      const padRow = (r: string[]): string[] => {
        const copy = [...r];
        while (copy.length < colCount) copy.push('');
        return copy;
      };

      const headerRow = padRow(matrix[0]);
      const sepRow = Array.from({ length: colCount }, (_, idx) => {
        const align = alignments[idx];
        if (align === 'center') return ':---:';
        if (align === 'right') return '---:';
        if (align === 'left') return ':---';
        return '---';
      });

      const lines: string[] = [
        `| ${headerRow.join(' | ')} |`,
        `| ${sepRow.join(' | ')} |`,
      ];

      for (let i = 1; i < matrix.length; i++) {
        const bodyRow = padRow(matrix[i]);
        lines.push(`| ${bodyRow.join(' | ')} |`);
      }

      return `\n\n${lines.join('\n')}\n\n`;
    },
  });

  turndownSingleton = td;
  return td;
}

/**
 * Convert Tiptap HTML back to clean Markdown body.
 */
export function htmlToMarkdownBody(html: string): string {
  const trimmed = html.trim();
  if (!trimmed || trimmed === '<p></p>' || trimmed === '<p><br></p>') {
    return '';
  }
  const md = getTurndown().turndown(trimmed);
  return md.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/**
 * Full-document helper preserving YAML frontmatter & file EOL while replacing body via HTML.
 */
export function replaceBodyFromHtml(originalMarkdown: string, html: string): string {
  const split = splitFrontmatter(originalMarkdown);
  const hadLeadingBlankLine = split.frontmatter !== null && /^\r?\n/.test(split.body);
  const nextBody = htmlToMarkdownBody(html);
  const bodyWithSpacing =
    hadLeadingBlankLine && nextBody.length > 0 ? `\n${nextBody}` : nextBody;
  return joinFrontmatter(split.frontmatter, bodyWithSpacing, split.eol, split.bom);
}

import type { LocaleId } from './protocol.js';
import { getMessages, type AmarkMessages } from './i18n/index.js';

export interface WysiwygSafetyReport {
  safe: boolean;
  reason?: string;
  reasonCode?: keyof AmarkMessages['guardReasons'];
}

/**
 * Compatibility check for WYSIWYG mode:
 * With Passthrough Atom Nodes (`encodeMarkdownPassthroughTokens` + `RawMarkdownBlock` / `RawMarkdownInline`)
 * protecting math, footnotes, HTML comments, raw HTML containers, reference links, and Obsidian embeds
 * byte-for-byte, all valid Markdown documents open directly in WYSIWYG without nagging banners.
 * Only rejects if raw `<script` tags exist outside code fences or if the parser throws.
 */
export function assessWysiwygCompatibility(
  rawMarkdown: string,
  locale?: LocaleId
): WysiwygSafetyReport {
  const { body } = splitFrontmatter(rawMarkdown);
  const lfBody = body.replace(/\r\n/g, '\n');
  if (!lfBody.trim()) return { safe: true };
  const gr = getMessages(locale).guardReasons;

  const nonCodeText = lfBody.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '');
  if (/<script\b/i.test(nonCodeText)) {
    return { safe: false, reasonCode: 'rawHtml', reason: gr.rawHtml };
  }

  try {
    markdownBodyToHtml(lfBody);
  } catch {
    return { safe: false, reasonCode: 'parseError', reason: gr.parseError };
  }

  return { safe: true };
}

interface CachedLineIndex {
  raw: string;
  lf: string;
  lineStarts: Int32Array;
}

let cachedSelectionLineIndex: CachedLineIndex | null = null;

function getOrBuildLineIndex(fullMarkdown: string): CachedLineIndex {
  if (cachedSelectionLineIndex && cachedSelectionLineIndex.raw === fullMarkdown) {
    return cachedSelectionLineIndex;
  }
  const lf = fullMarkdown.includes('\r') ? fullMarkdown.replace(/\r\n/g, '\n') : fullMarkdown;
  let newlineCount = 0;
  for (let i = 0; i < lf.length; i++) {
    if (lf.charCodeAt(i) === 10) newlineCount += 1;
  }
  const lineStarts = new Int32Array(newlineCount + 1);
  lineStarts[0] = 0;
  let writeIdx = 1;
  for (let i = 0; i < lf.length; i++) {
    if (lf.charCodeAt(i) === 10) {
      lineStarts[writeIdx++] = i + 1;
    }
  }
  cachedSelectionLineIndex = { raw: fullMarkdown, lf, lineStarts };
  return cachedSelectionLineIndex;
}

function binarySearchLineAtOffset(lineStarts: Int32Array, maxLen: number, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, maxLen));
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lineStarts[mid] <= clamped) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hi + 1;
}

/**
 * Map a plain-text selection inside `WysiwygCanvas` back to accurate 1-based line numbers
 * in the real `.md` document (accounting for YAML frontmatter lines, blank lines, and Markdown markers).
 */
export function computeMarkdownSelectionLines(
  fullMarkdown: string,
  selectedText: string,
  approxProgressRatio = 0
): { fromLine: number; toLine: number } {
  const trimmedSel = selectedText.trim();
  if (!trimmedSel) return { fromLine: 1, toLine: 1 };

  const { lf, lineStarts } = getOrBuildLineIndex(fullMarkdown);
  const countLinesUpTo = (offset: number): number =>
    binarySearchLineAtOffset(lineStarts, lf.length, offset);

  // 1. Try exact substring match closest to `approxProgressRatio * lf.length`
  // Fast path: search a bounded neighborhood around `targetOffset` first on large documents.
  const targetOffset = Math.floor(Math.max(0, Math.min(1, approxProgressRatio)) * lf.length);
  const stepAdvance = Math.max(1, trimmedSel.length);
  let bestIdx = -1;
  let bestDist = Infinity;

  if (lf.length > 32_768) {
    const radius = Math.max(12_000, Math.min(48_000, Math.floor(lf.length * 0.06)));
    const winStart = Math.max(0, targetOffset - radius);
    const winLimit = Math.min(lf.length, targetOffset + radius);
    let pos = winStart;
    while (pos <= winLimit) {
      const idx = lf.indexOf(trimmedSel, pos);
      if (idx === -1 || idx > winLimit) break;
      const dist = Math.abs(idx - targetOffset);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
      pos = idx + stepAdvance;
    }
    const guaranteedOptimal =
      bestIdx !== -1 &&
      (winStart === 0 || bestDist < targetOffset - winStart) &&
      (winLimit === lf.length || bestDist <= winLimit - targetOffset);
    if (guaranteedOptimal) {
      return {
        fromLine: countLinesUpTo(bestIdx),
        toLine: countLinesUpTo(bestIdx + trimmedSel.length),
      };
    }
    bestIdx = -1;
    bestDist = Infinity;
  }

  let searchPos = 0;
  while (searchPos <= lf.length) {
    const idx = lf.indexOf(trimmedSel, searchPos);
    if (idx === -1) break;
    const dist = Math.abs(idx - targetOffset);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = idx;
    }
    searchPos = idx + stepAdvance;
  }

  if (bestIdx !== -1) {
    const fromLine = countLinesUpTo(bestIdx);
    const toLine = countLinesUpTo(bestIdx + trimmedSel.length);
    return { fromLine, toLine };
  }

  // 2. If Markdown inline formatting (`**bold**`, `*em*`) split the substring, anchor by first & last line fragments
  const selLines = trimmedSel.split('\n').map((l) => l.trim()).filter(Boolean);
  const firstFrag = (selLines[0] ?? trimmedSel).slice(0, 18);
  const lastFrag = (selLines[selLines.length - 1] ?? trimmedSel).slice(-18);

  const firstIdx = firstFrag ? lf.indexOf(firstFrag, Math.max(0, targetOffset - 1200)) : -1;
  const resolvedFirst = firstIdx !== -1 ? firstIdx : firstFrag ? lf.indexOf(firstFrag) : -1;
  if (resolvedFirst !== -1) {
    const fromLine = countLinesUpTo(resolvedFirst);
    const endSearchStart = resolvedFirst + firstFrag.length;
    const lastIdx = lastFrag ? lf.indexOf(lastFrag, endSearchStart) : -1;
    const toLine =
      lastIdx !== -1 && lastIdx - resolvedFirst < trimmedSel.length * 3 + 200
        ? countLinesUpTo(lastIdx + lastFrag.length)
        : fromLine + Math.max(0, selLines.length - 1);
    return { fromLine, toLine };
  }

  // 3. Proportional fallback (including frontmatter lines)
  const totalLines = lineStarts.length;
  const approxFrom = Math.max(1, Math.min(totalLines, Math.round(approxProgressRatio * totalLines) || 1));
  return {
    fromLine: approxFrom,
    toLine: Math.min(totalLines, approxFrom + Math.max(0, selLines.length - 1)),
  };
}
