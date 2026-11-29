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

// 1. Copy self-contained bundles & notices
fs.copyFileSync(path.join(rootDir, 'dist/server/index.mjs'), path.join(pluginDir, 'bin/server.mjs'));
fs.copyFileSync(path.join(rootDir, 'dist/ui/app.html'), path.join(pluginDir, 'ui/app.html'));
fs.copyFileSync(path.join(rootDir, 'assets/logo.svg'), path.join(pluginDir, 'assets/logo.svg'));
fs.copyFileSync(path.join(rootDir, 'LICENSE'), path.join(pluginDir, 'LICENSE'));
fs.copyFileSync(path.join(rootDir, 'THIRD_PARTY_NOTICES.md'), path.join(pluginDir, 'THIRD_PARTY_NOTICES.md'));
fs.copyFileSync(path.join(rootDir, 'CONTRIBUTING.md'), path.join(pluginDir, 'CONTRIBUTING.md'));
fs.copyFileSync(path.join(rootDir, 'README.md'), path.join(pluginDir, 'README.md'));

const findNodeSnippet = `find_node() {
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
  return 1
}`;

// 2. Write portable MCP server launcher
const launcher = `#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

${findNodeSnippet}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "Error: Node.js (>= 20) is required to run Amark MCP server." >&2
  exit 1
fi
exec "$NODE_BIN" "$SCRIPT_DIR/server.mjs" "$@"
`;
const launcherPath = path.join(pluginDir, 'bin/amark-server');
fs.writeFileSync(launcherPath, launcher, 'utf8');
fs.chmodSync(launcherPath, 0o755);

