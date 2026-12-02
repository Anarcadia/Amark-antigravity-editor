// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseUserFileInput } from '../src/shared/pathInputParser.js';
import { DocumentStore } from '../src/server/documentStore.js';
import { WorkspaceHome, type OpenFileUIOptions } from '../src/ui/components/WorkspaceHome.js';
import { I18nProvider } from '../src/ui/i18n.js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-openpath-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseUserFileInput multi-format path & link parser', () => {
  it('recognizes bare filenames including bracketed CJK names without misparsing as Markdown links', () => {
    expect(parseUserFileInput('今日随笔')).toMatchObject({
      kind: 'filename',
      cleaned: '今日随笔',
      lineAnchor: null,
    });
    expect(parseUserFileInput('[p站]银龙作品(番外).md')).toMatchObject({
      kind: 'filename',
      cleaned: '[p站]银龙作品(番外).md',
    });
    expect(parseUserFileInput('[草稿](v1)')).toMatchObject({
      kind: 'filename',
      cleaned: '[草稿](v1)',
    });
  });

  it('unwraps Markdown links, quotes, backticks, file:// URIs, CJK percent-encoding, and #L anchors', () => {
    const mdLink =
      '[issue-D171.md](file:///Users/yunhanbao/Documents/Root/%E7%8E%AF%E7%90%83%20(1)/issue-D171.md#L112-L120)';
    expect(parseUserFileInput(mdLink)).toEqual({
      raw: mdLink,
      cleaned: '/Users/yunhanbao/Documents/Root/环球 (1)/issue-D171.md',
      kind: 'local_path',
      wasFormattedLink: true,
      lineAnchor: { startLine: 112, endLine: 120 },
      obsidianVaultRef: null,
    });

    expect(parseUserFileInput('`"/Users/yunhanbao/Documents/Root/AGENTS.md:45:8"`')).toMatchObject({
      cleaned: '/Users/yunhanbao/Documents/Root/AGENTS.md',
      kind: 'local_path',
      lineAnchor: { startLine: 45 },
    });

    expect(parseUserFileInput('file:///c%3A/Users/bao/Documents/note.md#L9')).toMatchObject({
      cleaned: 'C:/Users/bao/Documents/note.md',
      kind: 'local_path',
      wasFormattedLink: true,
      lineAnchor: { startLine: 9 },
    });
  });

  it('unescapes POSIX terminal backslash escapes and parses IDE / Obsidian / web URLs', () => {
    expect(
      parseUserFileInput('/Users/yunhanbao/Documents/长文章\\ 待分发/笔记\\ \\(1\\).md')
    ).toMatchObject({
      cleaned: '/Users/yunhanbao/Documents/长文章 待分发/笔记 (1).md',
      kind: 'local_path',
    });

    expect(
      parseUserFileInput('vscode://file/Users/yunhanbao/Documents/Wiki/INDEX.md:18:2')
    ).toMatchObject({
      cleaned: '/Users/yunhanbao/Documents/Wiki/INDEX.md',
      kind: 'local_path',
      lineAnchor: { startLine: 18 },
    });

    expect(
      parseUserFileInput('obsidian://open?path=%2FUsers%2Fyunhanbao%2FDocuments%2FWiki%2FINDEX.md')
    ).toMatchObject({
      cleaned: '/Users/yunhanbao/Documents/Wiki/INDEX.md',
      kind: 'local_path',
    });

    expect(parseUserFileInput('obsidian://open?vault=Wiki&file=专题研究%2Ftest.md')).toMatchObject({
      kind: 'local_path',
      obsidianVaultRef: { vault: 'Wiki', file: '专题研究/test.md' },
    });

    expect(parseUserFileInput('https://github.com/org/repo/blob/main/README.md')).toMatchObject({
      kind: 'web_url',
    });
  });
});

