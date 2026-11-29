import { formatMarkdownChecked } from './vmarkCjk/cjkFormatter/index.js';
import {
  DEFAULT_CJK_FORMATTING,
  type CJKFormattingSettings,
} from './vmarkCjk/cjkFormatter/types.js';
import { findProtectedRegions } from './vmarkCjk/cjkFormatter/markdownParser.js';
import {
  extractFormattableSegments,
  reconstructText,
} from './vmarkCjk/cjkFormatter/segments.js';
import { detectTableBlocks, formatTableBlock } from './vmarkCjk/cjkFormatter/formatterTables.js';
import { verifyIntegrity } from './vmarkCjk/cjkFormatter/integrity.js';
import { HALF_TO_FULL } from './vmarkCjk/cjkMaps.js';
import {
  convertAppleEmojiToJapaneseSymbols,
  convertCornerQuotesToCurly,
  createLightNovelVaultSession,
  finalizeLightNovelSegment,
  stripHardEmdashSpacing,
} from './lightNovelRules.js';
import {
  formatJapaneseProseSegment,
  type JapaneseTypographyMode,
} from './japaneseRules.js';
import type { TypographyTemplateId } from './protocol.js';

const CJK_RE = '[\u4e00-\u9fff\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]';

function overFormattableSegmentsWithoutTables(
  content: string,
  rewrite: (segment: string) => string
): string {
  const regions = findProtectedRegions(content);
  const segments = extractFormattableSegments(content, regions).map((segment) => ({
    ...segment,
    text: rewrite(segment.text),
  }));
  return reconstructText(content, segments, regions);
}

/**
 * Rewrite unprotected Markdown prose segments while keeping fenced/inline code,
 * frontmatter, URLs, math, HTML tags, character references, AND GFM table pipes safe.
 */
function overFormattableSegments(
  content: string,
  rewrite: (segment: string) => string
): string {
  const protectedRegions = findProtectedRegions(content);
  const tableBlocks = detectTableBlocks(content, protectedRegions);
  if (tableBlocks.length === 0) {
    return overFormattableSegmentsWithoutTables(content, rewrite);
  }

  let out = '';
  let cursor = 0;
  for (const block of tableBlocks) {
    if (block.start > cursor) {
      out += overFormattableSegmentsWithoutTables(content.slice(cursor, block.start), rewrite);
    }
    out += formatTableBlock(
      content.slice(block.start, block.end),
      DEFAULT_CJK_FORMATTING,
      {},
      (cellSlice) => overFormattableSegmentsWithoutTables(cellSlice, rewrite)
    );
    cursor = block.end;
  }
  if (cursor < content.length) {
    out += overFormattableSegmentsWithoutTables(content.slice(cursor), rewrite);
  }
  return out;
}

export interface TypographyTemplate {
  id: TypographyTemplateId;
  name: string;
  description: string;
  settings: CJKFormattingSettings;
}

export const VMARK_DEFAULT_TEMPLATE: TypographyTemplate = {
  id: 'vmark-default',
  name: 'VMark 标准中文排版',
  description: '继承自 VMark 的标准中西文混排间距、全半角标点归一与智能弯引号配对算法',
  settings: DEFAULT_CJK_FORMATTING,
};

export const LIGHT_NOVEL_CORNER_SETTINGS: CJKFormattingSettings = {
  ...DEFAULT_CJK_FORMATTING,
  quoteStyle: 'corner',
  cjkCornerQuotes: true,
  cjkNestedQuotes: true,
  cjkParenthesisSpacing: false,
  quoteSpacing: false,
  singleQuoteSpacing: false,
  emdashSpacing: false,
  consecutivePunctuationLimit: 0,
};

