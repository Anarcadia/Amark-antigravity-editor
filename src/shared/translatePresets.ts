import type {
  LocaleId,
  PendingHookDirective,
  RefinedDeliveryChoice,
  RefinedScope,
  RefinedStyleId,
  TranslateTargetLang,
} from './protocol.js';

export interface TranslateTargetLangMeta {
  id: TranslateTargetLang;
  nativeLabel: string;
  implemented: boolean;
}

export const TRANSLATE_TARGET_LANGUAGES: ReadonlyArray<TranslateTargetLangMeta> = [
  { id: 'zh-CN', nativeLabel: '简体中文', implemented: true },
  { id: 'en', nativeLabel: 'English', implemented: false },
  { id: 'ja', nativeLabel: '日本語', implemented: false },
  { id: 'ko', nativeLabel: '한국어', implemented: false },
];

export const REFINED_STYLE_IDS: ReadonlyArray<RefinedStyleId> = [
  'storytelling',
  'elegant',
  'formal',
  'technical',
  'academic',
  'business',
  'conversational',
  'humorous',
  'literal',
];

export interface RefinedStylePresetMeta {
  id: RefinedStyleId;
  isDefault?: boolean;
  label: {
    'zh-CN': string;
    en: string;
    ja: string;
  };
  desc: {
    'zh-CN': string;
    en: string;
    ja: string;
  };
  /** Detailed Chinese style prompt template adapted from baoyu-translate */
  zhPromptDirective: string;
}

