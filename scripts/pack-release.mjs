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

// 1. Copy self-contained bundles & notices
fs.copyFileSync(path.join(rootDir, 'dist/server/index.mjs'), path.join(pluginDir, 'bin/server.mjs'));
fs.copyFileSync(path.join(rootDir, 'dist/ui/app.html'), path.join(pluginDir, 'ui/app.html'));
fs.copyFileSync(path.join(rootDir, 'assets/logo.svg'), path.join(pluginDir, 'assets/logo.svg'));
fs.copyFileSync(path.join(rootDir, 'LICENSE'), path.join(pluginDir, 'LICENSE'));
fs.copyFileSync(path.join(rootDir, 'THIRD_PARTY_NOTICES.md'), path.join(pluginDir, 'THIRD_PARTY_NOTICES.md'));
fs.copyFileSync(path.join(rootDir, 'README.md'), path.join(pluginDir, 'README.md'));

// 2. Write portable launcher script (discovers Node >= 20 across macOS/Linux GUI environments)
const launcher = `#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

find_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in \\
    "/opt/homebrew/bin/node" \\
    "/usr/local/bin/node" \\
    "$HOME/.volta/bin/node" \\
    "$HOME/.local/share/fnm/aliases/default/bin/node" \\
    "$HOME/.fnm/aliases/default/bin/node"; do
    if [ -x "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done
  if [ -d "$HOME/.nvm/versions/node" ]; then
    local latest_nvm
    latest_nvm="$(ls -1d "$HOME/.nvm/versions/node"/v* 2>/dev/null | sort -V | tail -n 1 || true)"
    if [ -n "$latest_nvm" ] && [ -x "$latest_nvm/bin/node" ]; then
      echo "$latest_nvm/bin/node"
      return 0
    fi
  fi
  echo "Error: Node.js (>= 20) is required to run Amark MCP server." >&2
  return 1
}

NODE_BIN="$(find_node)"
exec "$NODE_BIN" "$SCRIPT_DIR/server.mjs" "$@"
`;
const launcherPath = path.join(pluginDir, 'bin/amark-server');
fs.writeFileSync(launcherPath, launcher, 'utf8');
fs.chmodSync(launcherPath, 0o755);

// 3. Write portable plugin.json & mcp_config.json (zero hardcoded host paths)
const pluginJson = {
  name: 'amark',
  displayName: 'Amark',
  version,
  description:
    'Workspace-first side-pane WYSIWYG + Source collaborative Markdown editor MCP App with auto-save, live selection pills, CJK typography, and inline AI diff review.',
  logo: 'assets/logo.svg',
};
fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(pluginJson, null, 2) + '\n', 'utf8');

const mcpConfig = {
  mcpServers: {
    amark: {
      command: 'bash',
      args: [
        '${PLUGIN_ROOT}/bin/amark-server',
        '--data-dir=${PLUGIN_DATA}',
        '--ui-html=${PLUGIN_ROOT}/ui/app.html',
      ],
    },
  },
};
fs.writeFileSync(path.join(pluginDir, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');

// 4. Create tar.gz and zip archives
const archiveBase = `Amark-antigravity-editor-v${version}`;
const tarName = `${archiveBase}.tar.gz`;
const zipName = `${archiveBase}.zip`;

execFileSync('tar', ['-czf', path.join(releaseRoot, tarName), '-C', releaseRoot, 'amark']);
execFileSync('zip', ['-qr', path.join(releaseRoot, zipName), 'amark'], { cwd: releaseRoot });

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const tarSha = sha256File(path.join(releaseRoot, tarName));
const zipSha = sha256File(path.join(releaseRoot, zipName));
const sums = `${tarSha}  ${tarName}\n${zipSha}  ${zipName}\n`;
fs.writeFileSync(path.join(releaseRoot, 'SHA256SUMS.txt'), sums, 'utf8');

console.log(`[release:pack] Built portable plugin at ${pluginDir}`);
console.log(`[release:pack] ${tarName} (sha256: ${tarSha})`);
console.log(`[release:pack] ${zipName} (sha256: ${zipSha})`);
