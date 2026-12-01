import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareSemver,
  extractPluginTarGzToDir,
  isAllowedUpdateUrl,
} from '../src/server/pluginUpdater.js';
import { DocumentStore } from '../src/server/documentStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Pure-Node minimal POSIX ustar `.tar.gz` builder for deterministic cross-platform tests
 * (zero external `tar` CLI invocation needed on Windows or macOS).
 */
function buildTestTarGz(
  entries: Array<{ name: string; content?: string; typeFlag?: string }>
): Buffer {
  const blocks: Buffer[] = [];

  for (const entry of entries) {
    const data = entry.content !== undefined ? Buffer.from(entry.content, 'utf8') : Buffer.alloc(0);
    const header = Buffer.alloc(512, 0);

    header.write(entry.name, 0, Math.min(100, Buffer.byteLength(entry.name)), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    const sizeOct = data.length.toString(8).padStart(11, '0') + '\0';
    header.write(sizeOct, 124, 12, 'ascii');
    const mtimeOct = Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0';
    header.write(mtimeOct, 136, 12, 'ascii');
    header.fill(0x20, 148, 156); // checksum placeholder spaces
    header[156] = (entry.typeFlag ?? '0').charCodeAt(0);
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');

    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    const chk = sum.toString(8).padStart(6, '0') + '\0 ';
    header.write(chk, 148, 8, 'ascii');

    blocks.push(header);
    if (data.length > 0) {
      blocks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) {
        blocks.push(Buffer.alloc(512 - rem, 0));
      }
    }
  }

  // Two 512-byte zero blocks mark end of archive
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}

