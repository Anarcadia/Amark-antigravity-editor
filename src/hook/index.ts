import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  atomicWriteFileSyncCrossPlatform,
  isInternalPluginOrHiddenDirPlatform,
  isSameFsPath,
  normalizeCanonicalPath,
  toPortableFileUrl,
} from '../server/fsPlatform.js';
import type { GlobalChatHandoff, LocaleId, PinnedQuote, SelectionInfo } from '../shared/protocol.js';
import { resolveEffectiveLocale } from '../shared/i18n/index.js';

interface FocusFilePayload {
  sessionId?: string;
  locale?: LocaleId;
  hasActiveDocument?: boolean;
  docId?: string;
  filePath?: string | null;
  title?: string;
  revision?: string;
  nativeContextActive?: boolean;
  liveSelection?: SelectionInfo | null;
  selectionUpdatedAt?: string | null;
  pinnedQuotes?: PinnedQuote[];
  updatedAt?: string;
}

interface GlobalActivePayload {
  hasActiveDocument?: boolean;
  filePath?: string | null;
  title?: string;
  workspaceRoot?: string;
  updatedAt?: string;
  handedOffTo?: string[];
}

interface ConsumedPinsRecord {
  conversationId: string;
  consumedPinIds: string[];
  consumedAt: string;
}

interface InjectedSelectionTrack {
  lastHash: string | null;
  sameCount: number;
}

const HANDOFF_TTL_MS = 20 * 60 * 1000;
const SELECTION_TTL_MS = 15 * 60 * 1000;

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function clipText(raw: string, limit = 1600, isEn = false): string {
  if (raw.length <= limit) return raw;
  const half = Math.floor((limit - 100) / 2);
  const omitted = raw.length - half * 2;
  return (
    raw.slice(0, half) +
    (isEn
      ? `\n...[omitted ${omitted} chars; call amark_read if full passage is needed]...\n`
      : `\n...[中间省略 ${omitted} 字，如需完整段落可调用 amark_read]...\n`) +
    raw.slice(-half)
  );
}

function buildHandoffPromptBlock(
  handoff: GlobalChatHandoff,
  resolvedWs: string,
  isEn = false
): string {
  if (isEn) {
    const openCallHint = handoff.filePath
      ? `In the very first step of your reply, call amark_open(filePath=${JSON.stringify(handoff.filePath)}${
          resolvedWs ? `, workspaceDir=${JSON.stringify(resolvedWs)}` : ''
        }) so the right side pane opens this document automatically, then fulfill the user's request on the selected passage (call amark_edit directly to update the right-pane document in place):`
      : `Please fulfill the user's request on the following passage from "${handoff.docTitle}" opened in Amark:`;

    return (
      `[Amark Full-Page Writing Handoff]\n` +
      `${openCallHint}\n` +
      `User instruction: "${handoff.promptPrefix}"\n` +
      `Document: ${handoff.filePath || handoff.docTitle} (Lines ${handoff.fromLine}-${handoff.toLine}, Rev ${
        handoff.revision || 'rev-1'
      })\n` +
      `Selected text:\n"""\n${clipText(String(handoff.selectedText || ''), 1600, true)}\n"""`
    );
  }

  const openCallHint = handoff.filePath
    ? `请在本轮回复的第一步立即调用 amark_open(filePath=${JSON.stringify(handoff.filePath)}${
        resolvedWs ? `, workspaceDir=${JSON.stringify(resolvedWs)}` : ''
      })，使右侧辅助分屏自动滑出并显示该文章，然后再针对以下选区完成用户请求（如需修改正文请直接调用 amark_edit 在右侧原位生效）：`
    : `请针对用户在 Amark 全屏打开的文档（${handoff.docTitle}）以下选区完成用户请求：`;

  return (
    `[Amark 全屏写作接力任务]\n` +
    `${openCallHint}\n` +
    `用户指令：「${handoff.promptPrefix}」\n` +
    `文档：${handoff.filePath || handoff.docTitle}（第 ${handoff.fromLine}-${handoff.toLine} 行，版本 ${
      handoff.revision || 'rev-1'
    }）\n` +
    `选区原文：\n"""\n${clipText(String(handoff.selectedText || ''), 1600, false)}\n"""`
  );
}

