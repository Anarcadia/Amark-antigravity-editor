/**
 * @vitest-environment jsdom
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, describe, expect, it } from 'vitest';
import { DocumentStore } from '../src/server/documentStore.js';
import { computeMarkdownSelectionLines } from '../src/shared/markdownCodec.js';
import { CJKLetterSpacing } from '../src/ui/extensions/cjkLetterSpacing/plugin.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-perf-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Large-document selection & CJK decoration performance guards', () => {
  it('supports content-free selection-only syncFromUi without mutating revision or dumping drafts', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const docPath = path.join(root, 'novel.md');
    const initialBody = '# 第一章\n\n这是一段超长轻小说测试正文。\n';
    fs.writeFileSync(docPath, initialBody, 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: root });
    const snap0 = store.openFile(docPath, { sessionId: 'sess-perf' });
    expect(snap0.revision).toBe('rev-1');

    const res = store.syncFromUi({
      sessionId: 'sess-perf',
      docId: snap0.docId,
      selection: {
        text: '这是一段超长轻小说测试正文。',
        isEmpty: false,
        fromLine: 3,
        toLine: 3,
        mode: 'wysiwyg',
      },
    });

    expect(res.accepted).toBe(true);
    expect(res.conflict).toBe(false);
    expect(res.revision).toBe('rev-1');
    expect(res.dirty).toBe(false);

    const snap1 = store.getSnapshot('sess-perf');
    expect(snap1.content).toBe(initialBody);
    expect(snap1.selection?.text).toBe('这是一段超长轻小说测试正文。');
    expect(snap1.selection?.fromLine).toBe(3);

    store.closeWatchers();
  });

  it('locates selection lines accurately on 500k-char multi-chapter CJK documents via cached binary index', () => {
    const para = '「赛博潜行者在霓虹雨夜里穿过第七街区的防火墙，抬头望向高耸入云的轨道电梯。」\n\n';
    const blocks: string[] = ['---\ntitle: Cyber Diver\n---\n\n'];
    for (let i = 1; i <= 12_000; i++) {
      if (i === 7500) {
        blocks.push('「这是第7500段独一无二的锚点台词，用来验证二分行号索引。\n跨行第二句台词结束。」\n\n');
      } else {
        blocks.push(para);
      }
    }
    const hugeMd = blocks.join('');
    expect(hugeMd.length).toBeGreaterThan(450_000);

    // Warm up line index + run 40 consecutive lookups
    const first = computeMarkdownSelectionLines(
      hugeMd,
      '这是第7500段独一无二的锚点台词，用来验证二分行号索引。\n跨行第二句台词结束。',
      7500 / 12_000
    );
    const expectedFromLine = 5 + (7500 - 1) * 2;
    expect(first).toEqual({ fromLine: expectedFromLine, toLine: expectedFromLine + 1 });

    const t0 = performance.now();
    for (let k = 0; k < 40; k++) {
      const res = computeMarkdownSelectionLines(hugeMd, para.trim(), 0.62);
      expect(res.fromLine).toBeGreaterThan(10_000);
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(80);
  });

  it('switches CJKLetterSpacing from inline spans to zero-span CSS container class above threshold', () => {
    let spacingEnabled = true;

    const shortEditor = new Editor({
      extensions: [
        StarterKit,
        CJKLetterSpacing.configure({
          isEnabled: () => spacingEnabled,
          maxInlineDecorationDocSize: 200,
        }),
      ],
      content: '<p>短文章保留精细的逐段中日文字距装饰。</p>',
    });

    expect(shortEditor.view.dom.querySelectorAll('.cjk-spacing').length).toBeGreaterThan(0);
    expect(shortEditor.view.dom.classList.contains('cjk-spacing-doc-fallback')).toBe(false);
    shortEditor.destroy();

    const longCjkHtml = `<p>${'「超长轻小说段落，标点符号不会再把整本书切碎成五万个内联节点。」'.repeat(20)}</p>`;
    const longCjkEditor = new Editor({
      extensions: [
        StarterKit,
        CJKLetterSpacing.configure({
          isEnabled: () => spacingEnabled,
          maxInlineDecorationDocSize: 200,
        }),
      ],
      content: longCjkHtml,
    });

    expect(longCjkEditor.view.dom.querySelectorAll('.cjk-spacing').length).toBe(0);
    expect(longCjkEditor.view.dom.classList.contains('cjk-spacing-doc-fallback')).toBe(true);

    // Toggling off clears the fallback class cleanly
    spacingEnabled = false;
    longCjkEditor.view.dispatch(longCjkEditor.state.tr.setMeta('cjkSpacingToggle', false));
    expect(longCjkEditor.view.dom.classList.contains('cjk-spacing-doc-fallback')).toBe(false);
    longCjkEditor.destroy();

    spacingEnabled = true;
    const longEnglishHtml = `<p>${'Pure English prose paragraphs should never gain wide CJK letter spacing. '.repeat(12)}</p>`;
    const longEnEditor = new Editor({
      extensions: [
        StarterKit,
        CJKLetterSpacing.configure({
          isEnabled: () => spacingEnabled,
          maxInlineDecorationDocSize: 200,
        }),
      ],
      content: longEnglishHtml,
    });
    expect(longEnEditor.view.dom.querySelectorAll('.cjk-spacing').length).toBe(0);
    expect(longEnEditor.view.dom.classList.contains('cjk-spacing-doc-fallback')).toBe(false);
    longEnEditor.destroy();
  });
});