export const ZH_REFINED_STYLE_PRESETS: ReadonlyArray<RefinedStylePresetMeta> = [
  {
    id: 'storytelling',
    isDefault: true,
    label: {
      'zh-CN': '叙事流畅',
      en: 'Storytelling',
      ja: '物語調・流麗',
    },
    desc: {
      'zh-CN': '默认 · 引人入胜、段落过渡丝滑、用词鲜活有画面感',
      en: 'Default · Engaging narrative flow, smooth transitions, vivid phrasing',
      ja: '既定 · 引き込まれる語り口と滑らかな展開、生き生きとした表現',
    },
    zhPromptDirective:
      '【叙事流畅（storytelling）】面向深度阅读大众读者，打造引人入胜的叙事推进感：段落衔接自然丝滑，打破僵硬长定语从句，长短句错落有致，用词鲜活具象、富有呼吸感与画面感。',
  },
  {
    id: 'elegant',
    label: {
      'zh-CN': '信雅文学',
      en: 'Elegant Literary',
      ja: '文芸・格調',
    },
    desc: {
      'zh-CN': '文学质感、讲究炼字韵律与遣词节奏，雅洁不晦涩',
      en: 'Refined literary prose, rhythmic cadence, polished word choice',
      ja: '文学的な気品とリズム感、洗練された語彙選び',
    },
    zhPromptDirective:
      '【信雅文学（elegant）】追求“信、达、雅”兼具的现代中文散文与非虚构文学质感：讲究炼字、音节顿挫与声律节奏，善用凝练雅洁的汉语词汇传达微妙情感与意境，雅而不酸、文而不晦。',
  },
  {
    id: 'formal',
    label: {
      'zh-CN': '正式严谨',
      en: 'Formal & Neutral',
      ja: 'フォーマル・厳格',
    },
    desc: {
      'zh-CN': '中性专业书面语、层次清晰克制、彻底去口语化',
      en: 'Neutral, structured, professional prose without colloquialisms',
      ja: '中立で折り目正しい専門文体・口語表現を排除',
    },
    zhPromptDirective:
      '【正式严谨（formal）】采用庄重、克制、中立的现代中文正式书面语：逻辑脉络与主次层次清晰，措辞准确得体，彻底剔除口语碎词、网络流行语与情绪化渲染。',
  },
  {
    id: 'technical',
    label: {
      'zh-CN': '技术文档',
      en: 'Technical',
      ja: '技術ドキュメント',
    },
    desc: {
      'zh-CN': '精准凝练、符合中文工程社区术语规范、零冗余修饰',
      en: 'Precise, concise, engineering-standard terminology, minimal embellishment',
      ja: '正確・簡潔でエンジニアリング標準の用語に準拠',
    },
    zhPromptDirective:
      '【技术文档（technical）】面向软件工程师与技术架构师：追求极致精准与凝练，所有技术概念采用中文一线工程社区通行译名（保留必要的英文原名/API标识符不乱译），句式短促利落、因果严密、零修辞注水。',
  },
  {
    id: 'academic',
    label: {
      'zh-CN': '学术论文',
      en: 'Academic',
      ja: '学術論文',
    },
    desc: {
      'zh-CN': '严密学术书面语、完整保留限定条件、推演链与引文规范',
      en: 'Scholarly register preserving nuanced qualifiers, reasoning, and citations',
      ja: '学術的な書面語・限定条件や論証構造・引用形式を厳密保持',
    },
    zhPromptDirective:
      '【学术论文（academic）】采用严谨规范的中文学术期刊书面语：100% 保真还原原文假设前提、程度限定词、因果推演链条与方法论表述，术语严格统一，引文、图表指代与公式上下文保持学术规范。',
  },
  {
    id: 'business',
    label: {
      'zh-CN': '商务干练',
      en: 'Business Executive',
      ja: 'ビジネス・要点重視',
    },
    desc: {
      'zh-CN': '结果与洞察导向、简明有力、契合商业分析与高管备忘',
      en: 'Action-oriented, crisp, impactful executive & market-analysis style',
      ja: '結論・インサイト重視の明快で力強いビジネス文体',
    },
    zhPromptDirective:
      '【商务干练（business）】面向决策者、创业者与商业分析师：结果与洞察导向，观点鲜明、简明有力、重点前置，契合高管备忘录、深度商业研报与战略复盘语感，拒绝冗长绕弯。',
  },
  {
    id: 'conversational',
    label: {
      'zh-CN': '口语通俗',
      en: 'Conversational',
      ja: '口語・平易',
    },
    desc: {
      'zh-CN': '自然亲切、深入浅出，像资深同行面对面娓娓道来',
      en: 'Warm, approachable, easy to digest — like explaining to a peer in person',
      ja: '親しみやすく平易で、対面で語りかけるような自然な文体',
    },
    zhPromptDirective:
      '【口语通俗（conversational）】自然亲切、平易近人，仿佛一位思维清晰的资深朋友面对面娓娓道来：多用自然流畅的口语化短句与主动语态，把复杂概念讲得通透好懂，绝不端架子或掉书袋。',
  },
  {
    id: 'humorous',
    label: {
      'zh-CN': '幽默传神',
      en: 'Witty & Humorous',
      ja: 'ユーモア・機知',
    },
    desc: {
      'zh-CN': '保留并本土化还原原文冷幽默、反讽、双关与机锋',
      en: 'Preserves wit, irony, and wordplay; adapts jokes idiomatically',
      ja: '皮肉・言葉遊び・ユーモアのニュアンスを自然に再現',
    },
    zhPromptDirective:
      '【幽默传神（humorous）】敏锐捕捉原文的冷幽默、自嘲、反讽、双关语与文化梗，在忠实原意的基础上用契合当代中文语感的俏皮机锋传神还原笑点与神态，切忌生硬直译导致笑点僵死（必要时附极简梗源暗注）。',
  },
  {
    id: 'literal',
    label: {
      'zh-CN': '贴合原文',
      en: 'Close to Source',
      ja: '原文密着・直訳寄り',
    },
    desc: {
      'zh-CN': '在中文通顺前提下最小化句式重组，便于双语对照精读',
      en: 'Minimal structural rearrangement while staying grammatical in Chinese',
      ja: '自然な文法を保ちつつ構文変更を最小限に抑え対訳読解に最適',
    },
    zhPromptDirective:
      '【贴合原文（literal）】在确保现代中文语法正确通顺的前提下，最小化跨句拆合与大幅语序倒装，尽可能贴合原句的信息顺序、修辞意象与从句对应关系，方便读者进行严谨双语对照阅读。',
  },
];

