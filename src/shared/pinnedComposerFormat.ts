import { formatWorkspaceRelativePath } from './displayPaths.js';
import type { LocaleId, PinnedQuote } from './protocol.js';

export interface FormatComposedPinnedParams {
  quotes: PinnedQuote[];
  leadNote?: string;
  workspaceRoot?: string;
  locale?: LocaleId;
}

function formatVisualBadge(visualSource: PinnedQuote['visualSource'], locale: LocaleId): string {
  if (visualSource === 'canvas') {
    return locale === 'en' ? ' · Canvas' : locale === 'ja' ? ' · Canvas' : ' · Canvas';
  }
  if (visualSource === 'mermaid') {
    return ' · Mermaid';
  }
  return '';
}

function toMarkdownBlockquote(text: string): string {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n');
}

/**
 * Assemble ordered inline quotes and interspersed user notes into a clean Markdown message
 * suitable for direct chat submission via `mcpApp.sendMessage`.
 */
export function formatComposedPinnedMessage(params: FormatComposedPinnedParams): string {
  const { quotes, leadNote, workspaceRoot = '', locale = 'zh-CN' } = params;
  const segments: string[] = [];

  const cleanLead = typeof leadNote === 'string' ? leadNote.trim() : '';
  if (cleanLead) {
    segments.push(cleanLead);
  }

  for (const q of quotes) {
    const docLabel = q.filePath
      ? formatWorkspaceRelativePath(q.filePath, workspaceRoot)
      : q.docTitle;
    const visualTag = formatVisualBadge(q.visualSource, locale);
    const header = `> 📌 **${docLabel}** (L${q.fromLine}-L${q.toLine}, ${q.revision}${visualTag})`;
    const body = toMarkdownBlockquote(q.text);
    segments.push(`${header}\n${body}`);

    const cleanNote = typeof q.note === 'string' ? q.note.trim() : '';
    if (cleanNote) {
      segments.push(cleanNote);
    }
  }

  return segments.join('\n\n');
}