/**
 * Atomically claim `_global_handoff.json` via `fs.renameSync` ONLY if unexpired and matching workspace.
 */
function tryClaimGlobalHandoff(
  focusDir: string,
  sessionsDir: string,
  cid: string,
  resolvedWs: string
): GlobalChatHandoff | null {
  const handoffPath = path.join(focusDir, '_global_handoff.json');
  const peek = readJsonSafe<GlobalChatHandoff>(handoffPath);
  if (!peek) return null;

  const ageMs = peek.createdAt ? Date.now() - Date.parse(peek.createdAt) : Infinity;
  if (ageMs < 0 || ageMs > HANDOFF_TTL_MS) {
    try {
      fs.unlinkSync(handoffPath);
    } catch {
      // ignore
    }
    return null;
  }

  // Do NOT allow an unrelated workspace or background worker to steal the user's global handoff
  if (resolvedWs && peek.workspaceRoot && !isSameFsPath(peek.workspaceRoot, resolvedWs)) {
    return null;
  }

  const claimPath = `${handoffPath}.claim.${process.pid}.${cid}`;
  try {
    fs.renameSync(handoffPath, claimPath);
  } catch {
    // Another session claimed it first
    return null;
  }

  const claimed = readJsonSafe<GlobalChatHandoff>(claimPath) ?? peek;
  try {
    fs.unlinkSync(claimPath);
  } catch {
    // ignore
  }

  atomicWriteFileSyncCrossPlatform(
    path.join(sessionsDir, '_handoff_consumed.json'),
    JSON.stringify({
      id: claimed.id,
      conversationId: cid,
      consumedAt: new Date().toISOString(),
    })
  );
  return claimed;
}

