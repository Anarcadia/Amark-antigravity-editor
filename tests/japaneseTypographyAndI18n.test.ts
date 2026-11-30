import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { optimizeCjkTypography } from '../src/shared/cjkTransform.js';
import { normalizeHalfwidthKatakana } from '../src/shared/japaneseRules.js';
import { getMessages, getReformatPreset } from '../src/shared/i18n/index.js';
import {
  assessWysiwygCompatibility,
  htmlToMarkdownBody,
  markdownBodyToHtml,
} from '../src/shared/markdownCodec.js';
import { DocumentStore } from '../src/server/documentStore.js';
import { runHookFromPayload } from '../src/hook/index.js';

describe('Japanese Edition (`ja` UI, `ja-standard` JTF, `ja-novel` JIS/Pixiv & Native Prompts)', () => {
  const tempDirs: string[] = [];

  function mkTemp(prefix: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  }

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('composes halfwidth katakana + dakuten/handakuten without corrupting fullwidth space 　, ①, or ℃', () => {
    const raw = '　① ｶﾞｷﾞｸﾞｹﾞｺﾞ・ﾊﾟﾋﾟﾌﾟﾍﾟﾎﾟ・ｳﾞｧｲｵﾘﾝ ｢ﾃｽﾄ･ﾌｧｲﾙｰ｣ 25℃';
    const out = normalizeHalfwidthKatakana(raw);
    expect(out).toBe('　① ガギグゲゴ・パピプペポ・ヴァイオリン 「テスト・ファイルー」 25℃');
  });

  it('formats `ja-standard` (JTF / Web): reader comma 、, 2-em dash ―― (U+2015), even ……, no hard CJK-Latin space, & bracket/nakaguro cleanup', () => {
    const input = [
      '２０２６年，Ａｍａｒｋは"次世代の執筆体験（ベータ版）"を提供します.',
      '言葉 —— それは思考の器であり…同時に武器でもある...',
      'Web ・ AI の連携 （ テスト ） と 1,200円、v1.5 --force を確認!',
      '',
      '```ts',
      'const raw = "ｶﾞｷﾞｸﾞ, keep--raw...";',
      '```',
    ].join('\n');

    const out = optimizeCjkTypography(input, 'ja-standard');

    // Fullwidth alnum -> halfwidth, Chinese `，` -> Japanese `、`, straight quotes -> `「」`, ASCII `.` -> `。`, no forced hard space around `2026年` / `Amarkは`
    expect(out).toContain('2026年、Amarkは「次世代の執筆体験（ベータ版）」を提供します。');
    // Chinese `——` with spaces -> tight Japanese `――` (U+2015 × 2), lone `…` & `...` -> `……`
    expect(out).toContain('言葉――それは思考の器であり……同時に武器でもある……');
    expect(out).not.toContain('\u2014'); // Must use U+2015 HORIZONTAL BAR, not U+2014
    // Nakaguro & bracket space cleanup + numbers/CLI flag protection + `ja-standard` does NOT force `！　` space
    expect(out).toContain('Web・AI の連携（テスト）と 1,200円、v1.5 --force を確認！');
    // Fenced code block completely untouched
    expect(out).toContain('const raw = "ｶﾞｷﾞｸﾞ, keep--raw...";');
  });

  it('formats `ja-novel` (JIS X 4051 / Kakuyomu / Pixiv): ！？　 fullwidth space, closing-bracket exemption, ・・・->……, dialogue de-indent, & kaomoji/ruby shield', () => {
    const input = [
      '　夜の帳が下りる・・・静寂を切り裂く声！振り向くと彼女が立っていた。',
      '　「本当か！？信じられない！『絶対に秘密よ』って言ったじゃない！」と彼女は笑った。',
      'すごい！(≧▽≦)　｜超電磁砲《レールガン》と漢字《かんじ》が光る--消えない…',
    ].join('\n');

    const out = optimizeCjkTypography(input, 'ja-novel');

    // Narrative leading `　` preserved, `・・・` -> `……`, `！` before `振` gets fullwidth `　`
    expect(out).toContain('　夜の帳が下りる……静寂を切り裂く声！　振り向くと彼女が立っていた。');
    // Opening dialogue `　「` de-indented to `「` (`行頭括弧の字下げなし`);
    // `！？` before `信` and `！` before `『` wait — `『` is opening bracket, wait: in Japanese novel style `！　『` or `！`: let's verify exact output, while `！」` has NO space before closing `」`!
    expect(out).toContain('\n「本当か！？　信じられない！');
    expect(out).toContain('って言ったじゃない！」と彼女は笑った。');
    expect(out).not.toContain('！　」');
    // Kaomoji `(≧▽≦)` and Kakuyomu Ruby `｜超電磁砲《レールガン》` & `漢字《かんじ》` preserved intact, `--` -> `――`, lone `…` -> `……`
    expect(out).toContain('(≧▽≦)');
    expect(out).toContain('｜超電磁砲《レールガン》と漢字《かんじ》が光る――消えない……');
  });

  it('supports lossless WYSIWYG roundtrip for HTML <ruby> Furigana without triggering Source Guard', () => {
    const md =
      [
        '彼は<ruby>私<rt>わたし</rt></ruby>を見つめ、<ruby>超電磁砲<rp>（</rp><rt>レールガン</rt><rp>）</rp></ruby>を放った。',
        '',
        'テスト_ファイルと｜運命《さだめ》の物語。',
      ].join('\n') + '\n';

    const report = assessWysiwygCompatibility(md, 'ja');
    expect(report.safe).toBe(true);

    const html = markdownBodyToHtml(md);
    expect(html).toContain('<ruby>私<rt>わたし</rt></ruby>');
    const roundtripped = htmlToMarkdownBody(html);
    expect(roundtripped).toBe(md);

    // Unbalanced `<ruby>` is losslessly encapsulated as passthrough, while raw `<script>` still triggers Japanese guard
    const unbalancedRuby = '危険<ruby>未閉鎖<rt>みへいさ\n';
    expect(assessWysiwygCompatibility(unbalancedRuby, 'ja').safe).toBe(true);
    expect(htmlToMarkdownBody(markdownBodyToHtml(unbalancedRuby))).toBe(unbalancedRuby);

    const unsafeReport = assessWysiwygCompatibility('<script>evil()</script>', 'ja');
    expect(unsafeReport.safe).toBe(false);
    expect(unsafeReport.reason).toContain('HTML');
  });

  it('delivers native Japanese anti-AI-slop, expand, and CommonMark bold-repair prompts & localized hooks while keeping template decoupled', () => {
    const dataDir = mkTemp('amark-ja-data-');
    const wsDir = mkTemp('amark-ja-ws-');
    const docPath = path.join(wsDir, 'novel.md');
    fs.writeFileSync(docPath, '「**重要なお知らせ**」です。\n', 'utf8');

    const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
    try {
      // Switching locale to `ja` keeps `cjkTemplateId` decoupled until user explicitly chooses `ja-novel`
      const s1 = store.updateSettings({ locale: 'ja' }, 'cid-ja');
      expect(s1.settings.locale).toBe('ja');
      expect(s1.settings.cjkTemplateId).toBe('vmark-default');

      const s2 = store.updateSettings({ cjkTemplateId: 'ja-novel' }, 'cid-ja');
      expect(s2.settings.cjkTemplateId).toBe('ja-novel');

      const ja = getMessages('ja');
      expect(ja.floatingAi.deAiBtn).toBe('AI臭を消す');
      expect(ja.floatingAi.expandBtn).toBe('加筆');
      expect(ja.floatingAi.reformatBtn).toBe('整形変換');
      expect(ja.floatingAi.askBtn).toBe('質問・指示');
      expect(ja.floatingAi.deAiDefaultPrompt).toContain('カタカナ');
      expect(ja.floatingAi.deAiDefaultPrompt).toContain('だ・である');
      expect(getReformatPreset('ja', 'markdown-repair').prompt).toContain('鉤括弧');

      // Verify PreInvocation hook emits Japanese monitor headers when locale === 'ja'
      const opened = store.openFile(docPath, { sessionId: 'cid-ja' });
      store.syncFromUi({
        sessionId: 'cid-ja',
        docId: opened.docId,
        content: opened.content,
        expectedRevision: opened.revision,
        selection: {
          text: '「**重要なお知らせ**」です。',
          isEmpty: false,
          fromLine: 1,
          toLine: 1,
          mode: 'wysiwyg',
        },
        forceSelectionInject: true,
      });

      const hookOut = runHookFromPayload(
        {
          conversationId: 'cid-ja',
          workspaceRoot: wsDir,
          invocationNum: 1,
        },
        'pre-invocation',
        dataDir
      ) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };

      const injected = hookOut.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
      expect(injected).toContain('[Amark リアルタイム選択モニター');
      expect(injected).toContain('対象原稿：');
    } finally {
      store.closeWatchers();
    }
  });

  it('auto-mounts current conversation brain/ Artifacts in Amark and keeps rich Artifact Markdown in Visual mode', () => {
    const dataDir = mkTemp('amark-art-data-');
    const wsDir = mkTemp('amark-art-ws-');
    const brainDir = mkTemp('amark-art-brain-');

    const planContent = [
      '# 日語版計画書',
      '',
      '> [!IMPORTANT]',
      '> 以下のルールを適用します。',
      '> - 感嘆符後の全角スペース `　` (`U+3000`) を保持',
      '> - インライン `<ruby>` 記法と ```` ``` ```` フェンス記号の説明を保護',
      '',
      '| 項目 | 内容<br>補足 |',
      '| :--- | :--- |',
      '| 全角空白 | 1格全角 `　` を維持 |',
      '',
      '```mermaid',
      'flowchart LR',
      '  A["Locale"] --> B["Engine"]',
      '```',
      '',
    ].join('\n');

    const planPath = path.join(brainDir, 'japanese_edition_plan.md');
    fs.writeFileSync(planPath, planContent, 'utf8');
    fs.writeFileSync(path.join(brainDir, 'japanese_edition_plan.md.resolved'), 'meta', 'utf8');
    fs.mkdirSync(path.join(brainDir, '.system_generated'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, '.system_generated', 'hidden.md'), 'skip', 'utf8');

    // Rich artifact Markdown (with `` `　` ``, `` `<ruby>` ``, ```` ```` ``` ```` ````, `<br>`, blockquote list) must stay unlocked in WYSIWYG!
    const compat = assessWysiwygCompatibility(planContent, 'zh-CN');
    expect(compat.safe).toBe(true);
    const roundtripped = htmlToMarkdownBody(markdownBodyToHtml(planContent));
    expect(roundtripped).toContain('`　`');
    expect(roundtripped).toContain('`<ruby>`');

    // Hook records `artifactDirectoryPath` for session `conv-art`
    runHookFromPayload(
      {
        conversationId: 'conv-art',
        workspacePaths: [wsDir],
        artifactDirectoryPath: brainDir,
      },
      'session-start',
      dataDir
    );

    const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
    try {
      const homeSnap = store.getSnapshot('conv-art');
      expect(homeSnap.sessionArtifacts?.map((a) => a.name)).toEqual(['japanese_edition_plan.md']);

      // Direct UI click (`openFile` without `allowOutsideWorkspace`) succeeds on session artifact & sets `isArtifactFile: true`
      const opened = store.openFile(planPath, { sessionId: 'conv-art' });
      expect(opened.hasActiveDocument).toBe(true);
      expect(opened.isArtifactFile).toBe(true);
      expect(opened.isExternalPath).toBe(false);
      expect(opened.title).toBe('japanese_edition_plan.md');

      // `antigravity-file://` host mount also binds directly to the real disk file in `artifactDir`
      const mounted = store.mountVirtualHostFile({
        sessionId: 'conv-art',
        resourceUri: 'antigravity-file://uuid-1/japanese_edition_plan.md',
        name: 'japanese_edition_plan.md',
        content: planContent,
      });
      expect(mounted.filePath).toBe(opened.filePath);
      expect(mounted.isArtifactFile).toBe(true);
    } finally {
      store.closeWatchers();
    }
  });
});
