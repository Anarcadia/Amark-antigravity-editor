import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DocumentStore } from '../src/server/documentStore.js';
import { runHookFromPayload } from '../src/hook/index.js';
import {
  getPortableFilenameError,
  isInternalPluginOrHiddenDirPlatform,
  isSameFsPath,
  isWithinRootPlatform,
  normalizeCanonicalPath,
  parseHostFileUri,
} from '../src/server/fsPlatform.js';
import {
  detectWindowsClient,
  formatShortPathTail,
  formatWorkspaceRelativePath,
  getShortcutLabels,
  isSameDisplayPath,
} from '../src/shared/displayPaths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

describe('Dual-platform (macOS + Windows) filesystem & URI semantics', () => {
  const winEnv = {
    isWin32: true,
    pathMod: path.win32,
    tmpDir: 'C:\\Users\\shipboard\\AppData\\Local\\Temp',
  };

  const posixEnv = {
    isWin32: false,
    pathMod: path.posix,
    tmpDir: '/var/folders/xx/T',
  };

  it('canonicalizes Windows drive letters and compares Windows paths case-insensitively', () => {
    expect(normalizeCanonicalPath('c:\\Users\\bao\\Documents\\Root', winEnv)).toBe(
      'C:\\Users\\bao\\Documents\\Root'
    );
    expect(
      isSameFsPath(
        'c:\\Users\\bao\\Documents\\Writing\\draft.md',
        'C:\\users\\BAO\\documents\\writing\\draft.md',
        winEnv
      )
    ).toBe(true);
    expect(
      isWithinRootPlatform(
        'c:\\Users\\bao\\Documents\\Writing\\sub\\ch1.md',
        'C:\\Users\\bao\\Documents\\Writing',
        winEnv
      )
    ).toBe(true);
    // Reject sibling prefix directory & cross-drive escapes on Windows
    expect(
      isWithinRootPlatform(
        'C:\\Users\\bao\\Documents\\WritingExtra\\ch1.md',
        'C:\\Users\\bao\\Documents\\Writing',
        winEnv
      )
    ).toBe(false);
    expect(
      isWithinRootPlatform(
        'D:\\Users\\bao\\Documents\\Writing\\ch1.md',
        'C:\\Users\\bao\\Documents\\Writing',
        winEnv
      )
    ).toBe(false);
  });

  it('blocks filesystem roots, .gemini plugin dirs, temp dirs, and node_modules on both Windows and macOS', () => {
    expect(isInternalPluginOrHiddenDirPlatform('C:\\', winEnv)).toBe(true);
    expect(isInternalPluginOrHiddenDirPlatform('D:\\', winEnv)).toBe(true);
    expect(
      isInternalPluginOrHiddenDirPlatform(
        'C:\\Users\\shipboard\\.gemini\\config\\plugins\\amark',
        winEnv
      )
    ).toBe(true);
    expect(
      isInternalPluginOrHiddenDirPlatform(
        'c:\\users\\shipboard\\appdata\\local\\temp',
        winEnv
      )
    ).toBe(true);
    expect(
      isInternalPluginOrHiddenDirPlatform(
        'C:\\Users\\shipboard\\AppData\\Local\\Temp\\test-workspace',
        winEnv
      )
    ).toBe(false);
    expect(
      isInternalPluginOrHiddenDirPlatform('C:\\Users\\shipboard\\Documents\\Writing', winEnv)
    ).toBe(false);

    expect(isInternalPluginOrHiddenDirPlatform('/', posixEnv)).toBe(true);
    expect(
      isInternalPluginOrHiddenDirPlatform('/Users/shipboard/.gemini/config/plugins/amark', posixEnv)
    ).toBe(true);
    expect(
      isInternalPluginOrHiddenDirPlatform('/Users/shipboard/Documents/Writing', posixEnv)
    ).toBe(false);
  });

  it('decodes Windows percent-encoded drive colons in roots/list file:// URIs', () => {
    const seen: string[] = [];
    const parsed = parseHostFileUri('file:///c%3A/Users/bao/Documents/Root', (decodedUri) => {
      seen.push(decodedUri);
      return '/C:/Users/bao/Documents/Root';
    });
    expect(seen[0]).toBe('file:///C:/Users/bao/Documents/Root');
    expect(parsed).toBeTruthy();
  });

  it('enforces cross-platform portable filenames safe for Windows NTFS & macOS sync', () => {
    expect(getPortableFilenameError('第一章·序幕.md')).toBeNull();
    expect(getPortableFilenameError('第一章:序幕.md')).toContain('保留字符');
    expect(getPortableFilenameError('CON.md')).toContain('保留设备名');
    expect(getPortableFilenameError('draft. ')).toContain('空格或句点');
  });
});

