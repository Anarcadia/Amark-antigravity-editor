#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoDir = path.resolve(__dirname, '..');
const releasePluginDir = path.join(repoDir, 'release', 'amark');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'amark');

if (!fs.existsSync(releasePluginDir)) {
  if (fs.existsSync(path.join(repoDir, 'package.json'))) {
    console.log('[Amark] Building self-contained cross-platform plugin bundle...');
    execSync('pnpm install && pnpm run release:pack', {
      cwd: repoDir,
      stdio: 'inherit',
    });
  } else {
    console.error('Error: release/amark bundle not found.');
    process.exit(1);
  }
}

fs.mkdirSync(targetDir, { recursive: true });
try {
  fs.rmSync(targetDir, { recursive: true, force: true });
} catch {
  // On Windows, if Antigravity holds `cwd` on `targetDir`, `rmSync` may throw EBUSY;
  // fall through to in-place recursive `cpSync(..., { force: true })`.
}
fs.mkdirSync(targetDir, { recursive: true });
fs.cpSync(releasePluginDir, targetDir, { recursive: true, force: true });

console.log(`✅ Installed Amark (${process.platform}) to ${targetDir}`);
console.log('   Open Google Antigravity -> Side Pane (+) -> Amark to start editing.');
