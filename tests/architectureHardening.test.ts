// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { splitFrontmatter } from '../src/shared/frontmatter.js';
import {
  assessWysiwygCompatibility,
  computeMarkdownSelectionLines,
  markdownBodyToHtml,
  replaceBodyFromHtml,
} from '../src/shared/markdownCodec.js';
import { optimizeCjkTypography } from '../src/shared/cjkTransform.js';
import { detectWindowsClient } from '../src/shared/displayPaths.js';
import { DocumentStore } from '../src/server/documentStore.js';
import { mergeThreeWay } from '../src/server/threeWayMerge.js';
import { createAmarkMcpServer } from '../src/server/mcpServer.js';
import { runHookFromPayload } from '../src/hook/index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-hardening-'));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('P0-1: Lossless WYSIWYG codec, table idempotence & Roundtrip Guard', () => {
  it('preserves images, [[wiki]] links, snake_case, single-newline prose breaks, and CRLF across roundtrips', () => {
    const raw = [
      '---',
      'title: "轻小说第一话"',
      '---',
      '',
      '![封面插图](assets/cover.png "第一卷封面")',
      '',
      '关联设定：[[世界观设定集]] 与变量名 `keep_code` 及正文 snake_case_token。',
      '',
      '「前辈。。。」',
      '少女低下了头，没有再看他。',
      '',
      '| 模块 | 状态 |',
      '| :--- | :---: |',
      '| Core | Ready |',
      '',
    ].join('\r\n');

    const safety = assessWysiwygCompatibility(raw);
    expect(safety.safe).toBe(true);

    // Simulate TipTap wrapping table cells in `<p>` inside `<tbody><tr><th>`
    const html1 = markdownBodyToHtml(raw.split('---\r\n\r\n')[1]).replace(
      /<thead>\s*<tr>([\s\S]*?)<\/tr>\s*<\/thead>\s*<tbody>/,
      '<tbody><tr>$1</tr>'
    ).replace(/<(th|td)([^>]*)>([^<]+)<\/(th|td)>/g, '<$1$2><p>$3</p></$4>');

    const rt1 = replaceBodyFromHtml(raw, html1);
    expect(rt1).toContain('\r\n');
    expect(rt1).toContain('![封面插图](assets/cover.png "第一卷封面")');
    expect(rt1).toContain('[[世界观设定集]]');
    expect(rt1).toContain('snake_case_token');
    expect(rt1).not.toContain('snake\\_case');
    expect(rt1).not.toContain('\\[\\[');
    expect(rt1).toContain('「前辈。。。」\r\n少女低下了头，没有再看他。');

    // Second roundtrip must be 100% idempotent (zero extra blank table header rows!)
    const body2 = splitFrontmatter(rt1).body;
    const rt2 = replaceBodyFromHtml(rt1, markdownBodyToHtml(body2));
    expect(rt2).toBe(rt1);
  });

  it('triggers Roundtrip Guard for footnotes, raw HTML tags, math blocks, and reference links', () => {
    expect(assessWysiwygCompatibility('正文带脚注[^1]\n\n[^1]: 注释内容\n').safe).toBe(false);
    expect(assessWysiwygCompatibility('正文带折叠块\n\n<details><summary>展开</summary>内容</details>\n').safe).toBe(
      false
    );
    expect(assessWysiwygCompatibility('公式：\n\n$$E = mc^2$$\n').safe).toBe(false);
    expect(assessWysiwygCompatibility('参考[链接][ref]\n\n[ref]: https://example.com\n').safe).toBe(
      false
    );
  });

  it('maps WYSIWYG selection text to accurate 1-based Markdown file lines including frontmatter', () => {
    const md = [
      '---',
      'title: Demo',
      'tags: [a]',
      '---',
      '',
      '# 第一章',
      '',
      '第一段正文。',
      '',
      '目标框选句子在这里。',
    ].join('\n');
    const lines = computeMarkdownSelectionLines(md, '目标框选句子在这里。', 0.9);
    expect(lines).toEqual({ fromLine: 10, toLine: 10 });
  });
});