describe('Dual-platform UI path formatting & keyboard shortcut labels', () => {
  it('formats Windows backslash and mixed-case workspace paths cleanly with forward slashes', () => {
    expect(formatShortPathTail('C:\\Users\\bao\\Documents\\Storydesk\\ch01.md', 2)).toBe(
      'Storydesk/ch01.md'
    );
    expect(
      formatWorkspaceRelativePath(
        'c:\\Users\\bao\\Documents\\Writing\\essays\\ai-note.md',
        'C:\\Users\\bao\\Documents\\Writing'
      )
    ).toBe('essays/ai-note.md');
    expect(
      isSameDisplayPath('c:\\Work\\Notes\\chapter-1.md', 'C:/Work/Notes/chapter-1.md')
    ).toBe(true);
  });

  it('switches shortcut labels cleanly between Windows and macOS clients', () => {
    expect(detectWindowsClient('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')).toBe(true);
    expect(detectWindowsClient('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel')).toBe(
      false
    );
    expect(getShortcutLabels(true)).toEqual({
      save: 'Ctrl+S',
      cjkFormat: 'Alt+Shift+F',
      tocOutline: 'Ctrl+Shift+O',
    });
    expect(getShortcutLabels(false)).toEqual({
      save: '⌘S',
      cjkFormat: '⌥⇧F',
      tocOutline: '⌘⇧O',
    });
  });
});

describe('Portable release bundle contract (zero bash dependency)', () => {
  it('verifies release/amark uses direct node entrypoints when packed', () => {
    const releaseDir = path.join(repoRoot, 'release', 'amark');
    if (!fs.existsSync(releaseDir)) {
      return;
    }
    const mcpCfg = JSON.parse(
      fs.readFileSync(path.join(releaseDir, 'mcp_config.json'), 'utf8')
    );
    expect(mcpCfg.mcpServers.amark.command).toBe('node');
    expect(mcpCfg.mcpServers.amark.args[0]).toBe('${PLUGIN_ROOT}/bin/server.mjs');
    expect(fs.existsSync(path.join(releaseDir, 'bin', 'amark-server'))).toBe(false);
    expect(fs.existsSync(path.join(releaseDir, 'bin', 'amark-hook'))).toBe(false);

    const hooksCfg = JSON.parse(fs.readFileSync(path.join(releaseDir, 'hooks.json'), 'utf8'));
    expect(hooksCfg['amark-workspace-sync'].SessionStart[0].command).toBe(
      'node ./bin/hook.mjs session-start'
    );
    expect(hooksCfg['amark-workspace-sync'].PreInvocation[0].command).toBe(
      'node ./bin/hook.mjs pre-invocation'
    );

    // Execute hook.mjs directly via node with a simulated Windows .gemini path to verify cross-OS safety
    const stdout = execFileSync(
      process.execPath,
      [path.join(releaseDir, 'bin', 'hook.mjs'), 'session-start'],
      {
        input: JSON.stringify({
          conversationId: 'win-test-conv',
          workspacePaths: ['C:\\Users\\bao\\.gemini\\config\\plugins\\amark'],
        }),
        encoding: 'utf8',
      }
    );
    expect(JSON.parse(stdout.trim())).toEqual({});
  });
});

