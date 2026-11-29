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

## 🚀 快速安装（Quick Install）

### 方式一：直接使用预构建发行包（免编译）

环境要求：macOS 或 Linux 已安装 **Node.js >= 20**。

1. 从 Releases 下载 `Amark-antigravity-editor-v0.3.0-beta.2.tar.gz`（或 `.zip`）。
2. 解压至 Antigravity 插件目录：
   ```bash
   mkdir -p ~/.gemini/config/plugins
   tar -xzf Amark-antigravity-editor-v0.3.0-beta.2.tar.gz -C ~/.gemini/config/plugins/
   ```
3. 在 Google Antigravity 右侧辅助分屏点击 **`+`** 选择 **Amark** 即可开始写作（自动锁定在当前会话所属工作区根目录）。

### 方式二：从源码构建安装

环境要求：**Node.js >= 20** 与 **pnpm >= 10**。

```bash
git clone https://github.com/Anarcadia/Amark-antigravity-editor.git
cd Amark-antigravity-editor
./install.sh
```

---

## 🛠️ MCP 接口一览

| 资源 / 工具 | 可见范围 | 说明 |
| :--- | :--- | :--- |
| `ui://amark/app.html` | UI Resource | 自包含单文件编辑器前端（`< 3 MB`，`text/html;profile=mcp-app`） |
| `amark_open` | Model + `aux_pane` / `global` | 打开当前会话绑定的工作区目录页（`{}`）或打开指定 `filePath` |
| `amark_read` | Model | 读取当前活跃文档正文、版本号、选区与待审阅状态 |
| `amark_edit` | Model | 提交审阅建议或应用修改（`write`、`replace_selection`、`replace_match`、`cjk_format`、`cjk_spacing`、`cjk_punctuation`） |
| `amark_app_*` | App-only (`["app"]`) | 前端专属实时同步、工作区内子目录浏览、新建文档、副本另存与审阅决断接口 |

---

## 🧪 本地开发与打包

```bash
pnpm install
pnpm run build         # 类型检查 + 构建单文件 UI (dist/ui/app.html) 与服务端 (dist/server/index.mjs)
pnpm test              # 运行全套单元与 MCP/WebSocket 集成测试
pnpm run release:pack  # 生成自包含插件包 release/amark 及 .tar.gz / .zip / SHA256SUMS.txt
```

---

## 📄 开源许可与致谢（License & Acknowledgements）

本项目基于 [ISC License](LICENSE) 开源发布。

Amark 内置的中文排版引擎（`cjkFormatter`）、光学字距装饰扩展（`CJKLetterSpacing`）及人机协同版本保护理念改编自 Xiaolai Li 开源的 [**VMark**](https://github.com/xiaolai/vmark)（ISC License）。详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
