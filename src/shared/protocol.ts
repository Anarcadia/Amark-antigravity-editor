import {
  type HostThemeState,
  type SkinPolarity,
  type SkinPresetId,
  SKIN_PRESET_IDS,
  SKIN_PRESETS,
  isValidSkinPreset,
  isHostSkinCurrentlySynced,
  mapHostPresetToAmarkSkin,
  resolveActiveAppearance,
  resolvePairedCounterpart,
  resolvePresetForPolaritySwitch,
} from './skinPresets.js';

export {
  type HostThemeState,
  type SkinPolarity,
  type SkinPresetId,
  SKIN_PRESET_IDS,
  SKIN_PRESETS,
  isValidSkinPreset,
  isHostSkinCurrentlySynced,
  mapHostPresetToAmarkSkin,
  resolveActiveAppearance,
  resolvePairedCounterpart,
  resolvePresetForPolaritySwitch,
};

export type EditorMode = 'wysiwyg' | 'source';

export type VisualSelectionSource = 'mermaid' | 'canvas' | 'diagram';

export interface SelectionInfo {
  text: string;
  isEmpty: boolean;
  fromLine: number;
  toLine: number;
  mode: EditorMode;
  /** Set when selection comes from a rendered read-only diagram/whiteboard rather than editable prose */
  visualSource?: VisualSelectionSource;
}

export interface PinnedQuote {
  id: string;
  index: number;
  filePath: string | null;
  docTitle: string;
  text: string;
  fromLine: number;
  toLine: number;
  revision: string;
  createdAt: string;
  visualSource?: VisualSelectionSource;
  /** Optional inline user note placed immediately after this quote in the stream composer */
  note?: string;
}

export type ThemeMode = 'system' | 'light' | 'dark';

export type LocaleId = 'zh-CN' | 'en' | 'ja' | 'ko';

export type TypographyTemplateId =
  | 'vmark-default'
  | 'light-novel-corner'
  | 'clean-no-space'
  | 'english-prose'
  | 'ja-standard'
  | 'ja-novel';

export type ReformatPresetId = 'markdown-repair' | 'unicode-plain' | 'obsidian-syntax';

export type QuickAiActionKind = 'de_ai' | 'expand' | 'reformat' | 'quick_translate' | 'ask';

export type TranslateTargetLang = 'zh-CN' | 'en' | 'ja' | 'ko';

export type RefinedStyleId =
  | 'storytelling'
  | 'elegant'
  | 'formal'
  | 'technical'
  | 'academic'
  | 'business'
  | 'conversational'
  | 'humorous'
  | 'literal';

export type RefinedDeliveryChoice = 'overwrite' | 'new_file';

export type RefinedScope = 'selection' | 'document';

export interface PendingHookDirective {
  id: string;
  kind: 'quick_translate' | 'refined_selection' | 'refined_document';
  targetSessionId?: string;
  baseRevision?: string;
  uiLocale: LocaleId;
  targetLang: TranslateTargetLang;
  styleId?: RefinedStyleId;
  deliveryChoice?: RefinedDeliveryChoice;
  customGlossary?: string;
  createdAt: string;
}

export interface AmarkSettings {
  locale: LocaleId;
  themeMode: ThemeMode;
  skinPreset: SkinPresetId;
  /** When `themeMode === 'system'` and `chuanban-antigravity-theme` is active, mirror matching host skin presets automatically */
  syncHostSkin?: boolean;
  cjkTemplateId: TypographyTemplateId;
  cjkVisualSpacing: boolean;
  editorFontSize: 'sm' | 'md' | 'lg';
  defaultMode: EditorMode;
  /** Custom user override for preset #1 (De-AI); empty string uses built-in locale default */
  deAiPrompt?: string;
  /** Custom user override for preset #2 (Expand); empty string uses built-in locale default */
  expandPrompt?: string;
  /** Selected immutable built-in preset for the "转排版 (Reformat)" floating action */
  reformatPresetId?: ReformatPresetId;
  /** Optional custom terminology glossary (one per line: Source -> Target) for Refined Translate */
  translateGlossary?: string;
  /** Optional pinned default workspace root for standalone `global` view; null/empty follows latest active session */
  pinnedGlobalWorkspace?: string | null;
  /** Recently visited custom workspace roots in standalone `global` view */
  savedGlobalWorkspaces?: string[];
}

