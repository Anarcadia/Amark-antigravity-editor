// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { describe, expect, it } from 'vitest';
import {
  htmlToMarkdownBody,
  markdownBodyToHtml,
  replaceBodyFromHtml,
} from '../src/shared/markdownCodec.js';
import { splitFrontmatter } from '../src/shared/frontmatter.js';
import { computeDocumentStats } from '../src/shared/documentStatsAndToc.js';
import { ObsidianCalloutBlockquote } from '../src/ui/extensions/obsidianCallout.js';
import { MarkdownCodeBlock } from '../src/ui/extensions/markdownCodeBlock.js';
import { MarkdownImage } from '../src/ui/extensions/markdownImage.js';
import {
  RawMarkdownBlock,
  RawMarkdownInline,
  parseFootnoteDefinitions,
} from '../src/ui/extensions/markdownPassthrough.js';

function createTestEditor(bodyMarkdown: string, hostEl: HTMLElement): Editor {
  return new Editor({
    element: hostEl,
    extensions: [
      StarterKit.configure({
        blockquote: false,
        codeBlock: false,
      }),
      ObsidianCalloutBlockquote,
      MarkdownCodeBlock,
      MarkdownImage,
      RawMarkdownBlock.configure({
        getMediaContext: () => ({ locale: 'zh-CN' }),
      }),
      RawMarkdownInline.configure({
        getMediaContext: () => ({ locale: 'zh-CN' }),
      }),
    ],
    content: markdownBodyToHtml(bodyMarkdown),
  });
}