describe('DocumentStore.probePathInput & cross-workspace session grant', () => {
  it('distinguishes sub-workspace files, sibling external files, missing .md fallback, directories, and security blocks', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const subWs = path.join(root, '环球智库资讯分析');
    const subWsInner = path.join(subWs, 'weekly');
    const siblingIssueDir = path.join(root, 'issue');
    fs.mkdirSync(subWsInner, { recursive: true });
    fs.mkdirSync(siblingIssueDir, { recursive: true });

    const inWsDoc = path.join(subWs, 'report.md');
    const extIssueDoc = path.join(siblingIssueDir, 'issue-D171-vmark.md');
    const pdfFile = path.join(siblingIssueDir, 'slides.pdf');
    const dotEnvFile = path.join(siblingIssueDir, '.env');
    fs.writeFileSync(inWsDoc, '# Report\n\nLine 3\n', 'utf8');
    fs.writeFileSync(extIssueDoc, '# Issue D171\n\nLine 3\n', 'utf8');
    fs.writeFileSync(pdfFile, '%PDF-1.5', 'utf8');
    fs.writeFileSync(dotEnvFile, 'SECRET=1', 'utf8');

    const store = new DocumentStore({ dataDir });
    store.recordConversationWorkspace('conv-thinktank', subWs);

    // 1. Sibling `Root/issue/...` outside locked `Root/环球智库资讯分析` -> external scope
    const extProbe = store.probePathInput(`${extIssueDoc}#L3`, 'conv-thinktank');
    expect(extProbe.canOpen).toBe(true);
    expect(extProbe.canCreate).toBe(false);
    expect(extProbe.scope).toBe('external');
    expect(extProbe.lineAnchor).toEqual({ startLine: 3 });

    // Opening with allowOutsideWorkspace grants temporary access without altering workspaceRoot
    const openedExt = store.openFile(extProbe.resolvedPath!, {
      sessionId: 'conv-thinktank',
      allowOutsideWorkspace: true,
    });
    expect(openedExt.hasActiveDocument).toBe(true);
    expect(openedExt.isExternalPath).toBe(true);
    expect(openedExt.workspace.workspaceRoot).toBe(path.resolve(subWs));
    expect(openedExt.externalRecentFiles).toContain(extProbe.resolvedPath);

    // 2. Missing `.md` suffix fallback
    const noExtProbe = store.probePathInput(
      path.join(siblingIssueDir, 'issue-D171-vmark'),
      'conv-thinktank'
    );
    expect(noExtProbe.canOpen).toBe(true);
    expect(noExtProbe.appendedMdExt).toBe(true);
    expect(noExtProbe.resolvedPath).toBe(extProbe.resolvedPath);

    // 3. In-workspace path -> workspace scope
    const wsProbe = store.probePathInput(inWsDoc, 'conv-thinktank');
    expect(wsProbe.canOpen).toBe(true);
    expect(wsProbe.canCreate).toBe(false);
    expect(wsProbe.scope).toBe('workspace');

    // 4. Bare filename matching existing file in current directory -> opens instead of colliding
    const sameNameProbe = store.probePathInput('report', 'conv-thinktank');
    expect(sameNameProbe.canOpen).toBe(true);
    expect(sameNameProbe.canCreate).toBe(false);
    expect(sameNameProbe.reasonCode).toBe('existing_same_name_in_dir');

    // 5. Bare brand-new filename -> canCreate: true, canOpen: false
    const newNameProbe = store.probePathInput('new-brief', 'conv-thinktank');
    expect(newNameProbe.canCreate).toBe(true);
    expect(newNameProbe.canOpen).toBe(false);

    // 6. Directories (inside vs outside workspace)
    const inDirProbe = store.probePathInput(subWsInner, 'conv-thinktank');
    expect(inDirProbe.canOpen).toBe(false);
    expect(inDirProbe.canCreate).toBe(false);
    expect(inDirProbe.reasonCode).toBe('is_directory');
    expect(inDirProbe.scope).toBe('workspace');

    const extDirProbe = store.probePathInput(siblingIssueDir, 'conv-thinktank');
    expect(extDirProbe.canOpen).toBe(false);
    expect(extDirProbe.canCreate).toBe(false);
    expect(extDirProbe.reasonCode).toBe('is_directory');
    expect(extDirProbe.scope).toBe('external');

    // 7. Non-existent, unsupported ext, and hidden file
    expect(
      store.probePathInput(path.join(siblingIssueDir, 'ghost.md'), 'conv-thinktank').reasonCode
    ).toBe('not_found');
    expect(store.probePathInput(pdfFile, 'conv-thinktank').reasonCode).toBe('unsupported_ext');
    expect(store.probePathInput(dotEnvFile, 'conv-thinktank').reasonCode).toBe('forbidden_path');

    store.closeWatchers();
  });

  it('resolves partial, leading-slash relative, ancestor-truncated, mouse-clipped, mid-tree, and git-diff paths', () => {
    const tmpBase = makeTempDir();
    const fakeUserRoot = path.join(tmpBase, 'yunhanbao');
    const docsDir = path.join(fakeUserRoot, 'Documents');
    const wsRoot = path.join(docsDir, 'Root');
    const issueDir = path.join(wsRoot, 'issue');
    const deepProjDir = path.join(wsRoot, 'Factory', 'projects', 'Amark-antigravity-editor');
    const wikiDir = path.join(docsDir, 'Wiki');

    fs.mkdirSync(issueDir, { recursive: true });
    fs.mkdirSync(deepProjDir, { recursive: true });
    fs.mkdirSync(wikiDir, { recursive: true });

    const issueDoc = path.join(issueDir, 'issue-D171-vmark-antigravity-mcp-app.md');
    const projReadme = path.join(deepProjDir, 'README.md');
    const wikiIndex = path.join(wikiDir, 'INDEX.md');
    fs.writeFileSync(issueDoc, '# D171\n', 'utf8');
    fs.writeFileSync(projReadme, '# Amark\n', 'utf8');
    fs.writeFileSync(wikiIndex, '# Wiki\n', 'utf8');

    const store = new DocumentStore({ dataDir: path.join(tmpBase, 'data') });
    store.recordConversationWorkspace('conv-root', wsRoot);

    const expectedIssue = path.resolve(issueDoc);
    const expectedProj = path.resolve(projReadme);
    const expectedWiki = path.resolve(wikiIndex);

    // Screenshot 1: `/yunhanbao/Documents/Root/issue/issue-D171-vmark-antigravity-mcp-app.md`
    expect(
      store.probePathInput(
        '/yunhanbao/Documents/Root/issue/issue-D171-vmark-antigravity-mcp-app.md',
        'conv-root'
      )
    ).toMatchObject({
      canOpen: true,
      canCreate: false,
      scope: 'workspace',
      resolvedPath: expectedIssue,
    });

    // Screenshot 2: `/issue/issue-D171-vmark-antigravity-mcp-app.md` (leading slash workspace-relative)
    expect(
      store.probePathInput('/issue/issue-D171-vmark-antigravity-mcp-app.md', 'conv-root')
    ).toMatchObject({
      canOpen: true,
      canCreate: false,
      scope: 'workspace',
      resolvedPath: expectedIssue,
    });

    // Workspace-prefixed (`Root/issue/...` and `/Root/issue/...`) & Documents-prefixed (`/Documents/Root/...`)
    expect(
      store.probePathInput('Root/issue/issue-D171-vmark-antigravity-mcp-app.md', 'conv-root')
        .resolvedPath
    ).toBe(expectedIssue);
    expect(
      store.probePathInput(
        '/Documents/Root/issue/issue-D171-vmark-antigravity-mcp-app.md',
        'conv-root'
      ).resolvedPath
    ).toBe(expectedIssue);

    // Mouse-selection clipped first characters (`unhanbao/Documents/...`, `oot/issue/...`, `ssue/issue-D171...`)
    expect(
      store.probePathInput(
        'unhanbao/Documents/Root/issue/issue-D171-vmark-antigravity-mcp-app.md',
        'conv-root'
      ).resolvedPath
    ).toBe(expectedIssue);
    expect(
      store.probePathInput('oot/issue/issue-D171-vmark-antigravity-mcp-app.md', 'conv-root')
        .resolvedPath
    ).toBe(expectedIssue);
    expect(
      store.probePathInput('ssue/issue-D171-vmark-antigravity-mcp-app.md', 'conv-root')
        .resolvedPath
    ).toBe(expectedIssue);

    // Mid-tree partial subpath (`Amark-antigravity-editor/README.md` skipping `Factory/projects/`)
    // & single-segment leading-slash filename (`/issue-D171-vmark-antigravity-mcp-app.md`)
    expect(
      store.probePathInput('Amark-antigravity-editor/README.md', 'conv-root').resolvedPath
    ).toBe(expectedProj);
    expect(
      store.probePathInput('/issue-D171-vmark-antigravity-mcp-app.md', 'conv-root').resolvedPath
    ).toBe(expectedIssue);

    // Git diff prefix `a/...` and trailing prose punctuation `。` / `）`
    expect(
      store.probePathInput('a/issue/issue-D171-vmark-antigravity-mcp-app.md。）', 'conv-root')
        .resolvedPath
    ).toBe(expectedIssue);

    // Sibling workspace partial path (`/Wiki/INDEX.md` and `Wiki/INDEX`) -> external scope!
    expect(store.probePathInput('/Wiki/INDEX', 'conv-root')).toMatchObject({
      canOpen: true,
      canCreate: false,
      scope: 'external',
      appendedMdExt: true,
      resolvedPath: expectedWiki,
    });

    store.closeWatchers();
  });
});