// 3. Write lightweight SessionStart / PreInvocation hook:
//    - Binds conversationId -> workspaceRoot
//    - On PreInvocation: silently injects current single liveSelection (with delta dedup)
//      and consumes queued pinnedQuotes for the turn
const hookJs = `import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function atomicWrite(target, data) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = target + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, target);
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function clipText(raw, limit = 1600) {
  if (raw.length <= limit) return raw;
  const half = Math.floor((limit - 100) / 2);
  const omitted = raw.length - half * 2;
  return (
    raw.slice(0, half) +
    '\\n...[中间省略 ' +
    omitted +
    ' 字，如需完整段落可调用 amark_read]...\\n' +
    raw.slice(-half)
  );
}

let out = {};

try {
  const raw = fs.readFileSync(0, 'utf8');
  const payload = raw ? JSON.parse(raw) : {};
  const eventArg = process.argv[2] || '';
  const isPreInvocation =
    eventArg === 'pre-invocation' || typeof payload.invocationNum === 'number';

  const dataDir = process.env.PLUGIN_DATA;
  const cid = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
  const ws =
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) ||
    (typeof payload.cwd === 'string' ? payload.cwd : '');

  if (dataDir && cid && ws && !ws.includes('/.gemini/')) {
    const sessionsDir = path.join(dataDir, 'sessions');
    const record = JSON.stringify(
      { conversationId: cid, workspaceRoot: path.resolve(ws), updatedAt: new Date().toISOString() },
      null,
      2
    );
    atomicWrite(path.join(sessionsDir, cid + '.json'), record);
    atomicWrite(path.join(sessionsDir, '_latest.json'), record);
  }

  function toFileUrl(absPath) {
    const normalized = String(absPath || '').replace(/\\\\/g, '/');
    return 'file://' + encodeURI(normalized.startsWith('/') ? normalized : '/' + normalized);
  }

  function buildHandoffPromptBlock(handoff, resolvedWs) {
    const openCallHint = handoff.filePath
      ? '请在本轮回复的第一步立即调用 amark_open(filePath="' +
        handoff.filePath +
        '"' +
        (resolvedWs ? ', workspaceDir="' + resolvedWs + '"' : '') +
        ')，使右侧辅助分屏自动滑出并显示该文章，然后再针对以下选区完成用户请求（如需修改正文请优先使用 amark_edit 的 propose 模式）：'
      : '请针对用户在 Amark 全屏打开的文档（' + handoff.docTitle + '）以下选区完成用户请求：';

    return (
      '[Amark 全屏写作接力任务]\\n' +
      openCallHint +
      '\\n用户指令：「' +
      handoff.promptPrefix +
      '」\\n文档：' +
      (handoff.filePath || handoff.docTitle) +
      '（第 ' +
      handoff.fromLine +
      '-' +
      handoff.toLine +
      ' 行，版本 ' +
      (handoff.revision || 'rev-1') +
      '）\\n选区原文：\\n"""\\n' +
      clipText(String(handoff.selectedText || ''), 1600) +
      '\\n"""'
    );
  }

  // SessionStart: Check Global -> New Conversation Handoff (Active Action Handoff or Passive Recent Doc Handoff)
  if (!isPreInvocation && dataDir && cid) {
    const focusDir = path.join(dataDir, 'focus');
    const sessionsDir = path.join(dataDir, 'sessions');
    const handoffPath = path.join(focusDir, '_global_handoff.json');
    const globalActivePath = path.join(focusDir, '_global_active.json');
    const resolvedWs = ws ? path.resolve(ws) : '';

    const handoff = readJsonSafe(handoffPath);
    const handoffAgeMs =
      handoff && handoff.createdAt ? Date.now() - Date.parse(handoff.createdAt) : Infinity;

    if (handoff && handoffAgeMs >= 0 && handoffAgeMs <= 20 * 60 * 1000) {
      try {
        fs.unlinkSync(handoffPath);
      } catch {
        // ignore
      }
      atomicWrite(
        path.join(sessionsDir, '_handoff_consumed.json'),
        JSON.stringify({ conversationId: cid, consumedAt: new Date().toISOString() })
      );
      if (handoff.filePath) {
        atomicWrite(
          path.join(sessionsDir, cid + '.preload.json'),
          JSON.stringify({ filePath: handoff.filePath, workspaceRoot: resolvedWs || handoff.workspaceRoot })
        );
      }
      const linkMd = handoff.filePath
        ? '[' + handoff.docTitle + '](' + toFileUrl(handoff.filePath) + ')'
        : '**' + handoff.docTitle + '**';
      const userBanner =
        '✦ **已接力全屏写作指令** · ' +
        linkMd +
        '（第 ' +
        handoff.fromLine +
        '–' +
        handoff.toLine +
        ' 行）：*「' +
        handoff.promptPrefix +
        '」* —— 直接发送任意消息（如输入“开始”）即刻自动展开右侧文档并执行，或直接左键点击上方文件名立即展开。';

      out = {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: buildHandoffPromptBlock(handoff, resolvedWs),
              metadata: {
                user_markdown: userBanner,
              },
            },
          },
        ],
      };
    } else {
      const activeGlobal = readJsonSafe(globalActivePath);
      const activeAgeMs =
        activeGlobal && activeGlobal.updatedAt
          ? Date.now() - Date.parse(activeGlobal.updatedAt)
          : Infinity;
      const handedOffList =
        activeGlobal && Array.isArray(activeGlobal.handedOffTo) ? activeGlobal.handedOffTo : [];
      const sameWs =
        !resolvedWs ||
        !activeGlobal?.workspaceRoot ||
        path.resolve(activeGlobal.workspaceRoot) === resolvedWs;

      if (
        activeGlobal &&
        activeGlobal.hasActiveDocument &&
        activeGlobal.filePath &&
        fs.existsSync(activeGlobal.filePath) &&
        sameWs &&
        activeAgeMs >= 0 &&
        activeAgeMs <= 20 * 60 * 1000 &&
        !handedOffList.includes(cid)
      ) {
        activeGlobal.handedOffTo = [...handedOffList, cid].slice(-20);
        atomicWrite(globalActivePath, JSON.stringify(activeGlobal, null, 2));
        atomicWrite(
          path.join(sessionsDir, cid + '.preload.json'),
          JSON.stringify({ filePath: activeGlobal.filePath, workspaceRoot: resolvedWs })
        );
        const linkMd = '[' + activeGlobal.title + '](' + toFileUrl(activeGlobal.filePath) + ')';
        out = {
          injectSteps: [
            {
              systemMessage: {
                systemMessage: '',
                metadata: {
                  user_markdown:
                    '📝 **继续全屏文稿**：刚刚在 Amark 全屏打开了 ' +
                    linkMd +
                    ' —— 单击文件名即可在右侧边栏滑出继续共写。',
                },
              },
            },
          ],
        };
      }
    }
  }

  if (isPreInvocation && dataDir && cid) {
    const focusDir = path.join(dataDir, 'focus');
    const sessionsDir = path.join(dataDir, 'sessions');
    const resolvedWs = ws ? path.resolve(ws) : '';
    const exactFocusPath = path.join(focusDir, cid + '.json');
    let focus = readJsonSafe(exactFocusPath);

    if (!focus) {
      const latestFocus = readJsonSafe(path.join(focusDir, '_latest.json'));
      if (latestFocus && latestFocus.sessionId === 'default') {
        focus = latestFocus;
      }
    }

    const blocks = [];

    // 0) Consume pending Global -> Chat action handoff if user jumped into an existing chat (or SessionStart didn't consume it yet)
    const handoffPath = path.join(focusDir, '_global_handoff.json');
    const handoff = readJsonSafe(handoffPath);
    const handoffAgeMs =
      handoff && handoff.createdAt ? Date.now() - Date.parse(handoff.createdAt) : Infinity;
    if (handoff && handoffAgeMs >= 0 && handoffAgeMs <= 20 * 60 * 1000) {
      try {
        fs.unlinkSync(handoffPath);
      } catch {
        // ignore
      }
      atomicWrite(
        path.join(sessionsDir, '_handoff_consumed.json'),
        JSON.stringify({ conversationId: cid, consumedAt: new Date().toISOString() })
      );
      blocks.push(buildHandoffPromptBlock(handoff, resolvedWs));
    }

    // 1) Fallback for queued fixed quotes if host surface lacked native updateModelContext,
    //    and mark queued quotes consumed for this user turn so next message starts fresh.
    if (focus && Array.isArray(focus.pinnedQuotes) && focus.pinnedQuotes.length > 0) {
      if (!focus.nativeContextActive) {
        const quoteLines = focus.pinnedQuotes.map((q) => {
          const loc = (q.filePath || q.docTitle || '当前文档') + ' (L' + q.fromLine + '-L' + q.toLine + ')';
          return '[引用 #' + q.index + ' · ' + loc + ']\\n"""\\n' + clipText(String(q.text || ''), 1200) + '\\n"""';
        });
        blocks.push('【Amark 本轮固定引用（共 ' + focus.pinnedQuotes.length + ' 处）】\\n' + quoteLines.join('\\n\\n'));
      }
      focus.pinnedQuotes = [];
      if (fs.existsSync(exactFocusPath)) {
        atomicWrite(exactFocusPath, JSON.stringify(focus, null, 2));
      }
      atomicWrite(
        path.join(sessionsDir, cid + '.consumed.json'),
        JSON.stringify({ conversationId: cid, consumedAt: new Date().toISOString() })
      );
    }

    // 2) Silent real-time single liveSelection injection with delta digest gate
    const injectedTrackPath = path.join(focusDir, cid + '.injected.json');
    const prevTrack = readJsonSafe(injectedTrackPath) || { lastHash: null, sameCount: 0 };

    const sel = focus && focus.hasActiveDocument ? focus.liveSelection : null;
    const selText = sel && !sel.isEmpty && typeof sel.text === 'string' ? sel.text.trim() : '';

    if (sel && selText) {
      const hashInput = [
        focus.filePath || focus.title || '',
        sel.fromLine,
        sel.toLine,
        selText,
      ].join('|');
      const selHash = crypto.createHash('sha256').update(hashInput, 'utf8').digest('hex').slice(0, 20);

      if (selHash !== prevTrack.lastHash) {
        const docLabel = focus.filePath || focus.title || '当前文档';
        blocks.push(
          '[Amark 实时框选监控（用户鼠标此刻正在右侧编辑器实时高亮框选以下唯一段落；若用户提及“这段/这里/润色/重写”等而未另行指明位置，默认针对此实时框选内容，并覆盖更早的实时框选）]\\n' +
            '文档：' +
            docLabel +
            '（第 ' +
            sel.fromLine +
            '-' +
            sel.toLine +
            ' 行，版本 ' +
            (focus.revision || 'rev-1') +
            '）\\n"""\\n' +
            clipText(selText, 1600) +
            '\\n"""'
        );
        atomicWrite(injectedTrackPath, JSON.stringify({ lastHash: selHash, sameCount: 0 }));
      } else {
        const nextCount = (prevTrack.sameCount || 0) + 1;
        if (nextCount >= 3) {
          const docLabel = focus.title || focus.filePath || '当前文档';
          blocks.push(
            '[Amark 实时框选保持中：用户仍高亮框选 ' +
              docLabel +
              ' 第 ' +
              sel.fromLine +
              '-' +
              sel.toLine +
              ' 行]'
          );
          atomicWrite(injectedTrackPath, JSON.stringify({ lastHash: selHash, sameCount: 0 }));
        } else {
          atomicWrite(injectedTrackPath, JSON.stringify({ lastHash: selHash, sameCount: nextCount }));
        }
      }
    } else if (prevTrack.lastHash) {
      blocks.push('[Amark 实时框选监控] 用户已取消右侧编辑器中的实时文字框选（当前无实时框选段落）。');
      atomicWrite(injectedTrackPath, JSON.stringify({ lastHash: null, sameCount: 0 }));
    }

    if (blocks.length > 0) {
      out = {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: blocks.join('\\n\\n'),
            },
          },
        ],
      };
    }
  }
} catch {
  // Never fail or block host conversation lifecycle
  out = {};
}
process.stdout.write(JSON.stringify(out) + '\\n');
`;
fs.writeFileSync(path.join(pluginDir, 'bin/hook.mjs'), hookJs, 'utf8');

const hookLauncher = `#!/usr/bin/env bash
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

${findNodeSnippet}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ]; then
  printf '{}\\n'
  exit 0
fi
"$NODE_BIN" "$SCRIPT_DIR/hook.mjs" "$@" 2>/dev/null || printf '{}\\n'
`;
const hookLauncherPath = path.join(pluginDir, 'bin/amark-hook');
fs.writeFileSync(hookLauncherPath, hookLauncher, 'utf8');
fs.chmodSync(hookLauncherPath, 0o755);

// 4. Write hooks.json & minimal rules/AGENTS.md
const hooksJson = {
  'amark-workspace-sync': {
    SessionStart: [
      {
        type: 'command',
        command: './bin/amark-hook session-start',
        timeout: 5,
      },
    ],
    PreInvocation: [
      {
        type: 'command',
        command: './bin/amark-hook pre-invocation',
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

// 5. Write portable plugin.json & mcp_config.json (zero hardcoded host paths)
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

// 6. Create tar.gz and zip archives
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
