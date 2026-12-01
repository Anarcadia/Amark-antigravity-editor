import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version;

const releaseRoot = path.join(rootDir, 'release');
const pluginDir = path.join(releaseRoot, 'amark');

fs.rmSync(releaseRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(pluginDir, 'bin'), { recursive: true });
fs.mkdirSync(path.join(pluginDir, 'ui'), { recursive: true });
fs.mkdirSync(path.join(pluginDir, 'assets'), { recursive: true });
fs.mkdirSync(path.join(pluginDir, 'rules'), { recursive: true });
fs.mkdirSync(path.join(pluginDir, 'skills'), { recursive: true });

// 1. Copy compiled self-contained bundles (server, hook, pure-Node chunker, single-file UI), skills & notices
fs.copyFileSync(path.join(rootDir, 'dist/server/index.mjs'), path.join(pluginDir, 'bin/server.mjs'));
fs.copyFileSync(path.join(rootDir, 'dist/hook/index.mjs'), path.join(pluginDir, 'bin/hook.mjs'));
fs.copyFileSync(path.join(rootDir, 'dist/chunk/index.mjs'), path.join(pluginDir, 'bin/chunk.mjs'));
fs.cpSync(path.join(rootDir, 'skills/amark-translate'), path.join(pluginDir, 'skills/amark-translate'), {
  recursive: true,
});
fs.copyFileSync(path.join(rootDir, 'dist/ui/app.html'), path.join(pluginDir, 'ui/app.html'));
fs.copyFileSync(
  path.join(rootDir, 'dist/ui/mermaid.bundle.js'),
  path.join(pluginDir, 'ui/mermaid.bundle.js')
);
fs.copyFileSync(path.join(rootDir, 'assets/logo.svg'), path.join(pluginDir, 'assets/logo.svg'));
fs.copyFileSync(path.join(rootDir, 'LICENSE'), path.join(pluginDir, 'LICENSE'));
fs.copyFileSync(path.join(rootDir, 'THIRD_PARTY_NOTICES.md'), path.join(pluginDir, 'THIRD_PARTY_NOTICES.md'));
fs.copyFileSync(path.join(rootDir, 'CONTRIBUTING.md'), path.join(pluginDir, 'CONTRIBUTING.md'));
fs.copyFileSync(path.join(rootDir, 'README.md'), path.join(pluginDir, 'README.md'));

// 2. Write cross-platform hooks.json (runs identically under Windows `cmd /c` and macOS/Linux `sh -c`) & minimal rules/AGENTS.md
const hooksJson = {
  'amark-workspace-sync': {
    SessionStart: [
      {
        type: 'command',
        command: 'node ./bin/hook.mjs session-start',
        timeout: 5,
      },
    ],
    PreInvocation: [
      {
        type: 'command',
        command: 'node ./bin/hook.mjs pre-invocation',
        timeout: 5,
      },
    ],
  },
};
fs.writeFileSync(path.join(pluginDir, 'hooks.json'), JSON.stringify(hooksJson, null, 2) + '\n', 'utf8');

const pluginRule = `# Amark Integration Hint

- When calling \`amark_open\` from a conversation with an active workspace, pass the primary workspace directory path in \`workspaceDir\` so the Amark side pane stays locked to that conversation's workspace root.
`;
fs.writeFileSync(path.join(pluginDir, 'rules/AGENTS.md'), pluginRule, 'utf8');

// 3. Write portable plugin.json & mcp_config.json (direct `node` entry with built-in Antigravity Node fallback on Windows + macOS)
const pluginJson = {
  name: 'amark',
  displayName: 'Amark',
  version,
  description:
    'Session-locked workspace side-pane WYSIWYG + Source collaborative Markdown editor MCP App with auto-save, live selection pills, CJK typography, and inline AI diff review.',
  logo: 'assets/logo.svg',
};
fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(pluginJson, null, 2) + '\n', 'utf8');