export function runHookFromPayload(
  payload: Record<string, unknown>,
  eventArg: string,
  dataDir: string | undefined
): Record<string, unknown> {
  if (!dataDir) return {};

  const isPreInvocation =
    eventArg === 'pre-invocation' || typeof payload.invocationNum === 'number';
  const rawCid =
    typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
  const cid = /^[A-Za-z0-9._-]{1,128}$/.test(rawCid) ? rawCid : '';
  const wsRaw =
    (Array.isArray(payload.workspacePaths) && typeof payload.workspacePaths[0] === 'string'
      ? payload.workspacePaths[0]
      : '') || (typeof payload.cwd === 'string' ? payload.cwd : '');

  const hasValidWs = Boolean(wsRaw && !isInternalPluginOrHiddenDirPlatform(wsRaw));
  const resolvedWs = hasValidWs ? normalizeCanonicalPath(wsRaw) : '';
  const sessionsDir = path.join(dataDir, 'sessions');
  const focusDir = path.join(dataDir, 'focus');
  const exactFocusPath = cid ? path.join(focusDir, `${cid}.json`) : '';
  const focus = exactFocusPath ? readJsonSafe<FocusFilePayload>(exactFocusPath) : null;
  // Prefer lightweight `focus.locale` on PreInvocation hot path (`P2-7`); only read `state.json` if absent
  const rawLocale =
    focus?.locale ??
    readJsonSafe<{ settings?: { locale?: LocaleId } }>(path.join(dataDir, 'state.json'))?.settings
      ?.locale;
  const isEn = resolveEffectiveLocale(rawLocale) === 'en';

  // Persist session -> workspaceRoot only when absent or changed (avoiding redundant per-step disk writes)
  if (cid && resolvedWs) {
    const sessionFile = path.join(sessionsDir, `${cid}.json`);
    const existing = readJsonSafe<{ workspaceRoot?: string }>(sessionFile);
    if (!existing?.workspaceRoot || !isSameFsPath(existing.workspaceRoot, resolvedWs)) {
      const record = JSON.stringify(
        {
          conversationId: cid,
          workspaceRoot: resolvedWs,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      );
      atomicWriteFileSyncCrossPlatform(sessionFile, record);
      if (!isPreInvocation) {
        atomicWriteFileSyncCrossPlatform(path.join(sessionsDir, '_latest.json'), record);
      }
    } else if (!isPreInvocation) {
      atomicWriteFileSyncCrossPlatform(
        path.join(sessionsDir, '_latest.json'),
        JSON.stringify(
          {
            conversationId: cid,
            workspaceRoot: resolvedWs,
            updatedAt: new Date().toISOString(),
          },
          null,
          2
        )
      );
    }
  }

  if (!cid) return {};

  // SessionStart: Check Global -> New Conversation Handoff (only when workspace is resolved)
  if (!isPreInvocation) {
    const handoff = resolvedWs
      ? tryClaimGlobalHandoff(focusDir, sessionsDir, cid, resolvedWs)
      : null;
    if (handoff) {
      if (handoff.filePath) {
        atomicWriteFileSyncCrossPlatform(
          path.join(sessionsDir, `${cid}.preload.json`),
          JSON.stringify({
            filePath: handoff.filePath,
            workspaceRoot: resolvedWs || handoff.workspaceRoot,
          })
        );
      }
      const linkMd = handoff.filePath
        ? `[${handoff.docTitle}](${toPortableFileUrl(handoff.filePath)})`
        : `**${handoff.docTitle}**`;
      const userBanner = isEn
        ? `✦ **Queued Writing Handoff** · ${linkMd} (Lines ${handoff.fromLine}–${handoff.toLine}): *"${handoff.promptPrefix}"* — Send any message (e.g. "go") to open the document in the right pane and run it, or click the file link above directly.`
        : `✦ **已接力全屏写作指令** · ${linkMd}（第 ${handoff.fromLine}–${handoff.toLine} 行）：` +
          `*「${handoff.promptPrefix}」* —— 直接发送任意消息（如输入“开始”）即刻自动展开右侧文档并执行，或直接左键点击上方文件名立即展开。`;

      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: buildHandoffPromptBlock(handoff, resolvedWs, isEn),
              metadata: { user_markdown: userBanner },
            },
          },
        ],
      };
    }

    const globalActivePath = path.join(focusDir, '_global_active.json');
    const activeGlobal = readJsonSafe<GlobalActivePayload>(globalActivePath);
    const activeAgeMs =
      activeGlobal?.updatedAt ? Date.now() - Date.parse(activeGlobal.updatedAt) : Infinity;
    const handedOffList = Array.isArray(activeGlobal?.handedOffTo)
      ? activeGlobal.handedOffTo
      : [];
    const sameWs =
      !resolvedWs ||
      !activeGlobal?.workspaceRoot ||
      isSameFsPath(activeGlobal.workspaceRoot, resolvedWs);

    if (
      activeGlobal &&
      activeGlobal.hasActiveDocument &&
      activeGlobal.filePath &&
      fs.existsSync(activeGlobal.filePath) &&
      sameWs &&
      activeAgeMs >= 0 &&
      activeAgeMs <= HANDOFF_TTL_MS &&
      !handedOffList.includes(cid)
    ) {
      activeGlobal.handedOffTo = [...handedOffList, cid].slice(-20);
      atomicWriteFileSyncCrossPlatform(globalActivePath, JSON.stringify(activeGlobal, null, 2));
      atomicWriteFileSyncCrossPlatform(
        path.join(sessionsDir, `${cid}.preload.json`),
        JSON.stringify({
          filePath: activeGlobal.filePath,
          workspaceRoot: resolvedWs || activeGlobal.workspaceRoot || '',
        })
      );
      const linkMd = `[${activeGlobal.title || path.basename(activeGlobal.filePath)}](${toPortableFileUrl(
        activeGlobal.filePath
      )})`;
      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: '',
              metadata: {
                user_markdown: isEn
                  ? `📝 **Continue Full-Page Draft**: Recently opened ${linkMd} in Amark — click the filename to slide it open in the right side pane.`
                  : `📝 **继续全屏文稿**：刚刚在 Amark 全屏打开了 ${linkMd} —— 单击文件名即可在右侧边栏滑出继续共写。`,
              },
            },
          },
        ],
      };
    }
    return {};
  }

  // PreInvocation:
  const blocks: string[] = [];
  const isFirstStepOfTurn =
    typeof payload.invocationNum !== 'number' || payload.invocationNum <= 1;

  // 0) Consume pending Global -> Chat action handoff ONLY if this session already bound to the matching workspace
  //    (and skip subagent sessions that have no matching workspace / focus)
  if (resolvedWs) {
    const handoff = tryClaimGlobalHandoff(focusDir, sessionsDir, cid, resolvedWs);
    if (handoff) {
      blocks.push(buildHandoffPromptBlock(handoff, resolvedWs, isEn));
    }
  }

  // 1) Race-free pinned quote consumption via additive `consumedPinIds` (never overwrites focus/<cid>.json!)
  if (focus && Array.isArray(focus.pinnedQuotes) && focus.pinnedQuotes.length > 0) {
    const consumedRecordPath = path.join(sessionsDir, `${cid}.consumed.json`);
    const prevConsumed = readJsonSafe<ConsumedPinsRecord>(consumedRecordPath);
    const alreadyConsumedSet = new Set(prevConsumed?.consumedPinIds ?? []);
    const unconsumedPins = focus.pinnedQuotes.filter((q) => !alreadyConsumedSet.has(q.id));

    if (unconsumedPins.length > 0) {
      if (!focus.nativeContextActive) {
        const quoteLines = unconsumedPins.map((q) => {
          const fallbackDoc = isEn ? 'Current Document' : '当前文档';
          const loc = `${q.filePath || q.docTitle || fallbackDoc} (L${q.fromLine}-L${q.toLine})`;
          const head = isEn ? `[Quote #${q.index} · ${loc}]` : `[引用 #${q.index} · ${loc}]`;
          return `${head}\n"""\n${clipText(String(q.text || ''), 1200, isEn)}\n"""`;
        });
        blocks.push(
          isEn
            ? `[Amark Pinned Quotes (${unconsumedPins.length} total)]\n${quoteLines.join('\n\n')}`
            : `【Amark 本轮固定引用（共 ${unconsumedPins.length} 处）】\n${quoteLines.join('\n\n')}`
        );
      }
      const mergedIds = [...alreadyConsumedSet, ...unconsumedPins.map((q) => q.id)].slice(-60);
      atomicWriteFileSyncCrossPlatform(
        consumedRecordPath,
        JSON.stringify({
          conversationId: cid,
          consumedPinIds: mergedIds,
          consumedAt: new Date().toISOString(),
        })
      );
    }
  }

  // 2) Freshness-gated real-time single `liveSelection` injection with delta digest gate
  const injectedTrackPath = path.join(focusDir, `${cid}.injected.json`);
  const prevTrack = readJsonSafe<InjectedSelectionTrack>(injectedTrackPath) ?? {
    lastHash: null,
    sameCount: 0,
  };

  const sel = focus && focus.hasActiveDocument ? focus.liveSelection : null;
  const selAgeMs =
    focus?.selectionUpdatedAt
      ? Date.now() - Date.parse(focus.selectionUpdatedAt)
      : focus?.updatedAt
        ? Date.now() - Date.parse(focus.updatedAt)
        : Infinity;
  const isFreshSelection = selAgeMs >= 0 && selAgeMs <= SELECTION_TTL_MS;
  const selText =
    isFreshSelection && sel && !sel.isEmpty && typeof sel.text === 'string'
      ? sel.text.trim()
      : '';

  if (sel && selText && focus) {
    const hashInput = [
      focus.filePath || focus.title || '',
      sel.fromLine,
      sel.toLine,
      selText,
    ].join('|');
    const selHash = crypto.createHash('sha256').update(hashInput, 'utf8').digest('hex').slice(0, 20);

    if (selHash !== prevTrack.lastHash) {
      const docLabel = focus.filePath || focus.title || (isEn ? 'Current Document' : '当前文档');
      blocks.push(
        isEn
          ? `[Amark Live Selection Monitor (The user is currently highlighting this passage in the right editor; if the user refers to "this passage / polish / rewrite" without specifying another location, apply to this live selection, superseding earlier live selections)]\n` +
              `Document: ${docLabel} (Lines ${sel.fromLine}-${sel.toLine}, Rev ${
                focus.revision || 'rev-1'
              })\n"""\n${clipText(selText, 1600, true)}\n"""`
          : `[Amark 实时框选监控（用户鼠标此刻正在右侧编辑器实时高亮框选以下唯一段落；若用户提及“这段/这里/润色/重写”等而未另行指明位置，默认针对此实时框选内容，并覆盖更早的实时框选）]\n` +
              `文档：${docLabel}（第 ${sel.fromLine}-${sel.toLine} 行，版本 ${
                focus.revision || 'rev-1'
              }）\n"""\n${clipText(selText, 1600, false)}\n"""`
      );
      atomicWriteFileSyncCrossPlatform(
        injectedTrackPath,
        JSON.stringify({ lastHash: selHash, sameCount: 0 })
      );
    } else if (isFirstStepOfTurn) {
      const nextCount = (prevTrack.sameCount || 0) + 1;
      if (nextCount >= 3) {
        const docLabel = focus.title || focus.filePath || (isEn ? 'Current Document' : '当前文档');
        blocks.push(
          isEn
            ? `[Amark Live Selection Held: user still highlights ${docLabel} Lines ${sel.fromLine}-${sel.toLine}]`
            : `[Amark 实时框选保持中：用户仍高亮框选 ${docLabel} 第 ${sel.fromLine}-${sel.toLine} 行]`
        );
        atomicWriteFileSyncCrossPlatform(
          injectedTrackPath,
          JSON.stringify({ lastHash: selHash, sameCount: 0 })
        );
      } else {
        atomicWriteFileSyncCrossPlatform(
          injectedTrackPath,
          JSON.stringify({ lastHash: selHash, sameCount: nextCount })
        );
      }
    }
  } else if (prevTrack.lastHash && isFirstStepOfTurn) {
    blocks.push(
      isEn
        ? '[Amark Live Selection Monitor] The user cleared the live text selection in the right editor (no active live selection).'
        : '[Amark 实时框选监控] 用户已取消右侧编辑器中的实时文字框选（当前无实时框选段落）。'
    );
    atomicWriteFileSyncCrossPlatform(
      injectedTrackPath,
      JSON.stringify({ lastHash: null, sameCount: 0 })
    );
  }

  if (blocks.length === 0) return {};
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: blocks.join('\n\n'),
        },
      },
    ],
  };
}

function main(): void {
  let out: Record<string, unknown> = {};
  try {
    const raw = fs.readFileSync(0, 'utf8');
    const payload = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const eventArg = process.argv[2] || '';
    out = runHookFromPayload(payload, eventArg, process.env.PLUGIN_DATA);
  } catch {
    out = {};
  }
  process.stdout.write(JSON.stringify(out) + '\n');
}

// Execute CLI main only when invoked directly as `hook.mjs` (allowing unit tests to import `runHookFromPayload`)
const isDirectCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /(?:^|[\\/])hook\.(mjs|js|ts)$/i.test(process.argv[1]);

if (isDirectCli) {
  main();
}
