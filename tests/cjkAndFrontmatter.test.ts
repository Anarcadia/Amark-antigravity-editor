import { describe, expect, it } from 'vitest';
import { joinFrontmatter, splitFrontmatter } from '../src/shared/frontmatter.js';
import { htmlToMarkdownBody, markdownBodyToHtml } from '../src/shared/markdownCodec.js';
import {
  formatCjkFull,
  formatCjkPunctuation,
  formatCjkSpacing,
  optimizeCjkTypography,
} from '../src/shared/cjkTransform.js';
import { DocumentStore } from '../src/server/documentStore.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

describe('Typography templates: light-novel-corner & clean-no-space', () => {
  it('light-novel-corner converts straight/curly quotes to 「」/『』, preserves 。。。, shields kaomoji & monochrome symbols', () => {
    const input = [
      '她小声嘀咕："笨蛋。。。你刚才明明说了\'绝对不逃\'的吧？！"',
      '',
      '“他说“绝对没问题”的时候我就觉得不妙。。。”',
      '',
      '"。。。"',
      '',
      '前辈叹了口气(´・ω・｀)，递过纸条(〃\'▽\'〃)♡，整个人瘫倒_(:з」∠)_，旁边写着伏字■■■与音符♪♫(档案2020-2025年)。',
    ].join('\n');

    const out = optimizeCjkTypography(input, 'light-novel-corner');
    expect(out).toContain('她小声嘀咕：「笨蛋。。。你刚才明明说了『绝对不逃』的吧？！」');
    expect(out).toContain('「他说『绝对没问题』的时候我就觉得不妙。。。」');
    expect(out).toContain('\n「。。。」\n');
    expect(out).toContain('(´・ω・｀)');
    expect(out).toContain("(〃'▽'〃)♡");
    expect(out).toContain('_(:з」∠)_');
    expect(out).toContain('伏字■■■与音符♪♫');
    // Normal prose parentheses still become fullwidth CJK parentheses
    expect(out).toContain('（档案 2020-2025 年）');
  });

  it('light-novel-corner deterministically converts Apple color bitmap emojis into Japanese monochrome symbols/kaomoji while skipping code', () => {
    const input = [
      '好感度上升❤️💕，黑块伏字⬛⬜，闪光✨⭐，哼歌🎵🎶！',
      '表情测试：喜欢🥰、爆笑😂、大哭😭、生气😡、委屈🥺、流汗😅、点赞👍🏻、未知贴纸🚀。',
      '代码保护：`const raw = "❤️⬛😂。。。";`',
    ].join('\n');

    const out = optimizeCjkTypography(input, 'light-novel-corner');
    expect(out).toContain('好感度上升♡♡♡，黑块伏字■□，闪光☆★，哼歌♪♫！');
    expect(out).toContain(
      "表情测试：喜欢(〃'▽'〃)♡、爆笑(≧▽≦)、大哭(T_T)、生气(╬▔皿▔)、委屈(´；ω；｀)、流汗(￣▽￣;)、点赞(￣▽￣)b、未知贴纸☆。"
    );
    expect(out).toContain('`const raw = "❤️⬛😂。。。";`');
    // Idempotence: running a second time produces identical output
    expect(optimizeCjkTypography(out, 'light-novel-corner')).toBe(out);
  });

  it('clean-no-space normalizes Chinese punctuation & curly quotes without inserting physical spaces', () => {
    const input = '「你好」,使用AI写作"工具"(新版2026)--支持Markdown排版!';
    const out = optimizeCjkTypography(input, 'clean-no-space');
    expect(out).toBe('“你好”，使用AI写作“工具”（新版2026）——支持Markdown排版！');
  });

  it('supports lossless quote switching back to vmark-default and integrates with DocumentStore cjk_format', () => {
    const lnDraft = '他说「你好,AI『前辈』!」';
    const backToVmark = optimizeCjkTypography(lnDraft, 'vmark-default');
    expect(backToVmark).toBe('他说 “你好，AI ‘前辈’！”');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-tpl-test-'));
    try {
      const mdPath = path.join(tmpDir, 'novel.md');
      fs.writeFileSync(mdPath, '少女歪头："欸。。。真的吗❤️"\n', 'utf8');
      const store = new DocumentStore({
        dataDir: path.join(tmpDir, '.state'),
        workspaceDir: tmpDir,
      });
      store.openFile(mdPath);
      store.updateSettings({ cjkTemplateId: 'light-novel-corner' });
      const res = store.applyAgentEdit({
        action: 'cjk_format',
        delivery: 'apply',
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.snapshot.content).toBe('少女歪头：「欸。。。真的吗♡」\n');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
