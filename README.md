# Amark (`Amark-antigravity-editor`)

> **Amark 是专为 Google Antigravity 打造的 AI 协同写作 Markdown 编辑器——Antigravity 原生界面生于代码开发，而 Amark 为深度长文创作、小说连载与商业文案而生，把右侧边栏变成一张左屏与 Agent 推敲构思、右屏沉浸落笔成文的专用写作台。**

---

## ✨ 为什么选择 Amark（而不是在侧边栏随便放个文本框）？

1. **像“作者与文学责编”一样批注改稿，而不是粗暴覆盖原文**
   随便放进侧边栏的同步文本框，一旦你在打字的同时让 AI 改稿，AI 写回文件就会冲掉你刚敲的半句话、打断输入法甚至弄丢光标。Amark 引入了文字创作者最熟悉的 **类 Word 审阅与批注逻辑**：你可以在文稿任意句子旁划词写下批注（例如*“这段情绪太满，改得克制一点”*），让 Agent 像专业编辑一样逐处给出修订建议；所有 AI 改动都以清晰的审阅卡片呈现，由你决定“接受”或“忽略”，永远不抢你的笔头。

2. **省掉反复“复制、粘贴、指路”，不断开写作心流**
   写几千上万字的小说或深度长文时，最伤语感的就是在编辑器和聊天框之间来回复制粘贴，或者费口舌告诉 AI“去改第几段第几行”。在 Amark 里，右手鼠标在文稿中轻轻一划选，左侧 Antigravity 对话输入框上方就会自动浮现这段文字的引用胶囊，直接敲一句想法就能让 Agent 接着润色或扩写，让注意力始终留在文字本身。

3. **专为中文阅读美感与本地纯文本资产打磨**
   代码编辑器冷硬拥挤，而普通网页富文本编辑器一保存又常把原有的 Markdown 空行、表格和头部元数据（Frontmatter）洗得面目全非。Amark 内置了成熟的中文排版引擎与视觉呼吸字距——阅读和打字时拥有纸书般的舒适字距与标点美感，落盘自动保存时又严格保持本地 `.md` 纯文本文件的干净原貌，无缝融入你的本地写作库。

---

## 🚀 快速安装（Quick Install — 支持 macOS / Windows / Linux）

### 方式一：直接使用预构建发行包（免编译，零外部运行时配置）

Amark 采用纯 Node 直调入口（`mcp_config.json` `"command": "node"`），在 **macOS 与 Windows 版 Google Antigravity** 下均可自动复用宿主内置 Node 运行时。

