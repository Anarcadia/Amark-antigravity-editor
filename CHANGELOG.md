# Changelog

All notable changes to **Amark** (`Amark-antigravity-editor`) are documented in this file.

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
