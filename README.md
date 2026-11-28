# Amark (`Amark-antigravity-editor`)

**Amark** is a local-first, side-pane collaborative Markdown editor **MCP App** (`SEP-1865`) built specifically for **Google Antigravity**.

Chat with your Agent on the left while editing real workspace `.md` files side-by-side on the right — featuring WYSIWYG + Source dual modes, automatic host workspace alignment, instant selection context pills, optimistic revision locking, inline AI diff review, and VMark's battle-tested CJK typography engine.

---

## ✨ Highlights

- **Workspace-First & True Auto-Save**: Automatically aligns with your active Antigravity workspace via MCP `roots/list`. Browse folders, open or create `.md` files in place, and write freely — edits stream to the local server in `80ms`, auto-save atomically to disk in `450ms`, and flush synchronously the instant a side pane closes (immune to Antigravity's zero-teardown `iframe` lifecycle).
- **Zero-Tool-Call Selection Pills (`updateModelContext`)**: Highlight any passage in the right pane and a native context pill immediately appears above your Antigravity chat input — no copy-pasting and no wasted `read_selection` tool calls.
- **WYSIWYG + CodeMirror 6 Source Mode**: Switch seamlessly between Tiptap v3 rich-text editing (GFM tables, task lists, floating quick-AI actions) and CodeMirror 6 raw Markdown editing, with a collapsible **YAML Frontmatter guard drawer** that never mangles metadata or comments.
- **Inline AI Diff Review + Revision Guard**: Agent edits via `amark_edit` check `expected_revision` to prevent overwriting concurrent human keystrokes and render a semantic inline diff banner (**Accept & Save** / **Reject**) before touching your prose.
- **VMark CJK Typography Engine**: Ships with VMark's full protected-region CJK formatter (`⌥⇧F` / `Alt+Shift+F` or `⋯ -> CJK 全文排版`) and optical CJK letter-spacing ProseMirror decorations.
- **Adaptive Dual Transport**: Uses an authenticated `127.0.0.1` loopback WebSocket (`⚡ Live WS`) for sub-100ms full-duplex sync, automatically falling back to `@modelcontextprotocol/ext-apps` native `app.callServerTool` (`🔗 Native RPC`) if restricted.

---

## 🚀 Quick Install

### Option A: Install from Prebuilt Release Archive (No Build Needed)

Requires **Node.js >= 20** installed on macOS or Linux.

1. Download `Amark-antigravity-editor-v0.3.0-beta.1.tar.gz` (or `.zip`) from Releases.
2. Extract the `amark/` folder directly into Antigravity's plugins directory:
   ```bash
   mkdir -p ~/.gemini/config/plugins
   tar -xzf Amark-antigravity-editor-v0.3.0-beta.1.tar.gz -C ~/.gemini/config/plugins/
   ```
3. In Google Antigravity, click **`+`** in the right auxiliary pane and select **Amark** (or ask the Agent to call `amark_open`).

### Option B: Build & Install from Source

Requires **Node.js >= 20** and **pnpm >= 10**.

```bash
git clone https://github.com/<your-org>/Amark-antigravity-editor.git
cd Amark-antigravity-editor
./install.sh
```

---

## 🛠️ MCP Surface

| Tool / Resource | Visibility | Purpose |
| :--- | :--- | :--- |
| `ui://amark/app.html` | UI Resource | Self-contained `< 3 MB` single-file MCP App (`text/html;profile=mcp-app`) |
| `amark_open` | Model + `aux_pane` / `global` | Open Amark workspace home (`{}`) or a specific `filePath` / `workspaceDir` |
| `amark_read` | Model | Read current buffer, `revision` token, active selection, and review status |
| `amark_edit` | Model | Propose or apply edits (`write`, `replace_selection`, `replace_match`, `cjk_format`, `cjk_spacing`, `cjk_punctuation`) with `expected_revision` locking |
| `amark_app_*` | App-only (`["app"]`) | Internal UI state sync, directory browsing, file creation, copy-save, and diff review resolution |

---

## 🧪 Development

```bash
pnpm install
pnpm run build         # Typecheck + build single-file UI (dist/ui/app.html) & server (dist/server/index.mjs)
pnpm test              # Run Vitest unit + InMemory MCP & live WebSocket integration suite
pnpm run release:pack  # Build & package portable release/amark + .tar.gz / .zip + SHA256SUMS.txt
```

---

## 📄 License & Acknowledgements

Released under the [ISC License](LICENSE).

Amark's CJK typography engine (`cjkFormatter`), optical `CJKLetterSpacing` ProseMirror extension, and collaborative revision-token concepts are adapted from [**VMark**](https://github.com/xiaolai/vmark) by Xiaolai Li (ISC License). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for full details.