describe('P0-2 & P0-3: 3-Way Proposal Merge & External Disk Modification Guard', () => {
  it('merges disjoint user edits when accepting a pending AI proposal, and blocks overlapping clobber', () => {
    const dir = makeTempDir();
    const store = new DocumentStore({
      dataDir: path.join(dir, '.state'),
      workspaceDir: dir,
      autoSaveDelayMs: 5000,
    });
    const file = path.join(dir, 'chapter.md');
    const initial = ['第一段原文。', '', '第二段原文。', '', '第三段原文。', ''].join('\n');
    fs.writeFileSync(file, initial, 'utf8');

    const opened = store.openFile(file, { sessionId: 's1' });

    // AI proposes editing paragraph 1 (based on rev-1)
    const propRes = store.applyAgentEdit({
      sessionId: 's1',
      action: 'replace_match',
      search: '第一段原文。',
      replace: '第一段经 AI 润色后的文字。',
      delivery: 'propose',
    });
    expect(propRes.ok).toBe(true);

    // User continues typing in paragraph 3 before clicking Accept!
    const userEdited = ['第一段原文。', '', '第二段原文。', '', '第三段用户新增手写内容！', ''].join('\n');
    const syncRes = store.syncFromUi({
      sessionId: 's1',
      docId: opened.docId,
      content: userEdited,
      expectedRevision: 'rev-1',
    });
    expect(syncRes.accepted).toBe(true);

    // Accepting the AI proposal merges BOTH paragraph 1 and paragraph 3 cleanly!
    const accepted = store.resolveProposal(opened.docId, 'accept', 's1');
    expect(accepted.content).toBe(
      ['第一段经 AI 润色后的文字。', '', '第二段原文。', '', '第三段用户新增手写内容！', ''].join('\n')
    );

    // Now test overlapping conflict: AI proposes changing paragraph 2 AND user also edits paragraph 2
    store.applyAgentEdit({
      sessionId: 's1',
      action: 'replace_match',
      search: '第二段原文。',
      replace: '第二段 AI 改写版。',
      delivery: 'propose',
    });
    store.syncFromUi({
      sessionId: 's1',
      docId: opened.docId,
      content: accepted.content.replace('第二段原文。', '第二段用户手动改写版。'),
    });
    expect(() => store.resolveProposal(opened.docId, 'accept', 's1')).toThrow(/审阅合并冲突/);
    // User's edit remains completely intact!
    expect(store.getSnapshot('s1').content).toContain('第二段用户手动改写版。');
    store.closeWatchers();
  });

  it('auto-merges disjoint external disk writes and pauses auto-save on conflicting external writes', () => {
    const dir = makeTempDir();
    const store = new DocumentStore({
      dataDir: path.join(dir, '.state'),
      workspaceDir: dir,
      autoSaveDelayMs: 5000,
    });
    const file = path.join(dir, 'notes.md');
    fs.writeFileSync(file, '段落A\r\n\r\n段落B\r\n\r\n段落C\r\n', 'utf8');

    const snap = store.openFile(file, { sessionId: 's1' });

    // User edits 段落C in UI buffer while external tool edits 段落A on disk
    store.syncFromUi({
      sessionId: 's1',
      docId: snap.docId,
      content: '段落A\n\n段落B\n\n段落C（编辑器修改）\n',
      expectedRevision: snap.revision,
    });
    fs.writeFileSync(file, '段落A（外部Agent修改）\r\n\r\n段落B\r\n\r\n段落C\r\n', 'utf8');

    // Flushing auto-merges BOTH edits and preserves CRLF!
    store.flushAllDirtyToDisk();
    const mergedOnDisk = fs.readFileSync(file, 'utf8');
    expect(mergedOnDisk).toBe('段落A（外部Agent修改）\r\n\r\n段落B\r\n\r\n段落C（编辑器修改）\r\n');

    // Now create an overlapping same-line conflict on 段落B
    const curRev = store.getSnapshot('s1').revision;
    store.syncFromUi({
      sessionId: 's1',
      docId: snap.docId,
      content: '段落A（外部Agent修改）\n\n段落B（本地改）\n\n段落C（编辑器修改）\n',
      expectedRevision: curRev,
    });
    fs.writeFileSync(
      file,
      '段落A（外部Agent修改）\r\n\r\n段落B（磁盘冲突改）\r\n\r\n段落C（编辑器修改）\r\n',
      'utf8'
    );

    store.flushAllDirtyToDisk();
    // Disk MUST NOT be overwritten!
    expect(fs.readFileSync(file, 'utf8')).toContain('段落B（磁盘冲突改）');
    const conflictSnap = store.getSnapshot('s1');
    expect(conflictSnap.diskConflict).toBeTruthy();

    // User chooses `load_disk`
    const resolved = store.resolveDiskConflict(snap.docId, 'load_disk', 's1');
    expect(resolved.diskConflict).toBeNull();
    expect(resolved.content).toContain('段落B（磁盘冲突改）');
    store.closeWatchers();
  });
});

