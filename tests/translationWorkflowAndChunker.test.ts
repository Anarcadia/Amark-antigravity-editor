import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  chunkMarkdownContent,
  chunkMarkdownFile,
  countTranslationUnits,
} from '../src/chunker/index.js';
import { DocumentStore } from '../src/server/documentStore.js';
import { runHookFromPayload } from '../src/hook/index.js';
import { buildQuickAiChatMessage, getMessages } from '../src/shared/i18n/index.js';
import {
  REFINED_STYLE_IDS,
  TRANSLATE_TARGET_LANGUAGES,
  ZH_REFINED_STYLE_PRESETS,
  buildInvisibleDirectiveBlock,
  buildRefinedTranslateVisibleMessage,
} from '../src/shared/translatePresets.js';

describe('Amark Translation Buttons, Invisible Postscript & Bundled amark-translate', () => {
  it('implements Quick Translate visible clean message + UI-locale-locked invisible PreInvocation postscript', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-trans-hook-'));
    const wsDir = path.join(tmpDir, 'ws');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    try {
      const samplePath = path.join(wsDir, 'essay.md');
      fs.writeFileSync(samplePath, '# Scaling Laws\n\nCompute governs capability.\n', 'utf8');

      const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
      const cid = 'conv_quick_translate_test';
      const snap = store.openFile(samplePath, { sessionId: cid });

      // 1. Visible message has ZERO target-language hint or amark_edit boilerplate
      const visibleZh = buildQuickAiChatMessage({
        actionKind: 'quick_translate',
        promptPrefix: '',
        doc: samplePath,
        fromLine: 3,
        toLine: 3,
        revision: snap.revision,
        locale: 'zh-CN',
      });
      expect(visibleZh).toContain('请快速翻译选中段落');
      expect(visibleZh).not.toContain('amark_edit');
      expect(visibleZh).not.toContain('简体中文');

      // 2. Sync with `uiLocale: 'ja'` -> PreInvocation hook injects Japanese target language invisibly!
      store.updateSettings({ locale: 'ja' }, cid);
      store.syncFromUi({
        sessionId: cid,
        docId: snap.docId,
        content: snap.content,
        expectedRevision: snap.revision,
        selection: {
          text: 'Compute governs capability.',
          isEmpty: false,
          fromLine: 3,
          toLine: 3,
          mode: 'wysiwyg',
        },
        forceSelectionInject: true,
        pendingDirective: {
          id: 'dir_ja_001',
          kind: 'quick_translate',
          uiLocale: 'ja',
          targetLang: 'ja',
          createdAt: new Date().toISOString(),
        },
      });

      const hookOut1 = runHookFromPayload(
        {
          conversationId: cid,
          invocationNum: 1,
          workspacePaths: [wsDir],
        },
        'pre-invocation',
        dataDir
      ) as {
        injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
      };
      const sysMsg1 = hookOut1.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
      expect(sysMsg1).toContain('【日本語】');
      expect(sysMsg1).toContain('amark_edit');
      expect(sysMsg1).toContain('replace_selection');

      // 3. One-shot consumption: subsequent normal chat turn does NOT re-inject the quick_translate postscript!
      const hookOut2 = runHookFromPayload(
        {
          conversationId: cid,
          invocationNum: 1,
          workspacePaths: [wsDir],
        },
        'pre-invocation',
        dataDir
      ) as {
        injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
      };
      const sysMsg2 = hookOut2.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
      expect(sysMsg2).not.toContain('クイック翻訳・非表示後置指示');

      // 4. Verify English and Simplified Chinese UI locales lock to English & 简体中文 respectively
      const enBlock = buildInvisibleDirectiveBlock(
        {
          id: 'dir_en_002',
          kind: 'quick_translate',
          uiLocale: 'en',
          targetLang: 'en',
          createdAt: new Date().toISOString(),
        },
        { filePath: samplePath }
      );
      expect(enBlock).toContain('**[English]**');

      const zhBlock = buildInvisibleDirectiveBlock(
        {
          id: 'dir_zh_003',
          kind: 'quick_translate',
          uiLocale: 'zh-CN',
          targetLang: 'zh-CN',
          createdAt: new Date().toISOString(),
        },
        { filePath: samplePath }
      );
      expect(zhBlock).toContain('**【简体中文】**');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exposes zh-CN active + reserved languages in Level 2, all 9 baoyu style presets in Level 3, and exact confirmation prompt', () => {
    const zhLang = TRANSLATE_TARGET_LANGUAGES.find((l) => l.id === 'zh-CN');
    const enLang = TRANSLATE_TARGET_LANGUAGES.find((l) => l.id === 'en');
    const jaLang = TRANSLATE_TARGET_LANGUAGES.find((l) => l.id === 'ja');
    const koLang = TRANSLATE_TARGET_LANGUAGES.find((l) => l.id === 'ko');

    expect(zhLang?.implemented).toBe(true);
    expect(enLang?.implemented).toBe(false);
    expect(jaLang?.implemented).toBe(false);
    expect(koLang?.implemented).toBe(false);

    expect(ZH_REFINED_STYLE_PRESETS).toHaveLength(9);
    expect(ZH_REFINED_STYLE_PRESETS.map((p) => p.id)).toEqual([...REFINED_STYLE_IDS]);

    // Exact modal prompt & 3 choices requested by user
    const zhDict = getMessages('zh-CN');
    expect(zhDict.translate.confirmModalTitle).toBe(
      '此次翻译会在原文档基础上执行覆盖式翻译，可以吗？'
    );
    expect(zhDict.translate.confirmYesBtn).toBe('是');
    expect(zhDict.translate.confirmNewDocBtn).toBe('生成新文档');
    expect(zhDict.translate.confirmNoBtn).toBe('否');

    // Dual-track verification:
    // Track A (Selection): forbids `*-translate/` temp directories and runs inline single-turn polish
    const selOverwriteSys = buildInvisibleDirectiveBlock(
      {
        id: 'dir_sel_1',
        kind: 'refined_selection',
        uiLocale: 'zh-CN',
        targetLang: 'zh-CN',
        styleId: 'elegant',
        deliveryChoice: 'overwrite',
        customGlossary: 'Moat -> 商业护城河',
        createdAt: new Date().toISOString(),
      },
      { filePath: '/ws/essay.md', workspaceRoot: '/ws' }
    );
    expect(selOverwriteSys).toContain('信雅文学（elegant）');
    expect(selOverwriteSys).toContain('严禁创建 `*-translate/` 或 `.amark-translate-runs/` 临时目录');
    expect(selOverwriteSys).toContain('Moat -> 商业护城河');
    expect(selOverwriteSys).toContain('action="replace_selection"');

    // Track B (Full Document): invokes `amark-translate` skill and distinguishes `overwrite` vs `new_file`
    const docNewFileVisible = buildRefinedTranslateVisibleMessage({
      scope: 'document',
      targetLang: 'zh-CN',
      styleId: 'technical',
      deliveryChoice: 'new_file',
      doc: '/ws/architecture.md',
      revision: 'rev-4',
      uiLocale: 'zh-CN',
    });
    expect(docNewFileVisible).toContain('amark-translate');
    expect(docNewFileVisible).toContain('technical');
    expect(docNewFileVisible).toContain('new_file');

    const docNewFileSys = buildInvisibleDirectiveBlock(
      {
        id: 'dir_doc_2',
        kind: 'refined_document',
        uiLocale: 'zh-CN',
        targetLang: 'zh-CN',
        styleId: 'technical',
        deliveryChoice: 'new_file',
        createdAt: new Date().toISOString(),
      },
      { filePath: '/ws/architecture.md', workspaceRoot: '/ws', revision: 'rev-4' }
    );
    expect(docNewFileSys).toContain('new_file');
    expect(docNewFileSys).toContain('amark_open');
    expect(docNewFileSys).toContain('../../bin/chunk.mjs');
  });

  it('chunks long Markdown accurately in pure Node without tearing code fences, tables, or frontmatter', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-chunker-'));
    try {
      const codeFence = '```ts\nconst x = 1;\nconst y = 2;\n```';
      const table = '| Term | Meaning |\n| --- | --- |\n| Agent | 智能体 |';
      const para = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} discusses context engineering.`).join(
        ' '
      );

      const md = [
        '---',
        'title: "The Bitter Lesson Revisited"',
        'url: "https://example.com/post"',
        '---',
        '',
        '# Section One',
        '',
        para,
        '',
        codeFence,
        '',
        '## Section Two',
        '',
        para,
        '',
        table,
      ].join('\r\n');

      const mem = chunkMarkdownContent(md, 420);
      expect(mem.frontmatter).toContain('title: "The Bitter Lesson Revisited"');
      expect(mem.chunks.length).toBeGreaterThanOrEqual(2);
      expect(mem.chunks.join('\n\n')).toContain(codeFence);
      expect(mem.chunks.join('\n\n')).toContain(table);
      expect(countTranslationUnits('AI智能体 Agent 2026')).toBe(6);

      const srcFile = path.join(tmpDir, 'long-post.md');
      const runDir = path.join(tmpDir, 'long-post-translate', 'runs', '20261130-120000');
      fs.writeFileSync(srcFile, md, 'utf8');

      const diskRes = chunkMarkdownFile(srcFile, 420, runDir);
      expect(diskRes.frontmatter).toBe(true);
      expect(diskRes.chunks).toBe(mem.chunks.length);
      expect(fs.existsSync(path.join(runDir, 'chunks', 'frontmatter.md'))).toBe(true);
      expect(fs.existsSync(path.join(runDir, 'chunks', 'chunk-01.md'))).toBe(true);
      expect(fs.existsSync(path.join(runDir, 'chunks', 'chunk-02.md'))).toBe(true);

      // Verify compiled `dist/chunk/index.mjs` or `release/amark/bin/chunk.mjs` CLI when present
      const releaseChunkBin = path.resolve(__dirname, '../release/amark/bin/chunk.mjs');
      const releaseSkillMd = path.resolve(
        __dirname,
        '../release/amark/skills/amark-translate/SKILL.md'
      );
      if (fs.existsSync(releaseChunkBin)) {
        const cliRunDir = path.join(tmpDir, 'cli-run');
        const stdout = execFileSync(
          process.execPath,
          [releaseChunkBin, srcFile, '--max-words', '420', '--output-dir', cliRunDir],
          { encoding: 'utf8' }
        );
        const parsed = JSON.parse(stdout) as { chunks: number; frontmatter: boolean };
        expect(parsed.chunks).toBe(mem.chunks.length);
        expect(parsed.frontmatter).toBe(true);
        expect(fs.existsSync(releaseSkillMd)).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