export const DEFAULT_AMARK_SETTINGS: AmarkSettings = {
  locale: 'zh-CN',
  themeMode: 'system',
  skinPreset: 'meadow-inkstone',
  syncHostSkin: true,
  cjkTemplateId: 'vmark-default',
  cjkVisualSpacing: true,
  editorFontSize: 'md',
  defaultMode: 'wysiwyg',
  deAiPrompt: '',
  expandPrompt: '',
  reformatPresetId: 'markdown-repair',
  translateGlossary: '',
  pinnedGlobalWorkspace: null,
  savedGlobalWorkspaces: [],
};

export interface ReviewProposal {
  id: string;
  baseRevision: string;
  baseContent?: string;
  proposedContent: string;
  summary: string;
  createdAt: string;
}

export interface LastAiEditInfo {
  id: string;
  summary: string;
  afterRevision: string;
  stepCount?: number;
  createdAt: string;
}

export interface DiskConflictInfo {
  detectedAt: string;
  diskHash: string;
  message: string;
}

export interface PluginUpdateStatus {
  runningVersion: string;
  installedVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  pendingActivation: boolean;
  canRollback: boolean;
  rollbackVersion: string | null;
  checking: boolean;
  updating: boolean;
  mirrorId: 'cloudflare-r2' | 'github-release' | 'loopback-test' | null;
  releasedAt: string | null;
  changelog: string[];
  lastCheckedAt: string | null;
  statusMessage: string | null;
  errorMessage: string | null;
  fullReleaseUrl: string | null;
}

export interface DirectoryEntry {
  name: string;
  path: string;
  kind: 'directory' | 'file';
  updatedAt?: string;
  size?: number;
}

export interface KnownWorkspaceItem {
  path: string;
  name: string;
}

export interface WorkspaceState {
  workspaceRoot: string;
  workspaceName: string;
  currentDir: string;
  relativeDir: string;
  parentDir: string | null;
  entries: DirectoryEntry[];
  isGlobalSession?: boolean;
  pinnedGlobalWorkspace?: string | null;
  knownWorkspaces?: KnownWorkspaceItem[];
}

export interface HostFileDescriptor {
  name: string;
  resourceUri: string;
}

export interface GlobalChatHandoff {
  id: string;
  filePath: string | null;
  docTitle: string;
  workspaceRoot: string;
  revision: string;
  selectedText: string;
  fromLine: number;
  toLine: number;
  promptPrefix: string;
  pendingDirective?: PendingHookDirective | null;
  /**
   * Optional originating workspace root(s) allowed to claim an auto-activated handoff within a short
   * grace window if the host/theme bridge falls back to creating the new conversation in the caller's
   * active workspace instead of the document's owning workspace.
   */
  fallbackWorkspaceRoots?: string[];
  /** Originating conversation ID so the source chat never steals its own handoff */
  originSessionId?: string | null;
  /** True when only a newly started session should claim this handoff */
  preferNewSession?: boolean;
  /** Snapshot of already-known conversation IDs at handoff creation time */
  excludedSessionIds?: string[];
  /** True when programmatically launched via ConversationService/CreateConversation or ui/message(target="new") */
  autoActivated?: boolean;
  /** True when `prompt` was already submitted in CreateConversation / ui/message so Hook does not duplicate user instruction text */
  promptAlreadySubmitted?: boolean;
  /** True when user launched an idle blank conversation from file tree right-click */
  idlePreloadOnly?: boolean;
  /** True when outer theme bridge automatically opens the right-side Amark aux_pane */
  auxPaneAutoOpened?: boolean;
  createdAt: string;
}

export interface NativeNewConversationPrepared {
  ok: boolean;
  handoffId: string;
  workspaceRoot: string;
  workspaceName: string;
  docTitle: string;
  revision: string;
  error?: string;
}

export interface WorkspaceProjectPreview {
  filePath: string;
  workspaceRoot: string;
  workspaceName: string;
  projectId: string | null;
  isCrossWorkspace: boolean;
  bridgeReady: boolean;
  themeBridgeCreateReady?: boolean;
}

export interface StartConversationResult {
  ok: boolean;
  conversationId?: string;
  workspaceRoot: string;
  workspaceName: string;
  projectId: string | null;
  mode: 'running' | 'idle' | 'theme_bridge' | 'fallback_handoff';
  themeCreateRequestId?: string;
  message: string;
}