function createInstalledPluginFixture(pluginRoot: string, version: string): void {
  fs.mkdirSync(path.join(pluginRoot, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(pluginRoot, 'ui'), { recursive: true });
  fs.writeFileSync(
    path.join(pluginRoot, 'plugin.json'),
    JSON.stringify({ name: 'amark', version }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(pluginRoot, 'mcp_config.json'),
    JSON.stringify({ mcpServers: { amark: { command: 'node' } } }),
    'utf8'
  );
  fs.writeFileSync(path.join(pluginRoot, 'hooks.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(pluginRoot, 'bin/server.mjs'), '// server v4\n', 'utf8');
  fs.writeFileSync(path.join(pluginRoot, 'bin/hook.mjs'), '// hook v4\n', 'utf8');
  fs.writeFileSync(
    path.join(pluginRoot, 'ui/app.html'),
    `<html><body>Amark UI ${version}</body></html>`,
    'utf8'
  );
  fs.writeFileSync(path.join(pluginRoot, 'ui/mermaid.bundle.js'), '// mermaid v4\n', 'utf8');
  fs.writeFileSync(path.join(pluginRoot, 'legacy-v4-only.txt'), 'remove-on-upgrade', 'utf8');
}

describe('PluginUpdater (Dual-Source Manifest, Security Gates, Hot Upgrade & Rollback)', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  function mkTemp(prefix: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  }

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('compares SemVer pre-releases and releases accurately', () => {
    expect(compareSemver('0.3.0-beta.5', '0.3.0-beta.4')).toBeGreaterThan(0);
    expect(compareSemver('0.3.0-beta.10', '0.3.0-beta.4')).toBeGreaterThan(0);
    expect(compareSemver('0.3.0', '0.3.0-beta.99')).toBeGreaterThan(0);
    expect(compareSemver('0.3.0-beta.4', '0.3.0-beta.4')).toBe(0);
    expect(compareSemver('0.2.9', '0.3.0-beta.1')).toBeLessThan(0);
  });

  it('enforces strict HTTPS origin allowlist and rejects untrusted URLs, traversal & symlinks', () => {
    expect(isAllowedUpdateUrl('https://img.chuanban.cc/plugins/amark/latest.json', null)).toBe(true);
    expect(
      isAllowedUpdateUrl('https://img.chuanban.cc/other-bucket/evil.tar.gz', null)
    ).toBe(false);
    expect(isAllowedUpdateUrl('http://img.chuanban.cc/plugins/amark/latest.json', null)).toBe(
      false
    );
    expect(
      isAllowedUpdateUrl(
        'https://github.com/Anarcadia/Amark-antigravity-editor/releases/download/v0.3.0/a.tar.gz',
        null
      )
    ).toBe(true);
    expect(
      isAllowedUpdateUrl('https://github.com/SomeoneElse/evil/releases/download/v1/a.tar.gz', null)
    ).toBe(false);
    expect(isAllowedUpdateUrl('http://127.0.0.1:19999/r2/latest.json', null)).toBe(false);
    expect(
      isAllowedUpdateUrl('http://127.0.0.1:19999/r2/latest.json', 'http://127.0.0.1:19999')
    ).toBe(true);

    const outDir = mkTemp('amark-tar-sec-');
    const traversalTar = buildTestTarGz([
      { name: 'amark/../../escape.txt', content: 'pwned' },
    ]);
    expect(() => extractPluginTarGzToDir(traversalTar, outDir)).toThrow(/Unsafe path/);

    const symlinkTar = buildTestTarGz([
      { name: 'amark/evil-link', content: '', typeFlag: '2' },
    ]);
    expect(() => extractPluginTarGzToDir(symlinkTar, outDir)).toThrow(/Symbolic or hard links/);

    // Reject Windows NTFS reserved device filenames (`CON`, `NUL`, `AUX`) inside TAR (`Sonnet P2-5`)
    const ntfsReservedTar = buildTestTarGz([
      { name: 'amark/bin/NUL.mjs', content: 'bad' },
    ]);
    expect(() => extractPluginTarGzToDir(ntfsReservedTar, outDir)).toThrow(/Unsafe path/);
  });

  it('performs loopback check, blocks on pending AI proposal & SHA-256 tamper, upgrades in-place, and rolls back cleanly', async () => {
    const wsDir = mkTemp('amark-upd-ws-');
    const dataDir = mkTemp('amark-upd-data-');
    const pluginRoot = mkTemp('amark-upd-plugin-');
    createInstalledPluginFixture(pluginRoot, '0.3.0-beta.4');

    // Build a valid > 1 KB v0.3.0-beta.5 `.tar.gz` bundle (UI-only change: server.mjs identical!)
    const paddedHtml = `<html><body>Amark UI 0.3.0-beta.5 <!-- ${crypto.randomBytes(1200).toString('hex')} --></body></html>`;
    const validBundle = buildTestTarGz([
      {
        name: 'amark/plugin.json',
        content: JSON.stringify({ name: 'amark', version: '0.3.0-beta.5' }, null, 2),
      },
      {
        name: 'amark/mcp_config.json',
        content: JSON.stringify({ mcpServers: { amark: { command: 'node' } } }),
      },
      { name: 'amark/hooks.json', content: '{}' },
      { name: 'amark/bin/server.mjs', content: '// server v4\n' },
      { name: 'amark/bin/hook.mjs', content: '// hook v5\n' },
      { name: 'amark/ui/app.html', content: paddedHtml },
      { name: 'amark/ui/mermaid.bundle.js', content: '// mermaid v5\n' },
      { name: 'amark/v5-extra.txt', content: 'added-in-v5' },
    ]);
    const validSha = crypto.createHash('sha256').update(validBundle).digest('hex');

    let tamperBundle = false;
    let r2Down = false;
    let origin = '';

    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/r2/latest.json')) {
        if (r2Down) {
          res.writeHead(502);
          res.end('Bad Gateway');
          return;
        }
      }
      if (req.url?.startsWith('/r2/latest.json') || req.url?.startsWith('/gh/latest.json')) {
        const manifest = {
          schemaVersion: 1,
          name: 'amark',
          version: '0.3.0-beta.5',
          releasedAt: '2026-11-29T12:00:00.000Z',
          changelog: ['新增内置双源一键热更新与回滚'],
          updateBundle: {
            filename: 'Amark-antigravity-editor-v0.3.0-beta.5.tar.gz',
            bytes: validBundle.byteLength,
            sha256: validSha,
            mirrors: [
              { id: 'loopback-test', url: `${origin}/r2/bundle.tar.gz` },
              { id: 'loopback-test', url: `${origin}/gh/bundle.tar.gz` },
            ],
          },
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(manifest));
        return;
      }

      if (req.url === '/r2/bundle.tar.gz') {
        if (r2Down) {
          res.writeHead(503);
          res.end('R2 offline');
          return;
        }
        const payload = Buffer.from(validBundle);
        if (tamperBundle) payload[payload.length - 10] ^= 0xff;
        res.writeHead(200, { 'Content-Type': 'application/gzip' });
        res.end(payload);
        return;
      }

      if (req.url === '/gh/bundle.tar.gz') {
        const payload = Buffer.from(validBundle);
        if (tamperBundle) payload[payload.length - 10] ^= 0xff;
        res.writeHead(200, { 'Content-Type': 'application/gzip' });
        res.end(payload);
        return;
      }

      res.writeHead(404);
      res.end();
    });
    servers.push(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    origin = `http://127.0.0.1:${addr.port}`;

    const store = new DocumentStore({
      dataDir,
      workspaceDir: wsDir,
      pluginRootDir: pluginRoot,
      loopbackUpdateOrigin: origin,
      runningVersion: '0.3.0-beta.4',
    });

    try {
      // 1. Primary R2 fails -> automatically falls back to secondary mirror (`gh/latest.json`)
      r2Down = true;
      const checkedSnap = await store.runPluginUpdate('check', true, 'sess-upd');
      expect(checkedSnap.updateStatus?.hasUpdate).toBe(true);
      expect(checkedSnap.updateStatus?.latestVersion).toBe('0.3.0-beta.5');
      expect(checkedSnap.updateStatus?.changelog).toContain('新增内置双源一键热更新与回滚');

      // 2. Writer-safety gate blocks install when a pending AI review proposal exists
      const draftPath = path.join(wsDir, 'chapter1.md');
      fs.writeFileSync(draftPath, '# 第一章\n\n原稿内容。\n', 'utf8');
      const opened = store.openFile(draftPath, { sessionId: 'sess-upd' });
      store.applyAgentEdit({
        sessionId: 'sess-upd',
        action: 'write',
        content: '# 第一章\n\nAI 润色建议稿。\n',
        delivery: 'propose',
        summary: '润色首段',
      });

      const blockedSnap = await store.runPluginUpdate('install', true, 'sess-upd');
      expect(blockedSnap.updateStatus?.errorMessage).toMatch(/存在待审阅的 AI 修改建议/);
      expect(
        JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8')).version
      ).toBe('0.3.0-beta.4');

      // Resolve proposal so writer-safety gate clears
      store.resolveProposal(opened.docId, 'reject', 'sess-upd');

      // 3. SHA-256 tamper protection rejects corrupted archive without touching pluginRoot
      r2Down = false;
      tamperBundle = true;
      const tamperedSnap = await store.runPluginUpdate('install', true, 'sess-upd');
      expect(tamperedSnap.updateStatus?.errorMessage).toMatch(/SHA-256 校验失败/);
      expect(
        JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8')).version
      ).toBe('0.3.0-beta.4');

      // 4. Clean hot install (R2 down -> falls back to GH bundle mirror, overwrites in-place & cleans obsolete file)
      tamperBundle = false;
      r2Down = true;
      const upgradedSnap = await store.runPluginUpdate('install', true, 'sess-upd');
      expect(upgradedSnap.updateStatus?.errorMessage).toBeNull();
      expect(upgradedSnap.updateStatus?.installedVersion).toBe('0.3.0-beta.5');
      expect(upgradedSnap.updateStatus?.hasUpdate).toBe(false);
      expect(upgradedSnap.updateStatus?.pendingActivation).toBe(true);
      expect(upgradedSnap.updateStatus?.canRollback).toBe(true);
      expect(upgradedSnap.updateStatus?.rollbackVersion).toBe('0.3.0-beta.4');
      // Since bin/server.mjs SHA-256 did NOT change, scheme 1 prompts zero-restart pane reopen!
      expect(upgradedSnap.updateStatus?.statusMessage).toMatch(/无需重启软件/);
      expect(fs.existsSync(path.join(pluginRoot, 'legacy-v4-only.txt'))).toBe(false);
      expect(fs.readFileSync(path.join(pluginRoot, 'v5-extra.txt'), 'utf8')).toBe('added-in-v5');

      // 5. One-click rollback restores exact v0.3.0-beta.4 files (including legacy-v4-only.txt) and removes v5-extra.txt
      const rolledBackSnap = await store.runPluginUpdate('rollback', true, 'sess-upd');
      expect(rolledBackSnap.updateStatus?.errorMessage).toBeNull();
      expect(rolledBackSnap.updateStatus?.installedVersion).toBe('0.3.0-beta.4');
      expect(rolledBackSnap.updateStatus?.pendingActivation).toBe(false);
      expect(
        JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8')).version
      ).toBe('0.3.0-beta.4');
      expect(fs.readFileSync(path.join(pluginRoot, 'legacy-v4-only.txt'), 'utf8')).toBe(
        'remove-on-upgrade'
      );
      expect(fs.existsSync(path.join(pluginRoot, 'v5-extra.txt'))).toBe(false);
    } finally {
      store.closeWatchers();
    }
  });

  it('extracts the real packed release .tar.gz archive byte-for-byte identically to release/amark', () => {
    const repoRoot = path.resolve(__dirname, '..');
    const latestPath = path.join(repoRoot, 'release', 'latest.json');
    if (!fs.existsSync(latestPath)) return;
    const manifest = JSON.parse(fs.readFileSync(latestPath, 'utf8')) as {
      updateBundle: { filename: string };
    };
    const tarPath = path.join(repoRoot, 'release', manifest.updateBundle.filename);
    if (!fs.existsSync(tarPath)) return;

    const outDir = mkTemp('amark-real-tar-');
    const files = extractPluginTarGzToDir(fs.readFileSync(tarPath), outDir);
    expect(files).toContain('plugin.json');
    expect(files).toContain('bin/server.mjs');
    expect(files).toContain('bin/hook.mjs');
    expect(files).toContain('ui/app.html');
    expect(files).toContain('ui/mermaid.bundle.js');

    for (const rel of files) {
      const expected = fs.readFileSync(path.join(repoRoot, 'release', 'amark', ...rel.split('/')));
      const actual = fs.readFileSync(path.join(outDir, ...rel.split('/')));
      expect(actual.equals(expected)).toBe(true);
    }
  });
});
