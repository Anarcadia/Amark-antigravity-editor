---
name: amark-translate
description: 仅在 Amark 右侧栏编辑器发起全文精翻（消息或系统指令显式点名 amark-translate）时调用。日常普通对话、外部点名 baoyu-translate、普通快翻或小说专精工作区翻译绝不自动触发。
---

# Amark 全文精翻工作流 (`amark-translate`)

本技能专为 **Amark 侧边栏协作编辑器** 的「全文精翻」按钮定制（改编自 `JimLiu/baoyu-skills` MIT 精翻管线，已剥离多宿主初始化问卷与外部 `bun` 依赖）。

> **触发边界**：仅当用户在 Amark 界面点击「精翻」并确认投递模式（系统或用户消息显式点名 `amark-translate`）时执行；绝不在日常聊天或 `Translate` 小说工作区自动抢占路由。

---

## 0. 零追问直接启动原则（严禁二次弹窗询问）

用户在 Amark 编辑器界面点击「精翻」时，已经完成了**目标语言**、**风格预设**与**交付模式（原文档覆盖 vs 同目录生成新文档）**的全部选择。
- **严禁**再询问用户目标语言、受众风格、是否覆盖原文件、模型署名或图片翻译问题。
- 直接按消息与 `<SYSTEM_MESSAGE>` 传入的参数一步到位完成精翻、交付与临时目录清理。

---

## 1. 核心翻译原则

将原文**重写（Rewrite）**为自然、地道、可读性极佳的目标语言（首期为简体中文 `zh-CN`），而非生硬字面直译——每一句都应当像母语优秀作者从零写出：

1. **事实与逻辑零偏差**：数据、因果、限定条件、否定关系与技术事实必须 100% 忠于原文，不漏译、不臆造。
2. **彻底破除翻译腔**：打破英文长定语从句、名词化堆砌与被动语态滥用（避免满篇“被……”“进行……”“……的……”），按中文自然语序与意合呼吸感重组短句；隐喻与习语按真实意图本土化传达。
3. **术语一致与克制注解**：全文术语译法前后统一；专有概念首次出现可在括号内保留英文原词；仅在目标读者确有背景缺口处，用**加粗圆括号**补充极简背景说明 `（**解释**）`（宁少勿滥，切忌满篇注释）。
4. **格式与代码块完好**：完整保留标题层级、粗斜体、列表、引用块、表格、超链接、图片路径与代码块（代码块内代码不翻译，注释可视语境保留或轻译）。
5. **YAML Frontmatter 规范**：
   - 若原文含 YAML frontmatter：翻译 `title`、`description`、`summary`；若尚无 `sourceTitle` 可将原标题备份为 `sourceTitle`；**在 `overwrite` 原地覆盖模式下保留原有的 `url` 等索引字段名不变**（避免破坏剪藏库 `INDEX.md` 元数据契约），在 `new_file` 新建译文文档模式下可额外补充 `sourceUrl`；其余元数据字段原样保留。
   - 若原文无 frontmatter：不强行添加额外元数据块，保持文稿清爽。

---

## 2. 中文九大预设风格矩阵 (`style_preset`)

严格执行本次指令指定的风格档位：

| 预设 ID | 中文名称 | 核心语感与改写准则 |
|---|---|---|
| `storytelling` | 叙事流畅（默认） | 引人入胜的叙事推进感，段落衔接丝滑、句式富有节奏变化、用词鲜活有画面感 |
| `elegant` | 信雅文学 | 兼具文学质感与散文韵律，讲究炼字、音节顿挫与意境还原，雅洁而不晦涩 |
| `formal` | 正式严谨 | 中性、克制、专业的正式书面语，结构层次分明，彻底去除口语碎词与情绪化修饰 |
| `technical` | 技术文档 | 极致精准凝练，工程术语符合中文技术社区通行规范，句式利落、零冗余修辞 |
| `academic` | 学术论文 | 严密学术书面语，完整保留论证限定词、因果推演链条、方法论表述与引文规范 |
| `business` | 商务干练 | 结果与洞察导向，简明有力、重点前置，契合商业分析、高管备忘录与行业报告语境 |
| `conversational` | 口语通俗 | 自然亲切、深入浅出，像资深同行面对面娓娓道来，善用自然短句化解阅读门槛 |
| `humorous` | 幽默传神 | 敏锐捕捉原文冷幽默、反讽、双关与机锋，用契合中文语境的俏皮表达神韵还原 |
| `literal` | 贴合原文 | 在保证中文语法通顺前提下最小化句式拆合与语序重排，便于双语对照精读 |

---

## 3. 术语表静默合并（只读，不中断询问）

按优先级由高到低静默合并术语表（同词条以高优先级为准）：
1. 本次 Amark 指令中附带的用户自定义术语表（若有）；
2. 若磁盘存在工作区 `.baoyu-skills/baoyu-translate/EXTEND.md` 或 `~/.config/baoyu-skills/baoyu-translate/EXTEND.md`，只读提取其中的 `glossary` 词条（**若不存在直接跳过，绝不提示创建**）；
3. 本技能同目录下的默认对照表 `references/glossary-en-zh.md`。

---

## 4. 隔离运行目录与纯 Node 分块（零 `bun` 依赖，零目录冲突）