export const DEFAULT_EN_ZH_GLOSSARY_INLINE = [
  'AI Agent → AI 智能体',
  'Vibe Coding → 凭感觉编程',
  'the Bitter Lesson → 苦涩的教训',
  'Context Engineering → 上下文工程',
  'AI Wrapper → AI 套壳',
  'RLHF → 基于人类反馈的强化学习',
  'Hallucination → 幻觉',
  'Alignment → 对齐',
  'Guardrails → 护栏',
  'Agentic → 智能体化的',
  'Grounding → 基础化/落地',
  'Embedding → 嵌入/向量化',
  'Moat → 护城河',
  'Flywheel → 飞轮效应',
  'Boilerplate → 样板代码',
].join('；');

function normLoc(locale?: LocaleId | string | null): 'zh-CN' | 'en' | 'ja' {
  if (locale === 'en') return 'en';
  if (locale === 'ja') return 'ja';
  return 'zh-CN';
}

export function getRefinedStylePreset(styleId?: RefinedStyleId | string | null): RefinedStylePresetMeta {
  return (
    ZH_REFINED_STYLE_PRESETS.find((p) => p.id === styleId) ?? ZH_REFINED_STYLE_PRESETS[0]
  );
}

export function getUiLanguageDisplayName(locale?: LocaleId | string | null): {
  code: 'zh-CN' | 'en' | 'ja';
  nativeName: string;
} {
  const eff = normLoc(locale);
  if (eff === 'en') return { code: 'en', nativeName: 'English' };
  if (eff === 'ja') return { code: 'ja', nativeName: '日本語' };
  return { code: 'zh-CN', nativeName: '简体中文' };
}

/**
 * Visible user message sent to chat for Button 1 (`快速翻译`).
 * Deliberately omits target language and `amark_edit` tool mechanics — those are injected
 * invisibly via `PreInvocation` hook (`buildInvisibleDirectiveBlock`)!
 */
export function buildQuickTranslateVisibleMessage(params: {
  doc: string;
  fromLine: number;
  toLine: number;
  revision: string;
  uiLocale?: LocaleId | string | null;
}): string {
  const eff = normLoc(params.uiLocale);
  if (eff === 'en') {
    return `Quickly translate the selected passage (Document: ${params.doc}, Lines ${params.fromLine}-${params.toLine}, Rev: ${params.revision})`;
  }
  if (eff === 'ja') {
    return `選択箇所をクイック翻訳してください（対象：${params.doc}、${params.fromLine}〜${params.toLine} 行目、版：${params.revision}）`;
  }
  return `请快速翻译选中段落（文档：${params.doc}，第 ${params.fromLine}-${params.toLine} 行，版本：${params.revision}）`;
}

/**
 * Visible user message sent to chat for Button 2 (`精翻` — Selection or Full Document).
 */