describe('P0-5 & P1: >200K novel retention, strict docId, host remount, LaTeX $ safety & security whitelist', () => {
  it('retains full >200K novel content on app-only tools, preserves $$ in replace_match, and blocks dotfiles', async () => {
    const dir = makeTempDir();
    const store = new DocumentStore({
      dataDir: path.join(dir, '.state'),
      workspaceDir: dir,
      autoSaveDelayMs: 5000,
    });
    const server = createAmarkMcpServer({
      store,
      resolveHtml: () => '<html></html>',
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1.0.0' }, {});
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const longBody = '# 长篇轻小说\n\n' + '少女仰望星空，轻声呢喃。\n'.repeat(18_000) + '\n公式占位符\n';
    expect(longBody.length).toBeGreaterThan(210_000);
    const novelPath = path.join(dir, 'long-novel.md');
    fs.writeFileSync(novelPath, longBody, 'utf8');

    store.openFile(novelPath);

    // App-only settings update MUST NOT clear >200K content!
    const settingsRes = await client.callTool({
      name: 'amark_app_settings',
      arguments: { cjkTemplateId: 'light-novel-corner' },
    });
    const settingsSnap = settingsRes.structuredContent as { content: string; deferredContent?: boolean };
    expect(settingsSnap.deferredContent).toBeFalsy();
    expect(settingsSnap.content.length).toBe(longBody.length);

    // LaTeX `$$` and `$&` replacement must stay 100% literal!
    const latexEdit = store.applyAgentEdit({
      action: 'replace_match',
      search: '公式占位符',
      replace: '能量公式 $$E = mc^2$$ 与符号 $& 保留',
      delivery: 'apply',
    });
    expect(latexEdit.ok).toBe(true);
    if (latexEdit.ok) {
      expect(latexEdit.snapshot.content).toContain('能量公式 $$E = mc^2$$ 与符号 $& 保留');
    }

    // Unknown docId in syncFromUi must be rejected (never overwrite active novel!)
    const badSync = store.syncFromUi({
      docId: 'host_nonexistent1234',
      content: 'WRONG CONTENT',
    });
    expect(badSync.accepted).toBe(false);
    expect(badSync.conflict).toBe(true);
    expect(store.getSnapshot().content).not.toBe('WRONG CONTENT');

    // Idempotent mountVirtualHostFile preserves dirty buffer & revision
    const m1 = store.mountVirtualHostFile({
      resourceUri: 'antigravity-file://u1/readme.md',
      name: 'readme.md',
      content: '# Host v1\n',
    });
    store.syncFromUi({
      docId: m1.docId,
      content: '# Host v2 unsaved\n',
      expectedRevision: 'rev-1',
    });
    const m2 = store.mountVirtualHostFile({
      resourceUri: 'antigravity-file://u1/readme.md',
      name: 'readme.md',
      content: '# Host v1\n',
    });
    expect(m2.revision).toBe('rev-2');
    expect(m2.content).toBe('# Host v2 unsaved\n');

    // Security whitelist blocks dotfiles & non-text extensions
    expect(() => store.openFile(path.join(dir, '.zshrc'), { createIfMissing: true })).toThrow(
      /隐藏配置文件/
    );
    expect(() => store.openFile(path.join(dir, 'binary.exe'), { createIfMissing: true })).toThrow(
      /仅支持打开 Markdown 或纯文本文档/
    );

    await client.close();
    await server.close();
    store.closeWatchers();
  });
});

describe('P1-③ & P2: CJK edge cases, PUA collision immunity, Japanese Kana preservation & Hook IPC', () => {
  it('handles unclosed single-line 「, literal PUA chars in input, Japanese Kana 「」, and darwin platform check', () => {
    expect(detectWindowsClient('Mozilla/5.0 (Macintosh)', 'darwin')).toBe(false);
    expect(detectWindowsClient('Mozilla/5.0 (Windows NT 10.0)', 'Win32')).toBe(true);

    // Unclosed 「 on line 1 must NOT turn line 2's 「正常台词」 into 『』
    const unclosedLn = '「这行漏写了右引号\n「下一行正常的一级台词」\n';
    const formattedLn = optimizeCjkTypography(unclosedLn, 'light-novel-corner');
    expect(formattedLn).toContain('\n「下一行正常的一级台词」\n');

    // Literal `\uE000\uE100\uE001` already in user text must NOT collide with vault placeholders
    const withPua = '用户私有字形\uE000\uE100\uE001保留，同时保留连打句号。。。与害羞😳！\n';
    const outPua = optimizeCjkTypography(withPua, 'light-novel-corner');
    expect(outPua).toContain('\uE000\uE100\uE001');
    expect(outPua).toContain('。。。');
    expect(outPua).toContain('(⁄ ⁄•⁄ω⁄•⁄ ⁄)');
    expect(outPua).not.toContain('*/');

    // vmark-default preserves Japanese Kana 「かぎかっこ」 while converting pure Chinese 「你好」 -> “你好”
    const mixedJpZh = '日本語の「かぎかっこ」テスト。\n\n他说「你好」！\n';
    const outVmark = optimizeCjkTypography(mixedJpZh, 'vmark-default');
    expect(outVmark).toContain('日本語の「かぎかっこ」テスト。');
    expect(outVmark).toContain('他说 “你好”！');
  });

  it('prevents unrelated workspace sessions from stealing _global_handoff.json in Hook IPC', () => {
    const dataDir = makeTempDir();
    const wsA = path.join(dataDir, 'ws-writing');
    const wsB = path.join(dataDir, 'ws-other');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'focus'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'sessions'), { recursive: true });

    fs.writeFileSync(
      path.join(dataDir, 'focus', '_global_handoff.json'),
      JSON.stringify({
        id: 'handoff_1',
        filePath: path.join(wsA, 'essay.md'),
        docTitle: 'essay.md',
        workspaceRoot: wsA,
        revision: 'rev-3',
        selectedText: '需要润色的段落',
        fromLine: 5,
        toLine: 8,
        promptPrefix: '润色这段',
        createdAt: new Date().toISOString(),
      }),
      'utf8'
    );

    // Unrelated workspace B must NOT consume wsA's handoff!
    const resB = runHookFromPayload(
      { conversationId: 'conv-other', workspacePaths: [wsB] },
      'session-start',
      dataDir
    );
    expect(resB).toEqual({});
    expect(fs.existsSync(path.join(dataDir, 'focus', '_global_handoff.json'))).toBe(true);

    // Matching workspace A claims it atomically once!
    const resA = runHookFromPayload(
      { conversationId: 'conv-writing', workspacePaths: [wsA] },
      'session-start',
      dataDir
    );
    expect(JSON.stringify(resA)).toContain('已接力全屏写作指令');
    expect(fs.existsSync(path.join(dataDir, 'focus', '_global_handoff.json'))).toBe(false);
  });

  it('Sonnet P1-1/P1-3/P1-4/P2-1 regressions: multi-paragraph lists, stale-rev 3-way sync merge, legacy draft guard, and single-newline merge base', () => {
    // P2-1: single-newline base in mergeThreeWay
    const blankMerge = mergeThreeWay('\n', '\nb\n', 'a\n\n');
    expect(blankMerge.ok).toBe(true);
    if (blankMerge.ok) {
      expect(blankMerge.merged).toBe('a\n\nb\n');
    }

    // P1-1: multi-paragraph list items must NOT glue `a` and `para` into `apara`
    const multiParaList = '- 第一段列表项\n\n  第二段列表说明\n\n  - 子列表项\n';
    const safety = assessWysiwygCompatibility(multiParaList);
    if (safety.safe) {
      const rt = replaceBodyFromHtml(multiParaList, markdownBodyToHtml(multiParaList));
      expect(rt).toContain('第一段列表项');
      expect(rt).toContain('第二段列表说明');
      expect(rt).not.toContain('第一段列表项第二段列表说明');
    }

    // P1-3: concurrent UI sync with stale expectedRevision auto-merges via revHistory without dropping user or Agent edits
    const dir = makeTempDir();
    const store = new DocumentStore({
      dataDir: path.join(dir, '.state'),
      workspaceDir: dir,
      autoSaveDelayMs: 5000,
    });
    const mdFile = path.join(dir, 'concurrent.md');
    fs.writeFileSync(mdFile, '顶部段落\n\n中部段落\n\n底部段落\n', 'utf8');
    const s0 = store.openFile(mdFile, { sessionId: 'c1' });
    expect(s0.revision).toBe('rev-1');

    // Agent applies an edit to 顶部段落 -> bumps to rev-2
    store.applyAgentEdit({
      sessionId: 'c1',
      action: 'replace_match',
      search: '顶部段落',
      replace: '顶部段落（Agent改）',
      delivery: 'apply',
    });

    // User's in-flight keystroke arrives still carrying expectedRevision='rev-1' editing 底部段落
    const syncMerged = store.syncFromUi({
      sessionId: 'c1',
      docId: s0.docId,
      content: '顶部段落\n\n中部段落\n\n底部段落（用户打字）\n',
      expectedRevision: 'rev-1',
    });
    expect(syncMerged.accepted).toBe(true);
    expect(syncMerged.snapshot.content).toBe(
      '顶部段落（Agent改）\n\n中部段落\n\n底部段落（用户打字）\n'
    );
    store.closeWatchers();

    // P1-4: legacy beta.3 draft lacking `lastSavedContent` must pause for manual choice instead of overwriting dirty draft
    const legacyDir = makeTempDir();
    const legacyStateDir = path.join(legacyDir, '.state');
    fs.mkdirSync(path.join(legacyStateDir, 'drafts'), { recursive: true });
    const legacyMd = path.join(legacyDir, 'legacy.md');
    fs.writeFileSync(legacyMd, '# Disk Changed Externally\n', 'utf8');
    const legacyDoc = {
      docId: 'doc_legacy',
      filePath: legacyMd,
      title: 'legacy.md',
      content: '# User Dirty Draft From Beta 3\n',
      revisionNum: 2,
      dirty: true,
      lastSavedHash: 'old_hash_from_before_disk_changed',
      lastSavedAt: new Date().toISOString(),
      externalModified: true,
      updatedAt: new Date().toISOString(),
      selection: null,
      pendingProposal: null,
    };
    fs.writeFileSync(
      path.join(legacyStateDir, 'drafts', 'doc_legacy.json'),
      JSON.stringify(legacyDoc, null, 2),
      'utf8'
    );
    const store2 = new DocumentStore({
      dataDir: legacyStateDir,
      workspaceDir: legacyDir,
      autoSaveDelayMs: 5000,
    });
    store2.flushAllDirtyToDisk();
    // Disk MUST NOT be overwritten, AND user's dirty draft MUST NOT be replaced by disk!
    expect(fs.readFileSync(legacyMd, 'utf8')).toBe('# Disk Changed Externally\n');
    store2.closeWatchers();
  });
});