1. **专属隐藏运行目录隔离（绝不触碰外部 `*-translate/` 目录）**：
   - 为防止与用户手动调用独立版 `baoyu-translate` 留下的 `{source-basename}-translate/` 目录发生命名冲突，Amark 全文精翻统一使用专属目录：
     `{base-dir}/.amark-translate-runs/{source-basename}-{YYYYMMDD-HHMMSS}/`（记为 `<run_dir>`，其中 `{base-dir}` 为源文档所在目录；若源文档为 `antigravity-file://...` 虚拟缓冲，则先调 `amark_read` 读取全文写入 `{workspace_dir}/.amark-translate-runs/virtual-{YYYYMMDD-HHMMSS}/source.md` 作为源文件）。
   - 在 `<run_dir>/.amark-run-meta.json` 写入本次运行的元数据标记（含 `run_id`、`source_path`、`delivery_mode`、`style_preset`、`base_revision`、`created_at`）。
2. **字数统计与纯 Node 分块（`>= 4000` 词/字触发并行分块）**：
   - 本插件已内置跨平台纯 Node 分块器：位于本 `SKILL.md` 上两级目录的 `../../bin/chunk.mjs`（即 `<pluginRoot>/bin/chunk.mjs`）。
   - 当正文规模 **< 4000 词/字** 时：直接单文件走完整五步精翻流，无需分块。
   - 当正文规模 **>= 4000 词/字** 时：通过终端运行纯 Node 分块器（Windows 与 macOS 通用，零 `bun` 依赖）：
     ```bash
     node "<本SKILL所在目录>/../../bin/chunk.mjs" "<源文件路径>" --max-words 5000 --output-dir "<run_dir>"
     ```
     分块器会在 `<run_dir>/chunks/` 下输出 `frontmatter.md`（若有）与 `chunk-01.md`、`chunk-02.md`……，随后使用 `invoke_subagent`（`self`）按 `references/subagent-prompt-template.md` 并行翻译各分块，再合并为 `<run_dir>/03-draft.md`。

---

## 5. 五步精翻流水线（详见 `references/refined-workflow.md`）

阅读并严格遵循同目录 `references/refined-workflow.md` 完成全部环节：
1. **Step 1 — 深度文本剖析 (`01-analysis.md`)**：提炼核心论点、作者腔调、术语表与高难长句/隐喻解法。
2. **Step 2 — 组装共享提示词 (`02-prompt.md`)**：内联目标风格、语调特征、合并术语表与难点策略。
3. **Step 3 — 初稿生成 (`03-draft.md`)**：单篇直译重写或 `bin/chunk.mjs` 分块并行子智能体翻译后合并。
4. **Step 4 — 批判性审校 (`04-critique.md`)**：逐段核查漏译/错译、欧化句式、术语一致性、风格贴合度与 Markdown 格式完整性。
5. **Step 5 — 修订与终审润色 (`05-revision.md` → 终稿)**：落实全部审校修改，再脱离原文独立通读中文终稿，打磨连接词、节奏与呼吸感。

---

## 6. 交付动作（`overwrite` vs `new_file`）与收尾清理

根据本次指令锁定的 `delivery_mode` 执行唯一交付动作：

### 模式 A：`delivery_mode = overwrite`（用户选择了「是」· 原文档覆盖式翻译）
1. 直接调用 **`amark_edit`**（`action="write"`, `expectedRevision="<指令传入的基线版本>"`, `delivery="apply"`, `content=<终审润色后的完整译文>`, `summary="全文精翻（<风格名称>）"`），将译文原位写入当前 Amark 打开的原文档（自动落盘并保留编辑器一键撤回能力）。
2. **并发编辑安全保护**：若 `amark_edit` 返回 `STALE_REVISION`（说明精翻执行期间用户继续修改了原文档），先调用 `amark_read` 获取最新 `revision`，再改用 `delivery="propose"` 提交差异审阅横幅，绝不静默覆盖用户的新编辑。
3. **严禁**只把译文贴在聊天窗口而不写回文档。

### 模式 B：`delivery_mode = new_file`（用户选择了「生成新文档」· 同目录新建译名文档）
1. **保持原文档分毫不动**（不要对原文档调用 `amark_edit` 或覆盖原文件）。
2. **生成翻译后的文件名标题**：
   - 取译文的一级标题（H1 `# 标题`）作为新文件名；若无一级标题，则将源文件名翻译为契合所选风格的中文标题。
   - 剔除非法文件名字符（`/ \ : * ? " < > |`）并去除首尾空白，拼装为 `{target-dir}/{翻译后标题}.md`（其中 `{target-dir}` 为原文档所在同目录；仅当原文档无磁盘目录时落入 `{workspace_dir}`）。
   - 若同名文件已存在，自动追加 `-2`、`-3` 避免覆盖已有文件。
3. 使用 `write_file` 将终审润色后的完整译文写入 `{新文档绝对路径}`。
4. 紧接着调用 **`amark_open`**（`filePath="<新文档绝对路径>"`, `workspaceDir="<workspace_dir>"`），使右侧 Amark 面板立即打开这篇新建的翻译文档。

### 收尾清理（必做，遵循回收站安全原则）
交付成功后，核实本次专属运行目录 `<run_dir>/.amark-run-meta.json` 存在，仅将本次 `<run_dir>`（若父级 `.amark-translate-runs/` 已空可一并移入回收站；macOS 使用 `/usr/bin/trash "<run_dir>"`，Windows 使用 PowerShell 回收站或安全清理该单次运行目录）清理干净——**严禁触碰任何外部 `{basename}-translate/` 目录、源文档或已交付的新文档**。最后在对话中用 2–3 句话简明汇报精翻风格、术语/难点处理摘要及落盘路径链接。