export const LIGHT_NOVEL_CORNER_TEMPLATE: TypographyTemplate = {
  id: 'light-novel-corner',
  name: '轻小说 · 直角引号「」',
  description:
    '使用「」/『』直角引号体系，无条件保留连打句号（。。。）、日系颜文字与单色符号（♡/■/☆/♪），并将苹果彩色图像 Emoji 转写为日系单色文字符号或颜文字',
  settings: LIGHT_NOVEL_CORNER_SETTINGS,
};

export const CLEAN_NO_SPACE_SETTINGS: CJKFormattingSettings = {
  ...DEFAULT_CJK_FORMATTING,
  cjkEnglishSpacing: false,
  cjkParenthesisSpacing: false,
  currencySpacing: false,
  slashSpacing: false,
  emdashSpacing: false,
  quoteSpacing: false,
  singleQuoteSpacing: false,
  quoteStyle: 'curly',
  cjkCornerQuotes: false,
  cjkNestedQuotes: false,
};

export const CLEAN_NO_SPACE_TEMPLATE: TypographyTemplate = {
  id: 'clean-no-space',
  name: '新媒体 · 无物理硬空格',
  description: '修正中文标点与弯引号“”，但不向原稿插入中西文或破折号物理硬空格（仅保留视觉字距）',
  settings: CLEAN_NO_SPACE_SETTINGS,
};

export const ENGLISH_PROSE_SETTINGS: CJKFormattingSettings = {
  ...CLEAN_NO_SPACE_SETTINGS,
  fullwidthPunctuation: false,
  fullwidthParentheses: false,
  fullwidthBrackets: false,
  ellipsisNormalization: true,
  dashConversion: true,
  smartQuoteConversion: true,
  quoteStyle: 'curly',
};

export const ENGLISH_PROSE_TEMPLATE: TypographyTemplate = {
  id: 'english-prose',
  name: '英文出版排版 · 智能引号与破折号',
  description:
    '专为英文写作设计：智能转换英文弯引号 “...” / ‘...’（识别 don’t / ’90s 撇号）、破折号 -- → — 与省略号 ... → …，不触碰半角逗号句号',
  settings: ENGLISH_PROSE_SETTINGS,
};

export const JA_STANDARD_SETTINGS: CJKFormattingSettings = {
  ...CLEAN_NO_SPACE_SETTINGS,
  quoteStyle: 'corner',
  cjkCornerQuotes: true,
  cjkNestedQuotes: true,
};

export const JA_STANDARD_TEMPLATE: TypographyTemplate = {
  id: 'ja-standard',
  name: '日本語・標準組版（JTF / Web記事）',
  description:
    '遵循日本 JTF 标准：读点「、」归一、半角假名浊点合成、二倍破折号「――」(U+2015)、偶数省略号「……」、钩括弧「」/『』，不强插和欧硬空格',
  settings: JA_STANDARD_SETTINGS,
};

export const JA_NOVEL_TEMPLATE: TypographyTemplate = {
  id: 'ja-novel',
  name: '日本語・小説／文芸組版（JIS / Pixiv）',
  description:
    '遵循 JIS X 4051 与商业文库/Pixiv/カクヨム规范：在日语标准组版基础上，自动补齐「！？　」后全角空、3连中黑转「……」、对话行首去缩进并保护振假名ルビ',
  settings: JA_STANDARD_SETTINGS,
};

export const BUILTIN_TYPOGRAPHY_TEMPLATES: Record<TypographyTemplateId, TypographyTemplate> = {
  'vmark-default': VMARK_DEFAULT_TEMPLATE,
  'light-novel-corner': LIGHT_NOVEL_CORNER_TEMPLATE,
  'clean-no-space': CLEAN_NO_SPACE_TEMPLATE,
  'english-prose': ENGLISH_PROSE_TEMPLATE,
  'ja-standard': JA_STANDARD_TEMPLATE,
  'ja-novel': JA_NOVEL_TEMPLATE,
};

const STRUCTURAL_DELIMITERS = ['[^', '<!--', '```', '~~~', '$$', '[[', '`'] as const;