export interface DocumentSnapshot {
  sessionId: string;
  hasActiveDocument: boolean;
  docId: string;
  filePath: string | null;
  hostResourceUri?: string | null;
  isExternalPath?: boolean;
  isArtifactFile?: boolean;
  title: string;
  content: string;
  deferredContent?: boolean;
  revision: string;
  dirty: boolean;
  saving: boolean;
  lastSavedAt: string | null;
  externalModified: boolean;
  diskConflict?: DiskConflictInfo | null;
  updatedAt: string;
  selection: SelectionInfo | null;
  pinnedQuotes: PinnedQuote[];
  /** Optional introductory note placed before the first pinned quote */
  pinnedLeadNote?: string;
  pendingProposal: ReviewProposal | null;
  lastAiEdit?: LastAiEditInfo | null;
  pendingGlobalHandoff?: GlobalChatHandoff | null;
  activeDocWorkspace?: WorkspaceProjectPreview | null;
  canCreateConversation?: boolean;
  bridgeSource?: 'server_env' | 'hook_bridge' | 'none';
  knownProjectsCount?: number;
  /** True when `chuanban-antigravity-theme(-patch)` is installed and enabled (`enabled !== false`) */
  chuanbanThemeActive?: boolean;
  /** True when the live `chuanban-antigravity-theme` daemon advertises automated New Conversation creation */
  themeBridgeCreateReady?: boolean;
  /** Live host day/night & preset state published by `chuanban-antigravity-theme(-patch)` v6.3.4+ */
  hostThemeState?: HostThemeState | null;
  recentFiles: string[];
  externalRecentFiles: string[];
  sessionArtifacts?: DirectoryEntry[];
  workspace: WorkspaceState;
  settings: AmarkSettings;
  updateStatus?: PluginUpdateStatus;
}

export interface BootConfig {
  wsPort?: number;
  wsToken?: string;
  mediaToken?: string;
  defaultSessionId?: string;
  supportsSelectionOnlySync?: boolean;
  chuanbanThemeActive?: boolean;
  hostThemeState?: HostThemeState | null;
}

export type TransportKind = 'ws' | 'rpc' | 'connecting';

export type PathProbeReasonCode =
  | 'ok'
  | 'existing_same_name_in_dir'
  | 'not_found'
  | 'is_directory'
  | 'unsupported_ext'
  | 'forbidden_path'
  | 'unreadable'
  | 'web_url_unsupported'
  | 'invalid_filename';

export interface PathProbeResult {
  inputKind: 'empty' | 'filename' | 'local_path' | 'web_url';
  canOpen: boolean;
  canCreate: boolean;
  resolvedPath: string | null;
  displayPath: string | null;
  scope: 'workspace' | 'artifact' | 'external' | null;
  isDirectory?: boolean;
  appendedMdExt?: boolean;
  lineAnchor?: { startLine: number; endLine?: number } | null;
  reasonCode: PathProbeReasonCode;
}

export interface StartupDiagnosticPayload {
  clientOs: 'win32' | 'darwin';
  hostConnectMs: number;
  hostConnectOk: boolean;
  hostConnectAttempts: number;
  hostConnectRecoveredLater: boolean;
  hostConnectError?: string | null;
  wsConnectMs: number;
  initialWsFailed: boolean;
  firstSnapshotMs: number;
  transportKind: TransportKind;
  recordedAt: string;
}

