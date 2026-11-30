import { describe, expect, it } from 'vitest';
import {
  cleanHeadingDisplayText,
  computeDocumentStats,
  extractMarkdownToc,
  findActiveTocIndexByLine,
} from '../src/shared/documentStatsAndToc.js';
import { getShortcutLabels } from '../src/shared/displayPaths.js';

describe('Document real-time stats & TOC outline engine', () => {
  it('counts mixed CJK, Kana, Hangul, and Latin words while excluding YAML frontmatter and URL noise', () => {
    const md = [
      '---',
      'title: Deep Dive into Agentic Editors',
      'author: Shipboard',
      'source: https://example.com/should/not/be/counted/in/words',
      '---',
      '',
      '# 序章：Agentic Editor 架构演进',
      '',
      '这是一段包含 don\'t 与 state-of-the-art 的混合段落，かな漢字と한글も含む。',
      '',
      '![本地架构图](https://img.chuanban.cc/assets/2026/11/super-long-path-segment-12345/diagram.webp)',
      '',
      '---',
      '',
      '参阅 [官方文档](https://docs.example.org/v2/guide/getting-started?utm_source=test) 获取详情。',
    ].join('\n');

    const stats = computeDocumentStats(md, '包含 state-of-the-art 的混合');
    // Frontmatter URL/words must not leak into body counts:
    // Heading: 序章(2) + Agentic(1) + Editor(1) + 架构演进(4) => 6 CJK, 2 Latin
    // Para 1: 这是一段包含(6) + don't(1) + 与(1) + state-of-the-art(1) + 的混合段落(5) + かな漢字と(5) + 한글(2) + も含む(3) => 22 CJK, 2 Latin
    // Image alt: 本地架构图(5) => 5 CJK, 0 Latin (URL ignored!)
    // Para 2: 参阅(2) + 官方文档(4) + 获取详情(4) => 10 CJK, 0 Latin (URL ignored!)
    expect(stats.cjkChars).toBe(43);
    expect(stats.latinWords).toBe(4);
    expect(stats.totalUnits).toBe(47);
    expect(stats.paragraphs).toBe(4); // horizontal rule `---` is excluded from paragraph count
    expect(stats.lines).toBe(15);
    expect(stats.underOneMinute).toBe(true);
    expect(stats.readingMinutes).toBe(1);
    // Selection: 包含(2) + state-of-the-art(1) + 的混合(3) = 6
    expect(stats.selectionUnits).toBe(6);
  });

  it('computes multi-minute reading time and empty document zero state accurately', () => {
    const emptyStats = computeDocumentStats('---\ntitle: Empty\n---\n   \n');
    expect(emptyStats.totalUnits).toBe(0);
    expect(emptyStats.readingMinutes).toBe(0);
    expect(emptyStats.underOneMinute).toBe(false);

    // 4,200 CJK chars -> ~10 minutes at 420 chars/min
    const longCjk = '文'.repeat(4200);
    const longStats = computeDocumentStats(longCjk);
    expect(longStats.cjkChars).toBe(4200);
    expect(longStats.underOneMinute).toBe(false);
    expect(longStats.readingMinutes).toBe(10);
  });

  it('extracts ATX & Setext headings with exact frontmatter line offsets while ignoring code fences and HTML comments', () => {
    const md = [
      '---',
      'note_id: 189804649',
      'tags: [clipping]',
      '---',
      '',
      '# 第一章：总览 ##',
      '',
      '```python',
      '# Python comment inside backtick fence - NOT a heading',
      '## Neither is this',
      '```',
      '',
      '~~~markdown',
      '### Heading inside tilde fence - NOT a heading',
      '~~~',
      '',
      '<!--',
      '## Commented out draft section',
      '-->',
      '',
      '第二节 Setext 标题',
      '------------------',
      '',
      '---',
      '',
      '### **第三节** [参考链接](https://example.com) ｜漢字《かんじ》 <ruby>未来<rt>みらい</rt></ruby> `API`',
    ].join('\n');

    const toc = extractMarkdownToc(md);
    expect(toc.map((h) => ({ level: h.level, text: h.text, line: h.lineNumber, idx: h.headingIndex }))).toEqual([
      { level: 1, text: '第一章：总览', line: 6, idx: 0 },
      { level: 2, text: '第二节 Setext 标题', line: 21, idx: 1 },
      { level: 3, text: '第三节 参考链接 漢字 未来 API', line: 26, idx: 2 },
    ]);

    expect(findActiveTocIndexByLine(toc, 1)).toBe(-1);
    expect(findActiveTocIndexByLine(toc, 6)).toBe(0);
    expect(findActiveTocIndexByLine(toc, 19)).toBe(0);
    expect(findActiveTocIndexByLine(toc, 21)).toBe(1);
    expect(findActiveTocIndexByLine(toc, 25)).toBe(1);
    expect(findActiveTocIndexByLine(toc, 30)).toBe(2);
  });

  it('preserves exact line offsets even when YAML frontmatter is empty', () => {
    const md = ['---', '---', '# 首章标题', '', '正文'].join('\n');
    const toc = extractMarkdownToc(md);
    expect(toc).toHaveLength(1);
    expect(toc[0]?.lineNumber).toBe(3);
    expect(cleanHeadingDisplayText('==重点== ~~旧版~~ _斜体_')).toBe('重点 旧版 斜体');
  });

  it('exposes platform-appropriate TOC keyboard shortcut labels', () => {
    expect(getShortcutLabels(false).tocOutline).toBe('⌘⇧O');
    expect(getShortcutLabels(true).tocOutline).toBe('Ctrl+Shift+O');
  });

  it('processes a 120,000+ character long manuscript well within frame/debounce budget', () => {
    const chapter = [
      '## 章节标题：长文零卡顿性能基准测试',
      '',
      '在长篇非虚构写作与深度调研报告中，编辑器底栏的实时字数统计与章节大纲解析绝不能阻塞每一次按键上屏与中文输入法组词。'.repeat(
        18
      ),
      '',
      '### 子节：Hybrid Bilingual Benchmark with `CodeMirror 6` and `ProseMirror`',
      '',
      'Long-form editing requires sub-millisecond keystroke responsiveness across macOS and Windows side panes. '.repeat(
        12
      ),
      '',
    ].join('\n');

    const hugeDoc = `---\ntitle: Benchmark\n---\n\n${chapter.repeat(55)}`;
    expect(hugeDoc.length).toBeGreaterThan(120_000);

    const t0 = performance.now();
    const stats = computeDocumentStats(hugeDoc);
    const toc = extractMarkdownToc(hugeDoc);
    const elapsedMs = performance.now() - t0;

    expect(toc.length).toBe(110);
    expect(stats.totalUnits).toBeGreaterThan(60_000);
    expect(elapsedMs).toBeLessThan(150);
  });

  it('prevents ReDoS catastrophic backtracking on unclosed Markdown links and pathological bracket runs (P0-1)', () => {
    const adversarial = [
      `正在输入未闭合链接 [官方文档](https://${'a'.repeat(25_000)}`,
      '['.repeat(20_000),
      `[nested](${'(abc'.repeat(8_000)}`,
      '日々（々）の記録 𠀀',
    ].join('\n');

    const t0 = performance.now();
    const stats = computeDocumentStats(adversarial, adversarial.slice(0, 15_000));
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(80);
    // Iteration mark `々` (x2) + `日々の記録` (4) + `𠀀` (1) + `正在输入未闭合链接` (9) + `官方文档` (4) = 20 CJK chars
    expect(stats.cjkChars).toBe(20);
  });

  it('ignores # inside $$ math blocks, raw HTML blocks, and 4-space indented code blocks (P1-7 / P2-9)', () => {
    const md = [
      '# 真实标题一',
      '',
      '$$',
      '# 数学公式内的注释不应进大纲',
      'x = 1',
      '$$',
      '',
      '<div class="callout">',
      '## HTML 容器内的井号不应进顶层大纲',
      '</div>',
      '',
      '    indented_code_line = 1',
      '---',
      '',
      '## 真实标题二',
    ].join('\n');

    const toc = extractMarkdownToc(md);
    expect(toc.map((t) => ({ level: t.level, text: t.text, idx: t.headingIndex }))).toEqual([
      { level: 1, text: '真实标题一', idx: 0 },
      { level: 2, text: '真实标题二', idx: 1 },
    ]);
  });
});
