# Licensing Overview & Third-Party Notices

## 1. Amark Project License (`AGPL-3.0-only` + Commercial Dual License)

Copyright (c) 2026 Anarcadia (Amark Maintainer). All rights reserved.

Except for third-party components explicitly listed below under their respective permissive licenses, **Amark (`Amark-antigravity-editor`)** — including its role-inverted MCP App server, WebSocket/RPC dual-channel bridge, session-locked workspace manager, dual-track context & PreInvocation hook system, and custom UI components — is licensed under the **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)**; see [LICENSE](LICENSE).

**Commercial Licensing Reservation**:
If you wish to incorporate Amark into proprietary/closed-source software, distribute modified or unmodified commercial editions without AGPL-3.0 source-disclosure obligations, or collaborate on custom commercial integrations, a separate **Commercial License** is required from the copyright holder (`Anarcadia`).

---

## 2. Third-Party Components Incorporated from `xiaolai/vmark` (`ISC License`)

This project incorporates and adapts deterministic CJK typography and optical spacing modules from **VMark** (`https://github.com/xiaolai/vmark`), which remain licensed under their original **ISC License**:

### Modules Adapted from `xiaolai/vmark`
- `src/lib/cjkFormatter/` (deterministic Markdown-aware CJK typography formatter, protected-region parser, table formatter, and structural integrity guard) → `src/shared/vmarkCjk/cjkFormatter/`
- `src/utils/tableParser.ts`, `src/utils/markdownPipeline/fencedCodeBlocks.ts`, `src/services/mcpBridge/v2/cjkMaps.ts` → `src/shared/vmarkCjk/`
- `src/plugins/cjkLetterSpacing/` (ProseMirror incremental decoration plugin for CJK optical letter-spacing) → `src/ui/extensions/cjkLetterSpacing/`

### VMark Original License Notice (`ISC`)

```text
ISC License

Copyright (c) 2026 Xiaolai Li

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```
