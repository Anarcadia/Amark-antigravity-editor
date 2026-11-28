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

/**
 * Full VMark CJK typography formatting pipeline with structural integrity guard.
 * Protects YAML frontmatter, code blocks, inline code, URLs, math, and tables.
 */
export function formatCjkFull(
  markdown: string,
  settings: CJKFormattingSettings = DEFAULT_CJK_FORMATTING
): string {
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