export function buildRefinedTranslateVisibleMessage(params: {
  scope: RefinedScope;
  targetLang: TranslateTargetLang;
  styleId: RefinedStyleId;
  deliveryChoice: RefinedDeliveryChoice;
  doc: string;
  fromLine?: number;
  toLine?: number;
  revision: string;
  uiLocale?: LocaleId | string | null;
}): string {
  const eff = normLoc(params.uiLocale);
  const style = getRefinedStylePreset(params.styleId);
  const styleName = style.label[eff];

  if (params.scope === 'selection') {
    const lineRange = `${params.fromLine ?? 1}-${params.toLine ?? 1}`;
    if (eff === 'en') {
      const modeLabel =
        params.deliveryChoice === 'overwrite'
          ? 'Overwrite selection in place'
          : 'Create new translated file in same folder';
      return `[Refined Selection Translate → Simplified Chinese · ${styleName} · ${modeLabel}] Please perform a refined translation on the selected passage (Document: ${params.doc}, Lines ${lineRange}, Rev: ${params.revision})`;
    }
    if (eff === 'ja') {
      const modeLabel =
        params.deliveryChoice === 'overwrite'
          ? '選択箇所を上書き翻訳'
          : '同フォルダに翻訳名で新規文書を作成';
      return `【選択箇所の精訳 → 簡体字中国語 · ${styleName} · ${modeLabel}】選択された段落を精訳してください（対象：${params.doc}、${lineRange} 行目、版：${params.revision}）`;
    }
    const modeLabel =
      params.deliveryChoice === 'overwrite' ? '原文档覆盖式翻译' : '同目录新建翻译文档';
    return `【选区精翻 → 简体中文 · ${style.label['zh-CN']} · ${modeLabel}】请对选中段落执行精翻（文档：${params.doc}，第 ${lineRange} 行，版本：${params.revision}）`;
  }

  // Full-Document Refined Translate: explicitly names `amark-translate` so Antigravity loads the bundled plugin skill!
  if (eff === 'en') {
    const modeLabel =
      params.deliveryChoice === 'overwrite'
        ? 'overwrite current document in place'
        : 'create a new translated document in the same folder named with the translated title';
    return `Use the amark-translate skill to run a full-document refined translation into Simplified Chinese (zh-CN) with style preset "${style.id}" (${styleName}), delivery mode: ${modeLabel} (Document: ${params.doc}, Rev: ${params.revision}).`;
  }
  if (eff === 'ja') {
    const modeLabel =
      params.deliveryChoice === 'overwrite'
        ? '元文書を上書き翻訳'
        : '同じフォルダに翻訳後のタイトル名で新規文書を作成';
    return `amark-translate スキルを使用して、現在の文書全体を簡体字中国語（zh-CN）へ精訳してください（スタイル：${style.id}「${styleName}」、出力方式：${modeLabel}、対象：${params.doc}、版：${params.revision}）。`;
  }
  const modeLabel =
    params.deliveryChoice === 'overwrite'
      ? '在原文档基础上覆盖式翻译（overwrite）'
      : '同目录新建翻译文档并起翻译后的文件名标题（new_file）';
  return `请调用 amark-translate 技能对当前文档执行全文精翻（目标语言：简体中文 zh-CN，风格预设：${style.label['zh-CN']} [${style.id}]，交付方式：${modeLabel}，文档：${params.doc}，版本：${params.revision}）。`;
}

/**
 * Builds the 100% invisible `<SYSTEM_MESSAGE>` postscript injected by `src/hook/index.ts`
 * on `PreInvocation` (and `GlobalChatHandoff`).
 */
