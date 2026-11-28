import { describe, expect, it } from 'vitest';
import { joinFrontmatter, splitFrontmatter } from '../src/shared/frontmatter.js';
import { htmlToMarkdownBody, markdownBodyToHtml } from '../src/shared/markdownCodec.js';
import { formatCjkFull, formatCjkPunctuation, formatCjkSpacing } from '../src/shared/cjkTransform.js';

describe('frontmatter lossless roundtrip', () => {
  it('preserves YAML frontmatter keys, comments, and CRLF', () => {
    const raw = '---\r\ntitle: "Hello World"\r\n# keep comment\r\ntags: [a, b]\r\n---\r\n\r\n正文内容\r\n';
    const split = splitFrontmatter(raw);
    expect(split.frontmatter).toBe('title: "Hello World"\n# keep comment\ntags: [a, b]');
    expect(split.eol).toBe('\r\n');
    expect(split.body).toBe('\r\n正文内容\r\n');
    const rejoined = joinFrontmatter(split.frontmatter, split.body, split.eol, split.bom);
    expect(rejoined).toBe(raw);
  });

  it('handles documents without frontmatter', () => {
    const raw = '# Title\n\nParagraph\n';
    const split = splitFrontmatter(raw);
    expect(split.frontmatter).toBeNull();
    expect(joinFrontmatter(split.frontmatter, split.body)).toBe(raw);
  });
});

describe('markdownCodec roundtrip', () => {
  it('preserves GFM tables and task lists through HTML conversion', () => {
    const md = [
      '## 任务清单',
      '',
      '- [x] 完成 Phase 0',
      '- [ ] 完成 Phase 1',
      '',
      '| 模块 | 状态 |',
      '| --- | --- |',
      '| Core | Ready |',
    ].join('\n');

    const html = markdownBodyToHtml(md);
    expect(html).toContain('data-type="taskList"');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('<table>');

    const back = htmlToMarkdownBody(html);
    expect(back).toContain('- [x] 完成 Phase 0');
    expect(back).toContain('- [ ] 完成 Phase 1');
    expect(back).toMatch(/\|\s*模块\s*\|\s*状态\s*\|/);
    expect(back).toMatch(/\|\s*Core\s*\|\s*Ready\s*\|/);
  });
});

describe('VMark native cjkFormatter integration', () => {
  it('formats spacing, punctuation, dashes, ellipsis, and tables while protecting code, URLs, and frontmatter', () => {
    const input = [
      '---',
      'title:测试VMark',
      '---',
      '',
      '使用VMark编辑器在2026年写Markdown,效果很好...真的--很棒!',
      '',
      '链接[参考VMark](https://github.com/xiaolai/vmark)和行内代码`const vmark1="测试"`.',
      '',
      '| 名称 | 说明 |',
      '| --- | --- |',
      '| VMark引擎 | 支持2026年CJK排版,保留表格 |',
      '',
      '```ts',
      'const 测试123 = "hello测试";',
      '```',
    ].join('\n');

    const out = formatCjkFull(input);
    expect(out).toContain('title:测试VMark');
    expect(out).toContain('使用 VMark 编辑器在 2026 年写 Markdown，效果很好……真的 —— 很棒！');
    expect(out).toContain('https://github.com/xiaolai/vmark');
    expect(out).toContain('`const vmark1="测试"`');
    expect(out).toContain('| VMark 引擎 | 支持 2026 年 CJK 排版，保留表格 |');
    expect(out).toContain('const 测试123 = "hello测试";');
  });

  it('supports narrow cjk-spacing and cjk-punctuation on protected segments', () => {
    const out = formatCjkPunctuation('请访问https://example.com,谢谢!');
    expect(out).toBe('请访问https://example.com，谢谢！');
    const out2 = formatCjkSpacing('测试123测试');
    expect(out2).toBe('测试 123 测试');
  });
});