describe('Cross-platform global handoff isolation (Windows old-chat hijack regression)', () => {
  it('blocks originating and existing multi-turn sessions from stealing _global_handoff.json while allowing a newly started session to claim it', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-win-handoff-'));
    try {
      const dataDir = path.join(tmpRoot, 'plugin_data');
      const wsRoot = path.join(tmpRoot, 'WorkspaceA');
      fs.mkdirSync(wsRoot, { recursive: true });
      const docPath = path.join(wsRoot, 'article.md');
      fs.writeFileSync(docPath, '# Title\nSelected paragraph to explain.\n', 'utf8');

      const oldOriginCid = '04770d3c-9e05-428e-a82c-24eb482383d9';
      const oldPeerCid = 'peer-multi-turn-session-001';

      // 1. Seed existing sessions (originating session + an already multi-turn peer session in same workspace)
      runHookFromPayload(
        { conversationId: oldOriginCid, workspacePaths: [wsRoot], invocationNum: 1 },
        'pre-invocation',
        dataDir,
        {}
      );
      runHookFromPayload(
        { conversationId: oldPeerCid, workspacePaths: [wsRoot], invocationNum: 1 },
        'pre-invocation',
        dataDir,
        {}
      );

      // 2. Store runs without LS env vars (reproducing Windows desktop fallback_handoff)
      const store = new DocumentStore({
        dataDir,
        workspaceDir: wsRoot,
        env: {},
      });
      store.openFile(docPath, { sessionId: oldOriginCid });

      const { result, snapshot } = await store.startConversationForFile({
        sessionId: oldOriginCid,
        filePath: docPath,
        prompt: '请解释这个（针对框选段落直接回答，无需修改正文）',
        selection: {
          text: 'Selected paragraph to explain.',
          isEmpty: false,
          fromLine: 2,
          toLine: 2,
          mode: 'wysiwyg',
        },
      });

      expect(result.ok).toBe(false);
      expect(result.mode).toBe('fallback_handoff');
      expect(snapshot.pendingGlobalHandoff?.originSessionId).toBe(oldOriginCid);
      expect(snapshot.pendingGlobalHandoff?.excludedSessionIds).toContain(oldOriginCid);
      expect(snapshot.pendingGlobalHandoff?.excludedSessionIds).toContain(oldPeerCid);

      const globalHandoffPath = path.join(dataDir, 'focus', '_global_handoff.json');
      expect(fs.existsSync(globalHandoffPath)).toBe(true);

      // 3. User sends messages in oldOriginCid AND oldPeerCid -> MUST NOT claim or delete `_global_handoff.json`!
      const originTurn1 = runHookFromPayload(
        { conversationId: oldOriginCid, workspacePaths: [wsRoot], invocationNum: 1 },
        'pre-invocation',
        dataDir,
        {}
      );
      const originTurn2 = runHookFromPayload(
        { conversationId: oldOriginCid, workspacePaths: [wsRoot], invocationNum: 1 },
        'pre-invocation',
        dataDir,
        {}
      );
      const peerTurn = runHookFromPayload(
        { conversationId: oldPeerCid, workspacePaths: [wsRoot], invocationNum: 1 },
        'pre-invocation',
        dataDir,
        {}
      );

      expect(JSON.stringify(originTurn1)).not.toContain('接力');
      expect(JSON.stringify(originTurn2)).not.toContain('接力');
      expect(JSON.stringify(peerTurn)).not.toContain('接力');
      expect(fs.existsSync(globalHandoffPath)).toBe(true);
      expect(store.getSnapshot(oldOriginCid).pendingGlobalHandoff).not.toBeNull();

      // 4. User manually creates a brand-new conversation (`SessionStart` initially lacks workspacePaths,
      //    then Turn-1 `PreInvocation` supplies `workspacePaths: [wsRoot]`) -> MUST claim cleanly!
      const brandNewCid = 'brand-new-session-999';
      const newStartNoWs = runHookFromPayload(
        { conversationId: brandNewCid, workspacePaths: [] },
        'session-start',
        dataDir,
        {}
      );
      expect(newStartNoWs).toEqual({});
      expect(fs.existsSync(globalHandoffPath)).toBe(true);

      const newTurn1Claim = runHookFromPayload(
        { conversationId: brandNewCid, workspacePaths: [wsRoot], invocationNum: 1 },
        'pre-invocation',
        dataDir,
        {}
      );
      expect(JSON.stringify(newTurn1Claim)).toContain('article.md');
      expect(JSON.stringify(newTurn1Claim)).toContain('Selected paragraph to explain.');
      expect(fs.existsSync(globalHandoffPath)).toBe(false);

      // Server snapshot immediately reflects that `_global_handoff.json` was consumed on disk!
      expect(store.getSnapshot(oldOriginCid).pendingGlobalHandoff).toBeNull();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('Chuanban Antigravity Theme detection & Windows typography CSS contract', () => {
  it('detects active/disabled/uninstalled chuanban-antigravity-theme state accurately', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-theme-probe-'));
    try {
      const dataDir = path.join(tmpRoot, 'plugin_data');
      const wsRoot = path.join(tmpRoot, 'Workspace');
      const fakeThemeDir = path.join(tmpRoot, 'theme-patch');
      fs.mkdirSync(wsRoot, { recursive: true });

      // 1. Not installed (`core/daemon.mjs` absent) -> false
      const storeUninstalled = new DocumentStore({
        dataDir,
        workspaceDir: wsRoot,
        themePatchDir: fakeThemeDir,
        env: {},
      });
      expect(storeUninstalled.isChuanbanThemeActive(true)).toBe(false);
      expect(storeUninstalled.getSnapshot().chuanbanThemeActive).toBe(false);

      // 2. Installed (`core/daemon.mjs` present) & `enabled: true` -> true
      fs.mkdirSync(path.join(fakeThemeDir, 'core'), { recursive: true });
      fs.mkdirSync(path.join(fakeThemeDir, 'user'), { recursive: true });
      fs.writeFileSync(path.join(fakeThemeDir, 'core', 'daemon.mjs'), '// daemon\n', 'utf8');
      fs.writeFileSync(
        path.join(fakeThemeDir, 'user', 'config.json'),
        JSON.stringify({ enabled: true, preset: 'meadow' }),
        'utf8'
      );
      expect(storeUninstalled.isChuanbanThemeActive(true)).toBe(true);
      expect(storeUninstalled.getSnapshot().chuanbanThemeActive).toBe(true);

      // 3. User sets `enabled: false` -> false
      fs.writeFileSync(
        path.join(fakeThemeDir, 'user', 'config.json'),
        JSON.stringify({ enabled: false, preset: 'meadow' }),
        'utf8'
      );
      expect(storeUninstalled.isChuanbanThemeActive(true)).toBe(false);

      // 4. Verify CSS bundle contract: form-control inheritance, pale-green modal textarea, Windows fallbacks, and win32 DirectWrite-safe Sarasa linkage
      const css = fs.readFileSync(path.join(repoRoot, 'src', 'ui', 'styles.css'), 'utf8');
      expect(css).toContain('textarea,\nselect {\n  font-family: inherit;');
      expect(css).toContain('.vmark-modal-card .vmark-modal-textarea');
      expect(css).toContain('#a8d8b4');
      expect(css).toContain('"Microsoft YaHei UI"');
      expect(css).toContain('"HarmonyOS Sans SC"');
      expect(css).toContain('html[data-chuanban-theme="on"][data-client-os="win32"]');
      expect(css).toContain('"Sarasa Mono Slab SC"');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('refreshes _latest.json on foreground PreInvocation turn start while ignoring headless antigravity-cli runs', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-hook-latest-'));
    try {
      const dataDir = path.join(tmpRoot, 'data');
      const wsThinktank = path.join(tmpRoot, 'Thinktank');
      const wsRoot = path.join(tmpRoot, 'Root');
      const wsCli = path.join(tmpRoot, 'CliBatch');
      fs.mkdirSync(wsThinktank, { recursive: true });
      fs.mkdirSync(wsRoot, { recursive: true });
      fs.mkdirSync(wsCli, { recursive: true });

      // 1. Existing Root session recorded earlier, then Thinktank session started later
      runHookFromPayload(
        { conversationId: 'cid_root', workspacePaths: [wsRoot] },
        'session-start',
        dataDir
      );
      runHookFromPayload(
        { conversationId: 'cid_thinktank', workspacePaths: [wsThinktank] },
        'session-start',
        dataDir
      );

      const latestPath = path.join(dataDir, 'sessions', '_latest.json');
      expect(JSON.parse(fs.readFileSync(latestPath, 'utf8')).workspaceRoot).toBe(
        normalizeCanonicalPath(wsThinktank)
      );

      // 2. Sending a new message in existing foreground `cid_root` (PreInvocation step 1) updates `_latest.json` to Root!
      runHookFromPayload(
        {
          conversationId: 'cid_root',
          invocationNum: 1,
          workspacePaths: [wsRoot],
          transcriptPath: '/Users/demo/.gemini/antigravity/brain/cid_root/transcript.jsonl',
        },
        'pre-invocation',
        dataDir
      );
      expect(JSON.parse(fs.readFileSync(latestPath, 'utf8')).workspaceRoot).toBe(
        normalizeCanonicalPath(wsRoot)
      );

      // 3. Mid-turn agent tool loop step (`invocationNum: 4`) in another session must NOT steal `_latest.json`
      runHookFromPayload(
        {
          conversationId: 'cid_thinktank',
          invocationNum: 4,
          workspacePaths: [wsThinktank],
        },
        'pre-invocation',
        dataDir
      );
      expect(JSON.parse(fs.readFileSync(latestPath, 'utf8')).workspaceRoot).toBe(
        normalizeCanonicalPath(wsRoot)
      );

      // 4. Headless `antigravity-cli` background session must NOT pollute desktop `_latest.json`
      runHookFromPayload(
        {
          conversationId: 'cid_cli_worker',
          workspacePaths: [wsCli],
          transcriptPath: 'C:\\Users\\demo\\.gemini\\antigravity-cli\\brain\\cid_cli_worker\\transcript.jsonl',
        },
        'session-start',
        dataDir
      );
      expect(JSON.parse(fs.readFileSync(latestPath, 'utf8')).workspaceRoot).toBe(
        normalizeCanonicalPath(wsRoot)
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