describe('WorkspaceHome dual-button mutual exclusion UI', () => {
  let hostEl: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    root = createRoot(hostEl);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    hostEl.remove();
  });

  it('keeps Open button grey until valid path is probed, greys New File on paths, and opens with grantExternal', async () => {
    const tmp = makeTempDir();
    const wsDir = path.join(tmp, '环球智库资讯分析');
    const subDir = path.join(wsDir, 'sub');
    const extDir = path.join(tmp, 'issue');
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(extDir, { recursive: true });
    const extDoc = path.join(extDir, 'issue-D171.md');
    fs.writeFileSync(extDoc, '# D171\n', 'utf8');

    const store = new DocumentStore({ dataDir: path.join(tmp, 'data') });
    store.recordConversationWorkspace('sid-ui', wsDir);
    const snap = store.getSnapshot('sid-ui');

    const onOpenFile = vi.fn<(fp: string, opts?: OpenFileUIOptions) => void>();
    const onCreateFile = vi.fn();
    const onBrowseDir = vi.fn();

    act(() => {
      root.render(
        React.createElement(I18nProvider, {
          locale: 'zh-CN',
          children: React.createElement(WorkspaceHome, {
            workspace: snap.workspace,
            recentFiles: [],
            externalRecentFiles: [],
            lastHostFile: null,
            transportKind: 'ws',
            settingsOpen: false,
            onToggleSettings: vi.fn(),
            onBrowseDir,
            onProbePath: async (raw) => store.probePathInput(raw, 'sid-ui'),
            onOpenFile,
            onReopenHostFile: vi.fn(),
            onCreateFile,
          }),
        })
      );
    });

    const input = hostEl.querySelector('.vmark-create-box .vmark-input') as HTMLInputElement;
    const getButtons = () => {
      const btns = Array.from(
        hostEl.querySelectorAll<HTMLButtonElement>('.vmark-create-box > button.vmark-btn')
      );
      return { createBtn: btns[0], openBtn: btns[1] };
    };

    // Initial empty state: both grey & disabled
    expect(getButtons().createBtn.disabled).toBe(true);
    expect(getButtons().openBtn.disabled).toBe(true);

    const setNativeInputValue = (val: string) => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )?.set;
      setter?.call(input, val);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    // 1. Typing a brand-new filename -> Create enabled, Open remains grey/disabled
    await act(async () => {
      setNativeInputValue('我的新笔记');
      await new Promise((r) => setTimeout(r, 150));
    });
    expect(getButtons().createBtn.disabled).toBe(false);
    expect(getButtons().openBtn.disabled).toBe(true);

    // 2. Typing a non-existent path -> BOTH Create and Open disabled
    await act(async () => {
      setNativeInputValue(path.join(extDir, 'missing.md'));
      await new Promise((r) => setTimeout(r, 150));
    });
    expect(getButtons().createBtn.disabled).toBe(true);
    expect(getButtons().openBtn.disabled).toBe(true);
    expect(hostEl.querySelector('.vmark-path-probe-hint')?.textContent).toContain('未找到');

    // 3. Typing a workspace subdirectory -> BOTH buttons disabled, shortcut button enters folder
    await act(async () => {
      setNativeInputValue(subDir);
      await new Promise((r) => setTimeout(r, 150));
    });
    expect(getButtons().createBtn.disabled).toBe(true);
    expect(getButtons().openBtn.disabled).toBe(true);
    const enterDirBtn = hostEl.querySelector(
      '.vmark-path-probe-hint .vmark-link-btn'
    ) as HTMLButtonElement;
    expect(enterDirBtn).toBeTruthy();
    act(() => {
      enterDirBtn.click();
    });
    expect(onBrowseDir).toHaveBeenCalledWith(path.resolve(subDir));

    // 4. Typing a valid external Markdown link with #L12 -> Create greyed out, Open activated!
    await act(async () => {
      setNativeInputValue(`[D171](file://${extDoc}#L12)`);
      await new Promise((r) => setTimeout(r, 150));
    });
    expect(getButtons().createBtn.disabled).toBe(true);
    expect(getButtons().openBtn.disabled).toBe(false);
    expect(hostEl.querySelector('.vmark-path-probe-hint')?.getAttribute('data-tone')).toBe(
      'external'
    );

    act(() => {
      getButtons().openBtn.click();
    });
    expect(onOpenFile).toHaveBeenCalledWith(path.resolve(extDoc), {
      grantExternal: true,
      lineAnchor: { startLine: 12 },
    });

    store.closeWatchers();
  });
});