export type WsClientMessage =
  | { type: 'auth'; token: string; sessionId?: string; clientId?: string }
  | { type: 'bind_session'; sessionId: string }
  | { type: 'get_state'; sessionId?: string }
  | {
      type: 'sync';
      requestId?: string;
      clientId?: string;
      sessionId?: string;
      docId: string;
      content?: string;
      expectedRevision?: string;
      selection?: SelectionInfo | null;
      nativeContextActive?: boolean;
      forceSelectionInject?: boolean;
      pendingDirective?: PendingHookDirective | null;
    }
  | {
      type: 'pin_add';
      requestId?: string;
      sessionId?: string;
      selection?: SelectionInfo;
      nativeContextActive?: boolean;
    }
  | {
      type: 'pin_remove';
      requestId?: string;
      sessionId?: string;
      pinId: string;
      nativeContextActive?: boolean;
    }
  | {
      type: 'pin_clear';
      requestId?: string;
      sessionId?: string;
      nativeContextActive?: boolean;
    }
  | {
      type: 'pin_update_composer';
      requestId?: string;
      sessionId?: string;
      leadNote?: string;
      notesById?: Record<string, string>;
      orderedPinIds?: string[];
    }
  | {
      type: 'update_settings';
      requestId?: string;
      sessionId?: string;
      patch: Partial<AmarkSettings>;
    }
  | {
      type: 'queue_global_handoff';
      requestId?: string;
      sessionId?: string;
      promptPrefix: string;
      selection: SelectionInfo;
      pendingDirective?: PendingHookDirective | null;
    }
  | {
      type: 'clear_global_handoff';
      requestId?: string;
      sessionId?: string;
    }
  | { type: 'save'; requestId?: string; sessionId?: string; docId: string; saveAsPath?: string }
  | { type: 'save_copy'; requestId?: string; sessionId?: string; docId?: string; targetPath: string }
  | {
      type: 'open_file';
      requestId?: string;
      sessionId?: string;
      filePath: string;
      grantExternal?: boolean;
    }
  | {
      type: 'probe_path_input';
      requestId: string;
      sessionId?: string;
      rawInput: string;
    }
  | {
      type: 'mount_host_file';
      requestId?: string;
      sessionId?: string;
      resourceUri: string;
      name: string;
      content: string;
    }
  | { type: 'browse_dir'; requestId?: string; sessionId?: string; dirPath?: string }
  | {
      type: 'set_global_workspace';
      requestId?: string;
      sessionId?: string;
      workspacePath?: string;
      pinMode?: 'keep' | 'pin' | 'unpin';
    }
  | {
      type: 'create_file';
      requestId?: string;
      sessionId?: string;
      dirPath?: string;
      fileName: string;
      initialContent?: string;
    }
  | { type: 'close_to_workspace'; requestId?: string; sessionId?: string }
  | {
      type: 'review';
      requestId?: string;
      sessionId?: string;
      docId: string;
      decision: 'accept' | 'reject' | 'undo_ai' | 'dismiss_ai_undo';
    }
  | {
      type: 'resolve_disk_conflict';
      requestId?: string;
      sessionId?: string;
      docId: string;
      resolution: 'keep_local' | 'load_disk';
    }
  | {
      type: 'plugin_update';
      requestId?: string;
      sessionId?: string;
      action: 'check' | 'install' | 'rollback';
      force?: boolean;
    }
  | {
      type: 'preview_conversation_workspace';
      requestId?: string;
      sessionId?: string;
      filePath: string;
    }
    | {
      type: 'start_conversation';
      requestId?: string;
      idempotencyKey?: string;
      sessionId?: string;
      filePath?: string;
      prompt?: string;
      title?: string;
      model?: string;
      selection?: SelectionInfo | null;
      pendingDirective?: PendingHookDirective | null;
    }
  | {
      type: 'prepare_native_new_conversation';
      requestId?: string;
      sessionId?: string;
      filePath?: string;
      prompt?: string;
      selection?: SelectionInfo | null;
      pendingDirective?: PendingHookDirective | null;
    }
  | {
      type: 'commit_native_new_conversation';
      requestId?: string;
      sessionId?: string;
      handoffId: string;
      conversationId: string;
      filePath?: string;
      selection?: SelectionInfo | null;
    }
  | {
      type: 'abort_native_new_conversation';
      requestId?: string;
      sessionId?: string;
      handoffId: string;
    }
  | {
      type: 'startup_diag';
      diagnostic: StartupDiagnosticPayload;
    }
  | { type: 'ping' };

export type WsServerMessage =
  | { type: 'auth_ok'; sessionId: string }
  | { type: 'auth_error'; message: string }
  | { type: 'state'; snapshot: DocumentSnapshot; originClientId?: string; requestId?: string }
  | { type: 'session_rebound'; sessionId: string; snapshot: DocumentSnapshot }
  | {
      type: 'sync_ack';
      requestId?: string;
      clientId?: string;
      docId?: string;
      revision: string;
      dirty: boolean;
      conflict?: boolean;
      snapshot?: DocumentSnapshot;
    }
  | {
      type: 'workspace_preview';
      requestId?: string;
      preview: WorkspaceProjectPreview;
    }
  | {
      type: 'path_probe_result';
      requestId?: string;
      probe: PathProbeResult;
    }
  | {
      type: 'native_new_prepared';
      requestId?: string;
      prepared: NativeNewConversationPrepared;
    }
  | {
      type: 'conversation_started';
      requestId?: string;
      result: StartConversationResult;
      snapshot?: DocumentSnapshot;
    }
  | { type: 'error'; requestId?: string; code: string; message: string }
  | { type: 'pong' };