function hasIdenticalStructuralDelimiters(before: string, after: string): boolean {
  for (const pat of STRUCTURAL_DELIMITERS) {
    if (before.split(pat).length !== after.split(pat).length) {
      return false;
    }
  }
  return true;
}

function runLightNovelPipeline(markdown: string): string {
  // Step 1: Convert glossy Apple color bitmap emojis -> monochrome Japanese symbols/kaomoji inside unprotected prose
  const emojiNormalized = overFormattableSegments(markdown, convertAppleEmojiToJapaneseSymbols);

  // Verify Markdown structural delimiters (`[^`, `<!--`, ``` , `~~~`, `$$`, `[[`, `` ` ``) survived emoji replacement
  if (!hasIdenticalStructuralDelimiters(markdown, emojiNormalized)) {
    return markdown;
  }

  // Step 2: Shield `。。+` runs and Japanese kaomoji with a collision-free document-wide PUA vault
  const vaultSession = createLightNovelVaultSession(emojiNormalized);
  const shielded = overFormattableSegments(emojiNormalized, vaultSession.shield);

  // Step 3: Run VMark checked formatter with corner-quote rules (`verifyIntegrity` runs against `shielded`)
  const { text: formattedShielded, refused } = formatMarkdownChecked(
    shielded,
    LIGHT_NOVEL_CORNER_SETTINGS,
    { preserveTwoSpaceHardBreaks: true }
  );
  if (refused) {
    return markdown;
  }

  // Step 4: Finalize standalone corner quotes (`“……”` / `"。。。"`), nested `『』`, and em-dash spacing before restoring tokens
  const finalizedShielded = overFormattableSegments(formattedShielded, finalizeLightNovelSegment);
  const postIntegrity = verifyIntegrity(shielded, finalizedShielded);
  const safeShielded = postIntegrity.ok ? finalizedShielded : formattedShielded;

  // Step 5: Restore shielded `。。。` and kaomoji tokens losslessly and verify skeleton against `emojiNormalized`
  const restored = vaultSession.restore(safeShielded);
  return verifyIntegrity(emojiNormalized, restored).ok ? restored : markdown;
}

function runCleanNoSpacePipeline(markdown: string): string {
  const firstPass = formatMarkdownChecked(markdown, CLEAN_NO_SPACE_SETTINGS, {
    preserveTwoSpaceHardBreaks: true,
  });
  if (firstPass.refused) {
    return markdown;
  }
  const curlyConverted = overFormattableSegments(firstPass.text, (seg) =>
    convertCornerQuotesToCurly(seg, { preserveJapaneseKana: false })
  );
  const secondPass = formatMarkdownChecked(curlyConverted, CLEAN_NO_SPACE_SETTINGS, {
    preserveTwoSpaceHardBreaks: true,
  });
  if (secondPass.refused) {
    return firstPass.text;
  }
  const dashCleaned = overFormattableSegments(secondPass.text, stripHardEmdashSpacing);
  return verifyIntegrity(markdown, dashCleaned).ok ? dashCleaned : secondPass.text;
}

function runVmarkDefaultPipeline(markdown: string): string {
  const firstPass = formatMarkdownChecked(markdown, DEFAULT_CJK_FORMATTING, {
    preserveTwoSpaceHardBreaks: true,
  });
  if (firstPass.refused) {
    return markdown;
  }
  const curlyConverted = overFormattableSegments(firstPass.text, (seg) =>
    convertCornerQuotesToCurly(seg, { preserveJapaneseKana: true })
  );
  if (curlyConverted === firstPass.text) {
    return firstPass.text;
  }
  const secondPass = formatMarkdownChecked(curlyConverted, DEFAULT_CJK_FORMATTING, {
    preserveTwoSpaceHardBreaks: true,
  });
  if (secondPass.refused || !verifyIntegrity(markdown, secondPass.text).ok) {
    return firstPass.text;
  }
  return secondPass.text;
}