1. 从 [GitHub Releases](https://github.com/Anarcadia/Amark-antigravity-editor/releases) 或国内免代理高速镜像下载发行包：
   - **最新正式稳定版 `v0.5.7`**（对接 `chuanban-antigravity-theme(-patch) v6.3.4+` 零耦合实时主题状态桥接，支持 Antigravity 外观菜单昼夜与多皮肤秒切联动——`草墨石砚 / 莫兰迪 / 暖白羊皮纸 / 幽森模式 / 暖纸深色` 1:1 实时同步及 `深海石青 → 幽森模式` 映射，含首帧零闪烁、`syncHostSkin` 独立开关与手动选肤自动解绑；并完整包含 5 套内置皮肤、Mermaid 实时换肤、「从文章发起新对话」精翻快捷按钮、零 60s 冷启动死锁与 Windows/OneDrive `<95ms` 极速打开）：[`Amark-antigravity-editor-v0.5.7.zip`](https://img.chuanban.cc/plugins/amark/Amark-antigravity-editor-v0.5.7.zip) / [`.tar.gz`](https://img.chuanban.cc/plugins/amark/Amark-antigravity-editor-v0.5.7.tar.gz)
   - **历史稳定版 `v0.3.0`**：[`Amark-antigravity-editor-v0.3.0.zip`](https://img.chuanban.cc/plugins/amark/Amark-antigravity-editor-v0.3.0.zip) / [`.tar.gz`](https://img.chuanban.cc/plugins/amark/Amark-antigravity-editor-v0.3.0.tar.gz)
2. 解压至 Antigravity 插件目录，确保解压后路径为 `<plugins>/amark/plugin.json`：
   - **macOS / Linux**：
     ```bash
     mkdir -p ~/.gemini/config/plugins
     tar -xzf Amark-antigravity-editor-v0.5.7.tar.gz -C ~/.gemini/config/plugins/
     ```
   - **Windows（PowerShell）**：
     ```powershell
     New-Item -ItemType Directory -Force -Path "$HOME\.gemini\config\plugins" | Out-Null
     Expand-Archive -Path .\Amark-antigravity-editor-v0.5.7.zip -DestinationPath "$HOME\.gemini\config\plugins" -Force
     ```
3. 在 Google Antigravity 右侧辅助分屏点击 **`+`** 选择 **Amark**（或直接点击对话中的 `.md` 文档链接）即可开始写作，默认严格锁定在当前会话所属工作区根目录。
4. **后续免手动升级**：首次安装后，后续版本可直接在右上角 **`⚙ 设置 → 版本与一键更新`** 中一键热升级（内置 **Cloudflare R2 国内直连源 + GitHub Releases 双源容灾**、`SHA-256` 完整性校验、写稿冲突安全门禁与一键回滚）。

### 方式二：从源码构建安装（macOS / Windows / Linux 通用）

环境要求：**Node.js >= 20** 与 **pnpm >= 10**。

```bash
git clone https://github.com/Anarcadia/Amark-antigravity-editor.git
cd Amark-antigravity-editor
pnpm install
pnpm run install:plugin   # 自动打包并安装至 ~/.gemini/config/plugins/amark（Windows / macOS 通用）
```

（亦可按平台使用 `./install.sh` 或 PowerShell `.\install.ps1`。）

---

## 🛠️ MCP 接口一览

| 资源 / 工具 | 可见范围 | 说明 |
| :--- | :--- | :--- |
| `ui://amark/app.html` | UI Resource | 自包含单文件编辑器前端（`< 3 MB`，`text/html;profile=mcp-app`） |
| `amark_open` | Model + `aux_pane` / `file` / `global` | 打开当前会话绑定的工作区目录页（`{}`）、指定 `filePath` 或宿主关联的 `.md` 文档 |
| `amark_read` | Model | 读取当前活跃文档正文、版本号、双轨引用状态（固定引用池 + 实时框选）与待审阅状态 |
| `amark_edit` | Model | 提交审阅建议或应用修改（`write`、`replace_selection`、`replace_match`、`cjk_format`、`cjk_spacing`、`cjk_punctuation`） |
| `amark_app_*` | App-only (`["app"]`) | 前端专属实时同步、多条固定引用管理、全局偏好持久化、子目录浏览、新建文档与审阅决断接口 |

---

## 🧪 本地开发与打包

```bash
pnpm install
pnpm run build         # 类型检查 + 构建单文件 UI (dist/ui/app.html) 与服务端 (dist/server/index.mjs)
pnpm test              # 运行全套单元与 MCP/WebSocket 集成测试
pnpm run release:pack  # 生成自包含插件包 release/amark 及 .tar.gz / .zip / SHA256SUMS.txt
```

---

## ⚖️ 开源许可、商业授权与致谢（License & Commercial Licensing）

### 1. 双重许可模式（`AGPL-3.0-only` + 商业授权保留）

本项目公开社区版基于 [**GNU Affero General Public License v3.0 (`AGPL-3.0-only`)**](LICENSE) 发布：
- **个人学习、创作与开源交流**：欢迎在遵守 `AGPL-3.0-only` 条款的前提下免费使用、研究与分享。
- **商业使用与闭源集成限制**：未经单独书面授权，不得将本项目（或其修改衍生版）封装入闭源商业产品、收费插件或付费云服务中对外分发或运营。如需**商业闭源集成、去传染性商业授权或定制合作**，请联系维护者（[@Anarcadia](https://github.com/Anarcadia)）获取商业许可。
- **外部代码贡献约定**：提交 Pull Request 前请参阅 [CONTRIBUTING.md](CONTRIBUTING.md) 中的贡献者许可条款（CLA）。

### 2. 上游致谢（Acknowledgements）

Amark 内置的确定性中文排版引擎（`cjkFormatter`）、光学呼吸字距装饰扩展（`CJKLetterSpacing`）及人机协同版本保护理念改编自 Xiaolai Li 开源的 [**VMark**](https://github.com/xiaolai/vmark)（原模块保留其上游 `ISC License` 许可声明）。完整第三方归属说明详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
