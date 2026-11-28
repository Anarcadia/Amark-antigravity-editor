import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';
import TurndownService from 'turndown';
import { tables } from '@joplin/turndown-plugin-gfm';
import { joinFrontmatter, splitFrontmatter } from './frontmatter.js';

const mdToHtmlProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeStringify, { allowDangerousHtml: true });

/**
 * Convert Markdown body (without frontmatter) into Tiptap-compatible HTML.
 * Converts remark-gfm task list items into Tiptap `<ul data-type="taskList">` / `<li data-type="taskItem">`.
 */
export function markdownBodyToHtml(markdownBody: string): string {
  if (!markdownBody.trim()) return '<p></p>';
  let html = String(mdToHtmlProcessor.processSync(markdownBody));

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
  return html;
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
  });

  td.use(tables);

  td.addRule('strikethrough', {
    filter: ['del', 's'],
    replacement: (content) => `~~${content}~~`,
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
        (node as Element).querySelector?.('input[type="checkbox"]') !== null),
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

  // Unwrap Tiptap table colgroup / clean trailing whitespace inside cells
  td.addRule('tiptapParagraphInLi', {
    filter: (node) =>
      node.nodeName === 'P' &&
      node.parentNode !== null &&
      node.parentNode.nodeName === 'LI',
    replacement: (content) => content.trim(),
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
 * Full-document helper preserving YAML frontmatter while replacing body via HTML.
 */
export function replaceBodyFromHtml(originalMarkdown: string, html: string): string {
  const split = splitFrontmatter(originalMarkdown);
  const nextBody = htmlToMarkdownBody(html);
  return joinFrontmatter(split.frontmatter, nextBody, split.eol, split.bom);
}
