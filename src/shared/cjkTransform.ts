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
import { HALF_TO_FULL } from './vmarkCjk/cjkMaps.js';

const CJK_RE = '[\u4e00-\u9fff\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]';

function overFormattableSegments(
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

export interface TypographyTemplate {
  id: string;
  name: string;
  description: string;
  settings: CJKFormattingSettings;
  customSegmentTransform?: (segment: string) => string;
}

export const VMARK_DEFAULT_TEMPLATE: TypographyTemplate = {
  id: 'vmark-default',
  name: 'VMark 标准中文排版',
  description: '继承自 VMark 的标准中西文混排间距、全半角标点归一与智能引号配对算法',
  settings: DEFAULT_CJK_FORMATTING,
};

export const BUILTIN_TYPOGRAPHY_TEMPLATES: Record<string, TypographyTemplate> = {
  [VMARK_DEFAULT_TEMPLATE.id]: VMARK_DEFAULT_TEMPLATE,
};

/**
 * Template-driven CJK typography optimization entry point with structural integrity guard.
 * Currently applies the default VMark algorithm while reserving template & custom segment script hooks.
 */
export function optimizeCjkTypography(
  markdown: string,
  templateId: string = VMARK_DEFAULT_TEMPLATE.id
): string {
  const tpl = BUILTIN_TYPOGRAPHY_TEMPLATES[templateId] ?? VMARK_DEFAULT_TEMPLATE;
  const { text, refused } = formatMarkdownChecked(markdown, tpl.settings, {
    preserveTwoSpaceHardBreaks: true,
  });
  const baseFormatted = refused ? markdown : text;
  if (!tpl.customSegmentTransform) {
    return baseFormatted;
  }
  const transformed = overFormattableSegments(baseFormatted, tpl.customSegmentTransform);
  const verify = formatMarkdownChecked(transformed, tpl.settings, {
    preserveTwoSpaceHardBreaks: true,
  });
  return verify.refused ? baseFormatted : transformed;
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
  return overFormattableSegments(markdown, (segment) =>
    segment
      .replace(new RegExp(`(${CJK_RE})([A-Za-z0-9])`, 'g'), '$1 $2')
      .replace(new RegExp(`([A-Za-z0-9])(${CJK_RE})`, 'g'), '$1 $2')
  );
}

/**
 * Narrow half-width -> full-width punctuation transform using VMark's protected-region segmentation.
 */
export function formatCjkPunctuation(markdown: string): string {
  return overFormattableSegments(markdown, (segment) => {
    let result = segment;
    for (const [half, full] of Object.entries(HALF_TO_FULL)) {
      const escaped = half.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      result = result
        .replace(new RegExp(`(${CJK_RE})${escaped}`, 'g'), `$1${full}`)
        .replace(new RegExp(`${escaped}(${CJK_RE})`, 'g'), `${full}$1`);
    }
    return result;
  });
}