export function buildInvisibleDirectiveBlock(
  directive: PendingHookDirective,
  ctx: {
    filePath?: string | null;
    docTitle?: string | null;
    workspaceRoot?: string | null;
    revision?: string | null;
  }
): string {
  // 1) Button 1: Quick Translate — target language automatically follows Amark UI locale!
  if (directive.kind === 'quick_translate') {
    const target = getUiLanguageDisplayName(directive.uiLocale);
    const revArg = directive.baseRevision
      ? `, \`expectedRevision=${JSON.stringify(directive.baseRevision)}\``
      : '';
    if (target.code === 'en') {
      return (
        `[Amark Quick Translate Invisible Postscript]\n` +
        `- Current Amark UI language is "${target.nativeName} (${target.code})", so the target translation language is automatically locked to **[English]**.\n` +
        `- Translate the user's live-selected passage accurately, idiomatically, and naturally into **English** (if the passage is already in English, only translate any embedded foreign-language phrases and keep existing English sentences unchanged without unrequested rewriting; preserve all Markdown formatting, links, and code spans).\n` +
        `- Immediately call \`amark_edit\` (\`action="replace_selection"\`, \`delivery="apply"\`${revArg}) to replace the selected passage in place in the right editor pane. Do NOT merely paste the translation in chat and do NOT call \`edit_file\`.`
      );
    }
    if (target.code === 'ja') {
      return (
        `[Amark クイック翻訳・非表示後置指示]\n` +
        `- 現在の Amark エディタ表示言語は「${target.nativeName}（${target.code}）」であるため、翻訳先言語は自動的に **【日本語】** にロックされています。\n` +
        `- 右エディタで選択中の段落を、自然でこなれた **日本語** へ正確に翻訳してください（すでに日本語の部分は勝手に改稿せず、含まれる外国語表現のみ翻訳し、Markdown 記法・リンク・コード表記は完全に維持してください）。\n` +
        `- 完了後ただちに \`amark_edit\`（\`action="replace_selection"\`, \`delivery="apply"\`${revArg}）を呼び出して右エディタ内の選択箇所を直接置換してください（チャット欄への貼り付けのみや \`edit_file\` の使用は禁止）。`
      );
    }
    return (
      `[Amark 快速翻译后置不可见提示词]\n` +
      `- 当前 Amark 编辑器界面语言为「${target.nativeName}（${target.code}）」，本次快速翻译的目标语言已自动锁定为 **【简体中文】**。\n` +
      `- 请将右侧实时框选段落准确、地道、自然地翻译为 **简体中文**（若选区主体已是简体中文，仅翻译其中夹杂的外语词句而保持原有中文原貌，切勿擅自改写润色；严格保留原有 Markdown 层级、粗斜体、链接与行内代码）。\n` +
      `- 译完请直接调用 \`amark_edit\`（\`action="replace_selection"\`，\`delivery="apply"\`${revArg}）在右侧正文中原位替换该选区，严禁只贴在对话框里，也不要调用 \`edit_file\`。`
    );
  }

  const style = getRefinedStylePreset(directive.styleId);
  const customGlossary = (directive.customGlossary || '').trim();
  const glossaryBlock = customGlossary
    ? `优先执行用户自定义术语表：\n${customGlossary}\n默认参考术语：${DEFAULT_EN_ZH_GLOSSARY_INLINE}`
    : `默认参考术语：${DEFAULT_EN_ZH_GLOSSARY_INLINE}`;

  const docPath = ctx.filePath && !ctx.filePath.startsWith('antigravity-file://') ? ctx.filePath : '';
  const wsDir = ctx.workspaceRoot || '';
  const baseRev = directive.baseRevision || ctx.revision || 'rev-1';

  // 2) Button 2 (Track A): Selection-level Refined Translate — single-turn inline baoyu polish, ZERO temp folders!
  if (directive.kind === 'refined_selection') {
    const deliveryInstruction =
      directive.deliveryChoice === 'new_file'
        ? `- **交付方式：生成新文档（new_file）**——严禁修改原文档！请将选中段落精翻打磨完毕后，根据译文首标题或核心主题拟定精炼中文标题（剔除 \`/ \\ : * ? " < > |\` 非法字符，若重名追加 \`-2\`/\`-3\`），在**原文档同一目录**（原文档路径：\`${
            docPath || wsDir || '当前工作区目录'
          }\`）下调用 \`write_file\` 新建 \`<翻译后标题>.md\`，随即调用 \`amark_open(filePath="<新文档绝对路径>"${
            wsDir ? `, workspaceDir=${JSON.stringify(wsDir)}` : ''
          })\` 在右侧 Amark 打开该新建译文文档。`
        : `- **交付方式：原文档覆盖式翻译（overwrite）**——请直接调用 \`amark_edit\`（\`action="replace_selection"\`，\`expectedRevision=${JSON.stringify(
            baseRev
          )}\`，\`delivery="apply"\`，\`summary="选区精翻（${style.label['zh-CN']}）"\`；若返回 \`STALE_REVISION\` 说明用户期间编辑了原稿，则改传当前最新 revision 并设 \`delivery="propose"\` 交用户审阅）在右侧原文档中原位替换该选区，严禁只贴在聊天框或调用 \`edit_file\`。`;

    return (
      `[Amark 选区精翻后置不可见提示词 · 内联单轮高阶精翻模式]\n` +
      `- **目标语言**：简体中文（zh-CN）\n` +
      `- **预设风格**：${style.zhPromptDirective}\n` +
      `- **重要工程约束（选区轻量轨道）**：本次仅针对框选片段执行精翻，**严禁创建 \`*-translate/\` 或 \`.amark-translate-runs/\` 临时目录或落盘 01~05 中间文件，也严禁向用户二次追问任何选项**。请在单轮推理中内部一次性完成「语境难点剖析 → 按上述风格重写式初译 → 去欧化翻译腔审校 → 母语呼吸感润色」。\n` +
      `- **宝玉精翻核心准则**：是母语重写而非字面硬译，彻底消除“被……”“进行……”与冗长定语堆叠；事实逻辑 100% 忠于原文；专有术语前后一致（仅在确需补充背景处以加粗圆括号 \`（**解释**）\` 极简暗注，宁少勿滥）；完整保留 Markdown 语法、链接与代码。\n` +
      `- **术语规范**：${glossaryBlock}\n` +
      deliveryInstruction
    );
  }

  // 3) Button 2 (Track B): Full-Document Refined Translate — full `amark-translate` pipeline!
  const deliveryDocInstruction =
    directive.deliveryChoice === 'new_file'
      ? `- **已确认交付模式**：\`new_file\`（用户已在弹窗点击「生成新文档」）。保持原文档 \`${
          docPath || ctx.docTitle || '当前文档'
        }\` 完全不变！终审润色完成后，以翻译后的一级标题 H1（无 H1 则翻译源文件名，清洗非法字符，重名加 \`-2\`/\`-3\`）在**原文档同目录**新建 \`<翻译后标题>.md\`，将本次专属临时运行目录 \`.amark-translate-runs/<本次run子目录>\` 移入系统回收站（macOS 用 \`/usr/bin/trash\`，严禁触碰任何用户自有的 \`*-translate/\` 目录！）后，立即调用 \`amark_open(filePath="<新文档绝对路径>"${
          wsDir ? `, workspaceDir=${JSON.stringify(wsDir)}` : ''
        })\` 在右侧打开新文档。`
      : `- **已确认交付模式**：\`overwrite\`（用户已在弹窗确认「是 · 原文档覆盖式翻译」，基线版本：\`${baseRev}\`）。终审润色完成后，先将本次专属临时运行目录 \`.amark-translate-runs/<本次run子目录>\` 移入系统回收站（严禁触碰任何 \`*-translate/\` 目录），再调用 \`amark_edit\`（\`action="write"\`，\`expectedRevision=${JSON.stringify(
          baseRev
        )}\`，\`delivery="apply"\`，\`summary="全文精翻（${style.label['zh-CN']}）"\`；若返回 \`STALE_REVISION\` 说明精翻期间用户继续编辑了文档，则用 \`amark_read\` 获取最新 revision 并改用 \`delivery="propose"\` 提交差异审阅，绝不静默覆盖用户新编辑！）将完整译文写回当前 Amark 打开的文档（\`${
          docPath || ctx.docTitle || '当前文档'
        }\`）。`;

  return (
    `[Amark 全文精翻后置不可见系统锁定参数 · amark-translate]\n` +
    `- 请立即读取并严格遵循已安装插件技能 \`amark-translate\`（\`SKILL.md\` 及 \`references/refined-workflow.md\`），**严禁向用户发起任何确认提问**（所有选项均已在编辑器弹窗中确认完毕）：\n` +
    `- **源文档路径**：\`${docPath || '(虚拟缓冲文档，请先通过 amark_read 读取全文并暂存至 .amark-translate-runs/<runId>/source.md)'}\`（基线版本：\`${baseRev}\`，工作区：\`${
      wsDir || '当前工作区'
    }\`）\n` +
    `- **目标语言**：简体中文（\`zh-CN\`）\n` +
    `- **风格预设**：\`${style.id}\` — ${style.zhPromptDirective}\n` +
    `- **术语规范**：${glossaryBlock}\n` +
    `- **长文分块器**：若全文 >= 4000 词/字，必须使用 \`SKILL.md\` 相对路径 \`../../bin/chunk.mjs\`（纯 Node 执行，严禁调用 \`bun\`）切块并派发并行子智能体。\n` +
    deliveryDocInstruction
  );
}