const mcpConfig = {
  mcpServers: {
    amark: {
      command: 'node',
      args: [
        '${PLUGIN_ROOT}/bin/server.mjs',
        '--data-dir=${PLUGIN_DATA}',
        '--ui-html=${PLUGIN_ROOT}/ui/app.html',
      ],
    },
  },
};
fs.writeFileSync(path.join(pluginDir, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');

// 4. Create tar.gz and zip archives (compatible with macOS, Linux, and Windows 10/11 bsdtar / PowerShell)
const archiveBase = `Amark-antigravity-editor-v${version}`;
const tarName = `${archiveBase}.tar.gz`;
const zipName = `${archiveBase}.zip`;
const tarPath = path.join(releaseRoot, tarName);
const zipPath = path.join(releaseRoot, zipName);

const cleanArchiveEnv = { ...process.env, COPYFILE_DISABLE: '1' };
execFileSync('tar', ['-czf', tarPath, '-C', releaseRoot, 'amark'], { env: cleanArchiveEnv });

function createZipCrossPlatform() {
  if (process.platform !== 'win32') {
    try {
      execFileSync('zip', ['-qrX', zipPath, 'amark'], { cwd: releaseRoot, env: cleanArchiveEnv });
      return;
    } catch {
      // Fall through to bsdtar
    }
  }
  try {
    execFileSync('tar', ['-a', '-cf', zipPath, '-C', releaseRoot, 'amark'], { env: cleanArchiveEnv });
    return;
  } catch {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -Path '${path.join(releaseRoot, 'amark')}' -DestinationPath '${zipPath}' -Force`,
      ],
      { cwd: releaseRoot }
    );
  }
}
createZipCrossPlatform();

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const tarSha = sha256File(tarPath);
const zipSha = sha256File(zipPath);
const tarBytes = fs.statSync(tarPath).size;
const zipBytes = fs.statSync(zipPath).size;

// 5. Generate dual-source `latest.json` update manifest (Cloudflare R2 primary + GitHub Releases fallback)
const R2_BASE = 'https://img.chuanban.cc/plugins/amark';
const GH_REPO = 'https://github.com/Anarcadia/Amark-antigravity-editor';

function extractChangelogHighlights(ver) {
  try {
    const raw = fs.readFileSync(path.join(rootDir, 'CHANGELOG.md'), 'utf8');
    const escaped = ver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const secRe = new RegExp(`## \\[${escaped}\\][^\\n]*\\n([\\s\\S]*?)(?=\\n## \\[|$)`);
    const m = secRe.exec(raw);
    if (!m) return [];
    const bullets = [];
    for (const line of m[1].split('\n')) {
      const topBullet = /^- \*\*(.+?)\*\*(?::\s*(.*))?$/.exec(line.trim());
      if (topBullet) {
        const title = topBullet[1].trim();
        const rest = (topBullet[2] || '').trim();
        bullets.push(rest ? `${title}：${rest}` : title);
      }
    }
    return bullets.slice(0, 6);
  } catch {
    return [];
  }
}

const latestManifest = {
  schemaVersion: 1,
  name: 'amark',
  version,
  releasedAt: new Date().toISOString(),
  changelog: extractChangelogHighlights(version),
  updateBundle: {
    filename: tarName,
    bytes: tarBytes,
    sha256: tarSha,
    mirrors: [
      { id: 'cloudflare-r2', url: `${R2_BASE}/${tarName}` },
      { id: 'github-release', url: `${GH_REPO}/releases/download/v${version}/${tarName}` },
    ],
  },
  fullBundle: {
    filename: zipName,
    bytes: zipBytes,
    sha256: zipSha,
    mirrors: [
      { id: 'cloudflare-r2', url: `${R2_BASE}/${zipName}` },
      { id: 'github-release', url: `${GH_REPO}/releases/download/v${version}/${zipName}` },
    ],
  },
  fullReleaseUrl: `${GH_REPO}/releases/tag/v${version}`,
};

const latestJsonPath = path.join(releaseRoot, 'latest.json');
fs.writeFileSync(latestJsonPath, JSON.stringify(latestManifest, null, 2) + '\n', 'utf8');

// Self-verify manifest integrity before finishing
const parsedManifest = JSON.parse(fs.readFileSync(latestJsonPath, 'utf8'));
if (
  parsedManifest.updateBundle.sha256 !== tarSha ||
  parsedManifest.updateBundle.bytes !== tarBytes ||
  parsedManifest.fullBundle.sha256 !== zipSha ||
  parsedManifest.fullBundle.bytes !== zipBytes
) {
  throw new Error('[release:pack] Self-verification of latest.json failed!');
}

const latestSha = sha256File(latestJsonPath);
const sums = `${tarSha}  ${tarName}\n${zipSha}  ${zipName}\n${latestSha}  latest.json\n`;
fs.writeFileSync(path.join(releaseRoot, 'SHA256SUMS.txt'), sums, 'utf8');

console.log(`[release:pack] Built portable plugin at ${pluginDir}`);
console.log(`[release:pack] ${tarName} (${tarBytes} bytes, sha256: ${tarSha})`);
console.log(`[release:pack] ${zipName} (${zipBytes} bytes, sha256: ${zipSha})`);
console.log(`[release:pack] latest.json (sha256: ${latestSha})`);
