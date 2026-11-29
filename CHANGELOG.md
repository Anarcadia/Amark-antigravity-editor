# Changelog

All notable changes to **Amark** (`Amark-antigravity-editor`) are documented in this file.

## [0.3.0-beta.3] - 2026-11-29

### Added
- **Dual-Track Context System (Multi-Pill Fixed Quotes + Silent Real-Time Selection)**:
  - Explicit **`+ 固定引用`** action (available in both WYSIWYG and Source modes) queues multiple fixed quotes onto the host conversation composer via `app.updateModelContext()` (styled in understated inkstone light-gray pills, auto-cleared upon turn submission).
  - Silent background **real-time mouse selection monitoring** via `PreInvocation` hook (`bin/amark-hook`) with SHA-256 delta deduplication and automatic clear notification, paired with a meadow-green breathing live-selection capsule inside the editor.
- **Persistent Borderless Settings & 3-Tone Sync Status Capsule**:
  - Unified top header geometry across Workspace Home, Editor, and Settings with zero-shift `⚙ 设置` trigger and 3-tone sync status pill (`强化同步` green / `握手中` amber / `兜底同步` stone-gray) featuring a delayed beginner-friendly speech-bubble tooltip.
  - Global Settings page persisting font size (`紧凑 / 标准 / 舒适大字`), default editor view (`预览编辑 / 源码`), and live `CJKLetterSpacing` toggle, plus reserved slots for custom editor skins and CJK typography templates/scripts.
- **CJK Typography Optimization Rollback & Template Registry**:
  - Renamed manual typography pass to **`CJK排版优化`** (`⌥⇧F`), added strict single-step **`回滚上次排版优化`** protection (automatically disabled upon any subsequent edit), and introduced extensible `TypographyTemplate` architecture.
- **Native `.md` File Entrypoint & Cross-Workspace Single-File Grant**:
  - Added Antigravity `"file"` entrypoint support (`antigravity-file://` & explicit file links) and single-file external workspace grants (`外部路径` indicator + quick return link on home view) while keeping the session's primary workspace root strictly locked.

### Changed
- **License**: Switched public community edition license to **GNU AGPLv3 (`AGPL-3.0-only`)** with commercial dual-licensing reservation and Contributor License Grant (`CONTRIBUTING.md`), while preserving original `ISC License` notices for incorporated `xiaolai/vmark` modules in `THIRD_PARTY_NOTICES.md`.

## [0.3.0-beta.2] - 2026-11-28

### Changed
- **Session-Locked Immutable Workspace Root**:
  - Each Antigravity conversation session now binds to its own workspace root (via `SessionStart`/`PreInvocation` plugin hooks + `antigravity.google/conversation_id` MCP request metadata).
  - Removed manual workspace-switching UI controls from the home view: the conversation's workspace root is fixed and read-only, while the directory browser strictly navigates subdirectories inside that workspace root to open or create Markdown documents.

## [0.3.0-beta.1] - 2026-11-28

### Added
- **Workspace-First Side-Pane Experience (`aux_pane` & `global`)**:
  - Automatically detects active Antigravity workspace roots via MCP `roots/list` and `notifications/roots/list_changed`.
  - Built-in directory browser with instant filename filtering and one-click `.md` file creation directly inside the target directory.
- **Dual-Mode Lossless Canvas**:
  - Tiptap v3 WYSIWYG rich-text editor (GFM tables, nested task lists, floating quick-AI selection bar) + CodeMirror 6 Markdown source mode.
  - Dedicated collapsible YAML Frontmatter raw editor drawer preventing accidental metadata reformatting.
- **Native VMark CJK Typography Dual Engine**:
  - Integrated VMark's deterministic 30-module `cjkFormatter` (`⌥⇧F` / `Alt+Shift+F`, secondary `⋯` menu, or `amark_edit` `cjk_format` action) with protected-region scanning, cell-by-cell table formatting, and structural integrity verification.
  - Integrated ProseMirror `CJKLetterSpacing` optical decoration plugin (`0.05em` CJK spacing in prose, disabled inside code blocks).
- **True Local-First Auto-Save & Zero-Teardown Safety**:
  - Server-authoritative `DocumentStore` ("Role Inversion" architecture) with 80ms live sync, 450ms debounced atomic disk writeback, and synchronous `flushAllDirtyToDisk()` when the side pane closes without `ui/resource-teardown`.
  - Adaptive dual transport: authenticated loopback WebSocket (`⚡ Live WS`) with automatic zero-config fallback to `@modelcontextprotocol/ext-apps` `app.callServerTool` (`🔗 Native RPC`).
- **Antigravity Native Host Integration**:
  - Live selection pills via `app.updateModelContext()` (zero extra tool calls required to read user selection).
  - Floating quick actions via `app.sendMessage()` and optimistic `expected_revision` concurrency guard with inline `diff-match-patch` AI review banner (**Accept & Save** / **Reject**).
- **Self-Contained Portable Plugin Packaging**:
  - Added `pnpm run release:pack` and `install.sh` producing a zero-hardcoded-path `amark` plugin bundle (`< 3 MB` singlefile UI + `1.5 MB` server bundle).