describe('Obsidian Footnotes Lossless Protection, Structured End-of-Doc Rendering & Inline Edit (v0.4.1)', () => {
  it('preserves all Obsidian footnote variants byte-for-byte on Windows CRLF files without silent GFM orphan deletion', () => {
    const crlfLines = [
      '---',
      'title: Obsidian 迁移文献笔记',
      'tags: [research, footnotes]',
      '---',
      '',
      '# 脚注稳定性与完整性回归验证',
      '',
      '正文包含文献链接脚注[^1]与紧邻纯文本脚注[^2]，配置说明[^cfg]，裸网址来源[^src]，多段落缩进脚注[^multi]，混合公式注释脚注[^mix]，附图脚注[^img]，空首行脚注[^empty]，含空格标签[^note 1]。',
      '',
      '此外还有数学上标公式 $x^[2] + y^[n]$ 与 Obsidian 原生行内脚注^[行内注释支持 `arr[0]`、[官网](https://obsidian.md) 及裸链接 https://example.com]。',
      '',
      '> [!note] 引用块内的脚注',
      '> Callout 正文引用[^callout-fn]',
      '> [^callout-fn]: Callout 内部带参考链接 https://help.obsidian.md',
      '',
      '```markdown',
      '[^fake]: 代码块里的伪脚注绝不能被误转为胶囊',
      '```',
      '',
      '[^1]: 参考 [Obsidian 官方帮助](https://help.obsidian.md/Editing+and+formatting/Basic+formatting+syntax#Footnotes) 与 [[双链笔记|核心索引]]。',
      '[^2]: 紧挨着带链接脚注的纯文本第二条（绝不可连坐消失）。',
      '',
      '[^cfg]: 请检查工作区根目录下的 `settings.json` 与 `mcp_config.json` 配置。',
      '',
      '[^src]: 原始数据报告见 https://example.com/2026/annual-report.pdf。',
      '',
      '[^multi]: 第一段说明文字',
      '\t单 Tab 缩进的第二行续文',
      '',
      '    空行后四空格缩进的第二段落（含 https://example.org）',
      '',
      '[^mix]: 公式推导 $$E = mc^2$$ <!-- 作者内部校对备注 -->',
      '',
      '[^img]: 参见架构附图 ![架构图](assets/arch.png)',
      '',
      '[^empty]:',
      '    首行留空、次行缩进书写的注释内容 https://obsidian.md',
      '',
      '[^note 1]: Obsidian 非标含空格脚注标签与链接 https://obsidian.md/plugins',
      '',
    ];
    const originalCrlfDoc = crlfLines.join('\r\n');
    const { body } = splitFrontmatter(originalCrlfDoc);

    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const editor = createTestEditor(body, hostEl);

    try {
      // Every single end-of-document footnote definition MUST be rendered in the DOM (zero dropped items!)
      const renderedDefIds = Array.from(
        hostEl.querySelectorAll('[data-amark-fn-def-id]')
      ).map((el) => el.getAttribute('data-amark-fn-def-id'));

      expect(renderedDefIds).toEqual([
        'callout-fn',
        '1',
        '2',
        'cfg',
        'src',
        'multi',
        'mix',
        'img',
        'empty',
        'note 1',
      ]);

      // Code block fake footnote stays untouched inside `<code>`
      expect(hostEl.textContent).toContain('[^fake]: 代码块里的伪脚注绝不能被误转为胶囊');

      // Math `$x^[2] + y^[n]$` stays math_inline, NOT misclassified as Obsidian inline footnote
      const mathSpans = Array.from(hostEl.querySelectorAll('.vmark-raw-inline.is-math_inline'));
      expect(mathSpans.some((el) => el.textContent?.includes('x^[2] + y^[n]'))).toBe(true);

      // Obsidian `^[...]` inline footnote renders cleanly
      const inlineFnSpans = Array.from(
        hostEl.querySelectorAll('.vmark-raw-inline.is-footnote_inline')
      );
      expect(inlineFnSpans).toHaveLength(1);

      // 100% lossless CRLF roundtrip back to disk
      const savedCrlfDoc = replaceBodyFromHtml(originalCrlfDoc, editor.getHTML());
      expect(savedCrlfDoc).toBe(originalCrlfDoc);
    } finally {
      editor.destroy();
      hostEl.remove();
    }
  });

  it('renders structured clickable links/code/wikilinks, syncs hover tooltips, flashes on bidirectional jump, and supports inline editing', () => {
    const md = [
      '正文结论[^1]以及补充说明^[原始行内注]。',
      '',
      '[^1]: 详见 [Obsidian 指南](https://help.obsidian.md) 中的 `footnotes` 章节与 [[知识库|本地笔记]]。',
      '[^2]: 第二条纯文本注释。',
      '',
    ].join('\n');

    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const editor = createTestEditor(md, hostEl);

    try {
      // 1. Structured card elements: link, inline code, wikilink, badge count
      const badge = hostEl.querySelector('.vmark-raw-badge.is-footnote-badge');
      expect(badge?.textContent).toBe('脚注 · 2');

      const linkEl = hostEl.querySelector('.vmark-footnote-item a.vmark-footnote-link') as HTMLAnchorElement | null;
      expect(linkEl).not.toBeNull();
      expect(linkEl?.href).toBe('https://help.obsidian.md/');
      expect(linkEl?.textContent).toBe('Obsidian 指南');

      const codeEl = hostEl.querySelector('.vmark-footnote-item code.vmark-footnote-code');
      expect(codeEl?.textContent).toBe('footnotes');

      const wikiEl = hostEl.querySelector('.vmark-footnote-item .vmark-footnote-wikilink');
      expect(wikiEl?.textContent).toBe('本地笔记');

      // 2. Hover tooltip on in-text `[^1]` contains the resolved end-of-doc summary
      const refEl = hostEl.querySelector('[data-amark-fn-ref-id="1"]') as HTMLElement | null;
      expect(refEl).not.toBeNull();
      expect(refEl?.title).toContain('Obsidian 指南');
      expect(refEl?.title).toContain('本地笔记');

      // 3. Bidirectional click flash highlight (`ref -> def` and `def backref -> ref`)
      const defEl = hostEl.querySelector('[data-amark-fn-def-id="1"]') as HTMLElement | null;
      expect(defEl).not.toBeNull();
      refEl?.click();
      expect(defEl?.classList.contains('is-fn-flash')).toBe(true);

      const backBtn = defEl?.querySelector('.vmark-footnote-backref') as HTMLButtonElement | null;
      expect(backBtn).not.toBeNull();
      backBtn?.click();
      expect(refEl?.classList.contains('is-fn-flash')).toBe(true);

      // 4. Inline edit of end-of-document footnote block via Edit button
      const editBtn = hostEl.querySelector('.vmark-footnote-edit-btn') as HTMLButtonElement | null;
      expect(editBtn).not.toBeNull();
      editBtn?.click();

      const textarea = hostEl.querySelector('textarea.vmark-footnote-editor') as HTMLTextAreaElement | null;
      expect(textarea).not.toBeNull();
      textarea!.value = '[^1]: 更新后的第一条注释 https://obsidian.md\n[^2]: 更新后的第二条注释。';
      const doneBtn = hostEl.querySelector('.vmark-footnote-btn.is-primary') as HTMLButtonElement | null;
      doneBtn?.click();

      // 5. Inline edit of Obsidian `^[...]` inline footnote via double-click + Enter
      const inlineFn = hostEl.querySelector('.vmark-raw-inline.is-footnote_inline') as HTMLElement | null;
      expect(inlineFn).not.toBeNull();
      inlineFn?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const inlineInput = hostEl.querySelector('input.vmark-footnote-inline-input') as HTMLInputElement | null;
      expect(inlineInput).not.toBeNull();
      inlineInput!.value = '修改后的行内注';
      inlineInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      const updatedMd = htmlToMarkdownBody(editor.getHTML());
      expect(updatedMd).toBe(
        [
          '正文结论[^1]以及补充说明^[修改后的行内注]。',
          '',
          '[^1]: 更新后的第一条注释 https://obsidian.md',
          '[^2]: 更新后的第二条注释。',
          '',
        ].join('\n')
      );
    } finally {
      editor.destroy();
      hostEl.remove();
    }
  });

  it('parses multi-line footnote definitions and counts footnote prose words without counting link ref definitions', () => {
    const parsed = parseFootnoteDefinitions(
      '[^alpha]: 第一行\n    第二行缩进\n\n    第二段落\n[^beta]: 紧随条目'
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0].id).toBe('alpha');
    expect(parsed[0].plainSummary).toContain('第一行 第二行缩进 第二段落');
    expect(parsed[1].id).toBe('beta');

    const stats = computeDocumentStats(
      '正文四字[^1]。\n\n[^1]: 脚注六个汉字\n\n[ref-id]: https://example.com/very/long/url/ignored\n'
    );
    // 正文四字(4) + 脚注六个汉字(6) = 10 CJK chars; `[ref-id]: https://...` ignored!
    expect(stats.cjkChars).toBe(10);
    expect(stats.latinWords).toBe(0);
  });
});
