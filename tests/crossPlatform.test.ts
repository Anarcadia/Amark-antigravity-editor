import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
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