function formatEnglishProseSegment(segment: string): string {
  if (!segment) return segment;

  // Shield bare URLs (`https://...`, `www....`), GFM table separator rows (`|--|--|`),
  // reference-style link definitions (`[id]: url "title"`), and CLI long flags (`--force`)
  // using a dynamic PUA vault so quotes/dashes inside them are never altered!
  const vault: string[] = [];
  let puaBase = 0xe600;
  while (segment.includes(String.fromCharCode(puaBase)) && puaBase < 0xf700) {
    puaBase += 0x40;
  }
  const mask = (m: string): string => {
    const tok = `\uE001${String.fromCharCode(puaBase + vault.length)}\uE002`;
    vault.push(m);
    return tok;
  };

  let s = segment
    .replace(/^[ \t]*\[[^\^\]\r\n]+\]:[ \t]+\S+.*$/gm, mask)
    .replace(/^[ \t]*\|[ \t:|-]+\|[ \t]*$/gm, mask)
    .replace(
      /\b(?:https?:\/\/|www\.)(?:[^\s<>)"']|'(?=[A-Za-z0-9/_~%#?&=+-]))+(?:\([^\s<>)]*\)(?:[^\s<>)"']|'(?=[A-Za-z0-9/_~%#?&=+-]))*)*/gi,
      (rawUrl) => {
        const trailingPunct = rawUrl.match(/[.,;:!?]+$/)?.[0] ?? '';
        const coreUrl = trailingPunct ? rawUrl.slice(0, -trailingPunct.length) : rawUrl;
        return mask(coreUrl) + trailingPunct;
      }
    )
    .replace(/(?<=^|[\s(])--(?=[A-Za-z0-9][\w-]*)/g, mask);

  // 1. Standard 3-dot ellipsis -> horizontal ellipsis `…` (avoiding 4+ dot leaders)
  s = s.replace(/(?<!\.)\.{3}(?!\.)/g, '…');

  // 2. Double hyphen `--` -> typographic em-dash `—` (avoiding `---` rules, `-->` arrows, or pipe table cells)
  s = s.replace(/(?<![-|])--(?![->|])/g, '—');

  // 3. Smart curly double quotes `“` / `”` (skipping backslash-escaped `\"`)
  s = s.replace(/(?<!\\)"/g, (_match, offset: number, str: string) => {
    const prev = offset > 0 ? str[offset - 1] : '';
    const isOpening = offset === 0 || /[\s([{\u2014\u2013\u2018-]/.test(prev);
    return isOpening ? '“' : '”';
  });

  // 4. Smart apostrophes & single quotes `‘` / `’`:
  // 4a. Intra-word contractions & possessives (`don't`, `it's`, `writer's`) + `'n'` (`rock 'n' roll`)
  s = s.replace(/(?<=[A-Za-z0-9])'(?=[A-Za-z0-9])/g, '’');
  s = s.replace(/(?<=\s)'([nN])'(?=\s)/g, '’$1’');
  // 4b. Decade abbreviations (`'90s`, `'20s`) & classic apheresis (`'tis`, `'twas`, `'cause`, `'em`, `'bout`, `'til`)
  s = s.replace(
    /(?<=^|[\s([{"“\u2014\u2013])'(?=\d{2}s?\b|(?:tis|twas|twere|twill|cause|em|neath|round|bout|til)\b)/gi,
    '’'
  );
  // 4c. Remaining single quotes: opening `‘` after whitespace/open-punct, closing/possessive `’` otherwise
  s = s.replace(/(?<!\\)'/g, (_match, offset: number, str: string) => {
    const prev = offset > 0 ? str[offset - 1] : '';
    const next = offset + 1 < str.length ? str[offset + 1] : '';
    const isOpening =
      (offset === 0 || /[\s([{"“\u2014\u2013-]/.test(prev)) &&
      Boolean(next) &&
      !/\s/.test(next);
    return isOpening ? '‘' : '’';
  });

  // Restore shielded tokens
  for (let i = 0; i < vault.length; i++) {
    const tok = `\uE001${String.fromCharCode(puaBase + i)}\uE002`;
    s = s.split(tok).join(vault[i]);
  }
  return s;
}

function runEnglishProsePipeline(markdown: string): string {
  const formatted = overFormattableSegments(markdown, formatEnglishProseSegment);
  if (!hasIdenticalStructuralDelimiters(markdown, formatted)) {
    return markdown;
  }
  return verifyIntegrity(markdown, formatted).ok ? formatted : markdown;
}

function runJapanesePipeline(markdown: string, mode: JapaneseTypographyMode): string {
  const formatted = overFormattableSegments(markdown, (seg) =>
    formatJapaneseProseSegment(seg, mode)
  );
  if (!hasIdenticalStructuralDelimiters(markdown, formatted)) {
    return markdown;
  }
  return verifyIntegrity(markdown, formatted).ok ? formatted : markdown;
}

/**
 * Template-driven typography optimization entry point with structural integrity guard.
 * Supports `vmark-default`, `light-novel-corner`, `clean-no-space`, `english-prose`, `ja-standard`, and `ja-novel`.
 */
export function optimizeCjkTypography(
  markdown: string,
  templateId: TypographyTemplateId | string = VMARK_DEFAULT_TEMPLATE.id
): string {
  switch (templateId) {
    case 'light-novel-corner':
      return runLightNovelPipeline(markdown);
    case 'clean-no-space':
      return runCleanNoSpacePipeline(markdown);
    case 'english-prose':
      return runEnglishProsePipeline(markdown);
    case 'ja-standard':
      return runJapanesePipeline(markdown, 'ja-standard');
    case 'ja-novel':
      return runJapanesePipeline(markdown, 'ja-novel');
    case 'vmark-default':
    default:
      return runVmarkDefaultPipeline(markdown);
  }
}

/**
 * Full VMark CJK typography formatting pipeline with structural integrity guard.
 * Protects YAML frontmatter, code blocks, inline code, URLs, math, and tables.
 */
export function formatCjkFull(
  markdown: string,
  settings: CJKFormattingSettings = DEFAULT_CJK_FORMATTING
): string {
  if (settings === DEFAULT_CJK_FORMATTING) {
    return optimizeCjkTypography(markdown, VMARK_DEFAULT_TEMPLATE.id);
  }
  const { text, refused } = formatMarkdownChecked(markdown, settings, {
    preserveTwoSpaceHardBreaks: true,
  });
  if (refused) {
    return markdown;
  }
  return text;
}

/**
 * Narrow spacing transform using VMark's protected-region segmentation.
 */
export function formatCjkSpacing(markdown: string): string {
  const out = overFormattableSegments(markdown, (segment) =>
    segment
      .replace(new RegExp(`(${CJK_RE})([A-Za-z0-9])`, 'g'), '$1 $2')
      .replace(new RegExp(`([A-Za-z0-9])(${CJK_RE})`, 'g'), '$1 $2')
  );
  return verifyIntegrity(markdown, out).ok ? out : markdown;
}

/**
 * Narrow half-width -> full-width punctuation transform using VMark's protected-region segmentation.
 */
export function formatCjkPunctuation(markdown: string): string {
  const out = overFormattableSegments(markdown, (segment) => {
    let result = segment;
    for (const [half, full] of Object.entries(HALF_TO_FULL)) {
      const escaped = half.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      result = result
        .replace(new RegExp(`(${CJK_RE})${escaped}`, 'g'), `$1${full}`)
        .replace(new RegExp(`${escaped}(${CJK_RE})`, 'g'), `${full}$1`);
    }
    return result;
  });
  return verifyIntegrity(markdown, out).ok ? out : markdown;
}
