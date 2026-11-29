/**
 * Native Japanese Typography Engine (`ja-standard` & `ja-novel`)
 *
 * Implements JIS X 4051 (W3C JLREQ), JTF 日本語標準スタイルガイド, and Japanese
 * commercial bunko / Web-novel (Kakuyomu / Narou / Pixiv) rules without Chinese
 * CJK side-effects:
 *  - Reader comma `、` (U+3001) + period `。` (U+3002), normalizing stray Chinese `，` in Japanese context
 *  - Surgical halfwidth katakana + voiced/semi-voiced composition (`ｶﾞ→ガ`, `ﾊﾟ→パ`, `ｳﾞ→ヴ`, `･→・`)
 *    WITHOUT destructive global `.normalize('NFKC')` (preserving `　`, `①②③`, `℃`, `～`)
 *  - Two-em dash `――` (`U+2015 × 2`, zero surrounding spaces) from `--`, `——`, or odd `―`/`—`
 *  - Even-paired horizontal ellipsis `……` (`U+2026 × 2n`) from `...`, lone `…`, or (in `ja-novel`) `・・・`
 *  - Corner quotes `「」` + balanced single-line nested `『』`, fullwidth `（）`, zero space around brackets/nakaguro
 *  - JTF §3.1.1 no forced ASCII hard spaces between Japanese and Latin/numbers
 *  - `ja-novel` literary rules: fullwidth space `　` (U+3000) after `！`/`？` before prose (exempting closing brackets),
 *    preservation of paragraph-leading `　` indent, removal of `　` before opening dialogue `「`/`『`,
 *    and lossless protection of `｜漢字《かんじ》` ruby & Japanese kaomoji.
 */

export type JapaneseTypographyMode = 'ja-standard' | 'ja-novel';

const HALFWIDTH_DAKUTEN_MAP: Readonly<Record<string, string>> = {
  ｶﾞ: 'ガ',
  ｷﾞ: 'ギ',
  ｸﾞ: 'グ',
  ｹﾞ: 'ゲ',
  ｺﾞ: 'ゴ',
  ｻﾞ: 'ザ',
  ｼﾞ: 'ジ',
  ｽﾞ: 'ズ',
  ｾﾞ: 'ゼ',
  ｿﾞ: 'ゾ',
  ﾀﾞ: 'ダ',
  ﾁﾞ: 'ヂ',
  ﾂﾞ: 'ヅ',
  ﾃﾞ: 'デ',
  ﾄﾞ: 'ド',
  ﾊﾞ: 'バ',
  ﾋﾞ: 'ビ',
  ﾌﾞ: 'ブ',
  ﾍﾞ: 'ベ',
  ﾎﾞ: 'ボ',
  ｳﾞ: 'ヴ',
  ﾜﾞ: 'ヷ',
  ｦﾞ: 'ヺ',
  ﾊﾟ: 'パ',
  ﾋﾟ: 'ピ',
  ﾌﾟ: 'プ',
  ﾍﾟ: 'ペ',
  ﾎﾟ: 'ポ',
};

const HALFWIDTH_SINGLE_KANA_MAP: Readonly<Record<string, string>> = {
  '｡': '。',
  '｢': '「',
  '｣': '」',
  '､': '、',
  '･': '・',
  ｦ: 'ヲ',
  ｧ: 'ァ',
  ｨ: 'ィ',
  ｩ: 'ゥ',
  ｪ: 'ェ',
  ｫ: 'ォ',
  ｬ: 'ャ',
  ｭ: 'ュ',
  ｮ: 'ョ',
  ｯ: 'ッ',
  ｰ: 'ー',
  ｱ: 'ア',
  ｲ: 'イ',
  ｳ: 'ウ',
  ｴ: 'エ',
  ｵ: 'オ',
  ｶ: 'カ',
  ｷ: 'キ',
  ｸ: 'ク',
  ｹ: 'ケ',
  ｺ: 'コ',
  ｻ: 'サ',
  ｼ: 'シ',
  ｽ: 'ス',
  ｾ: 'セ',
  ｿ: 'ソ',
  ﾀ: 'タ',
  ﾁ: 'チ',
  ﾂ: 'ツ',
  ﾃ: 'テ',
  ﾄ: 'ト',
  ﾅ: 'ナ',
  ﾆ: 'ニ',
  ﾇ: 'ヌ',
  ﾈ: 'ネ',
  ﾉ: 'ノ',
  ﾊ: 'ハ',
  ﾋ: 'ヒ',
  ﾌ: 'フ',
  ﾍ: 'ヘ',
  ﾎ: 'ホ',
  ﾏ: 'マ',
  ﾐ: 'ミ',
  ﾑ: 'ム',
  ﾒ: 'メ',
  ﾓ: 'モ',
  ﾔ: 'ヤ',
  ﾕ: 'ユ',
  ﾖ: 'ヨ',
  ﾗ: 'ラ',
  ﾘ: 'リ',
  ﾙ: 'ル',
  ﾚ: 'レ',
  ﾛ: 'ロ',
  ﾜ: 'ワ',
  ﾝ: 'ン',
  ﾞ: '゛',
  ﾟ: '゜',
};

const JA_CHAR_BODY = '\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Han}ー々〇ヶヵゝゞヽヾ';
const JA_CHAR_RE = new RegExp(`[${JA_CHAR_BODY}]`, 'u');
const JA_CONTEXT_CHAR_RE = new RegExp(
  `[${JA_CHAR_BODY}「」『』（）【】〔〕〈〉《》、。！？・]`,
  'u'
);

const KAOMOJI_SIGNATURES_RE =
  /[ω∀▽▼дД益皿￣｀´〃≧≦╯╰╭╮ﾉヾ๑•̀́︿︹˘˚°ﾟ^＾∪∩⊂⊃っつз∠¬╬╥﹏⁄＼／⊥⊤]|T_T|>_<|QAQ|QwQ|TwT|OvO|OwO|=w=|;w;|°Д°|・o・|＞人＜|\^_\^|\^_−|-_-|;_;|=_=|\^-\^/u;
const PAREN_KAOMOJI_CANDIDATE_RE =
  /(?:[oOヽヾ╭╮╰╯_ψΨ✧☆♪♡♥]{0,2})\([^()|\r\n]{1,22}\)(?:[oOノﾉ╭╮╰╯_b☆♪♡♥-]{0,3}|[ \t]*zzZ)?/gu;
const SPECIAL_FIXED_KAOMOJI_RE = /_\(:з」∠\)_|∠\(\s*ᐛ\s*」∠\)[_＿]/gu;

/**
 * Surgically compose halfwidth katakana (`U+FF61..U+FF9F`) into standard fullwidth katakana/yakumono
 * without touching fullwidth spaces (`　`), enclosed numbers (`①`), or unit symbols (`℃`).
 */
export function normalizeHalfwidthKatakana(input: string): string {
  if (!/[\uFF61-\uFF9F]/.test(input)) return input;
  let out = input.replace(
    /[\uFF66-\uFF9D][\uFF9E\uFF9F]/g,
    (pair) => HALFWIDTH_DAKUTEN_MAP[pair] ?? pair
  );
  out = out.replace(
    /[\uFF61-\uFF9F]/g,
    (ch) => HALFWIDTH_SINGLE_KANA_MAP[ch] ?? ch
  );
  return out;
}

function normalizeFullwidthAsciiAlnum(input: string): string {
  return input.replace(/[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
}

function isLineLeadingEnumeratorDot(text: string, dotIndex: number): boolean {
  let i = dotIndex - 1;
  if (i < 0 || text[i] < '0' || text[i] > '9') return false;
  while (i >= 0 && text[i] >= '0' && text[i] <= '9') i--;
  while (i >= 0 && (text[i] === ' ' || text[i] === '\t' || text[i] === '>' || text[i] === '#')) {
    i--;
  }
  return i < 0 || text[i] === '\n' || text[i] === '\r';
}

function convertJapaneseQuotesInLine(line: string): string {
  // 1. Convert curly double quotes `“...”` adjacent to or containing Japanese into `「...」`
  let s = line.replace(/“([^”\r\n]+)”/gu, (whole, inner: string) =>
    JA_CONTEXT_CHAR_RE.test(inner) || JA_CONTEXT_CHAR_RE.test(line) ? `「${inner}」` : whole
  );
  // 2. Convert straight ASCII quotes `"..."` when inner or immediate neighbor is Japanese
  s = s.replace(
    /(?<!\\)"([^"\r\n]+)(?<!\\)"/gu,
    (whole, inner: string, offset: number, str: string) => {
      const prev = offset > 0 ? str[offset - 1] : '';
      const next = offset + whole.length < str.length ? str[offset + whole.length] : '';
      if (
        JA_CONTEXT_CHAR_RE.test(inner) ||
        JA_CONTEXT_CHAR_RE.test(prev) ||
        JA_CONTEXT_CHAR_RE.test(next)
      ) {
        return `「${inner}」`;
      }
      return whole;
    }
  );
  // 3. Convert curly single quotes `‘...’` inside `「...」` into nested `『...』`
  s = s.replace(/‘([^’\r\n]+)’/gu, (whole, inner: string) =>
    JA_CONTEXT_CHAR_RE.test(inner) ? `『${inner}』` : whole
  );
  // 4. Balance nested `「...「...」...」` on a single line into `「...『...』...」`
  if ((s.match(/「/g)?.length ?? 0) >= 2 && s.includes('」')) {
    const opens = s.match(/「/g)?.length ?? 0;
    const closes = s.match(/」/g)?.length ?? 0;
    if (opens === closes) {
      let depth = 0;
      let built = '';
      for (const ch of s) {
        if (ch === '「') {
          built += depth === 0 ? '「' : '『';
          depth += 1;
        } else if (ch === '」') {
          depth = Math.max(0, depth - 1);
          built += depth === 0 ? '」' : '』';
        } else {
          built += ch;
        }
      }
      s = built;
    }
  }
  return s;
}

/**
 * Format an unprotected Markdown prose segment according to `ja-standard` or `ja-novel`.
 */
export function formatJapaneseProseSegment(
  segment: string,
  mode: JapaneseTypographyMode
): string {
  if (!segment) return segment;

  // Dynamic collision-free PUA vault for URLs, reference definitions, table rows, CLI flags,
  // Kakuyomu/Narou/Pixiv Ruby (`｜漢字《かんじ》`), and Japanese kaomoji
  const vault: string[] = [];
  let puaBase = 0xe700;
  while (segment.includes(String.fromCharCode(puaBase)) && puaBase < 0xf700) {
    puaBase += 0x40;
  }
  const mask = (m: string): string => {
    const tok = `\uE003${String.fromCharCode(puaBase + vault.length)}\uE004`;
    vault.push(m);
    return tok;
  };

  let s = segment
    // Reference link definitions
    .replace(/^[ \t]*\[[^\^\]\r\n]+\]:[ \t]+\S+.*$/gm, mask)
    // GFM table delimiter rows
    .replace(/^[ \t]*\|[ \t:|-]+\|[ \t]*$/gm, mask)
    // Bare URLs (preserving intra-URL apostrophes & `--`)
    .replace(
      /\b(?:https?:\/\/|www\.)(?:[^\s<>)"']|'(?=[A-Za-z0-9/_~%#?&=+-]))+(?:\([^\s<>)]*\)(?:[^\s<>)"']|'(?=[A-Za-z0-9/_~%#?&=+-]))*)*/gi,
      (rawUrl) => {
        const trailingPunct = rawUrl.match(/[.,;:!?]+$/)?.[0] ?? '';
        const coreUrl = trailingPunct ? rawUrl.slice(0, -trailingPunct.length) : rawUrl;
        return mask(coreUrl) + trailingPunct;
      }
    )
    // CLI long flags (`--force`, `--dry-run`)
    .replace(/(?<=^|[\s(])--(?=[A-Za-z0-9][\w-]*)/g, mask)
    // Japanese Web-novel / Aozora Ruby (`｜漢字《かんじ》` or `|漢字《かんじ》` or `漢字《かんじ》`)
    .replace(/[｜|][^\r\n｜|《》]{1,32}《[^\r\n《》]{1,64}》/gu, mask)
    .replace(
      /[\p{Script=Han}々〇ヶヵ]{1,16}《[\p{Script=Hiragana}\p{Script=Katakana}ー・ゝゞヽヾ\u3000\s]{1,32}》/gu,
      mask
    )
    // Special & parenthesized Japanese kaomoji
    .replace(SPECIAL_FIXED_KAOMOJI_RE, mask)
    .replace(PAREN_KAOMOJI_CANDIDATE_RE, (cand) =>
      KAOMOJI_SIGNATURES_RE.test(cand) ? mask(cand) : cand
    );

  // 1. Halfwidth katakana & yakumono -> fullwidth katakana (with dakuten/handakuten composition)
  s = normalizeHalfwidthKatakana(s);

  // 2. Fullwidth ASCII digits/Latin -> halfwidth (`２０２６年` -> `2026年`, `Ａｍａｒｋ` -> `Amark`)
  s = normalizeFullwidthAsciiAlnum(s);

  // 3. Ellipsis normalization:
  // 3a. `ja-novel`: 3+ consecutive nakaguro `・・・` used as ellipsis -> `……`
  if (mode === 'ja-novel') {
    s = s.replace(/・{3,}/g, (run) => {
      const pairs = Math.max(1, Math.round(run.length / 3));
      return '……'.repeat(pairs);
    });
  }
  // 3b. 3-dot ASCII `...` adjacent to Japanese -> `……` (avoiding 4+ dot leaders)
  s = s.replace(/(?<!\.)\.{3}(?!\.)([ \t]*)/g, (whole, gap: string, offset: number, str: string) => {
    const prev = offset > 0 ? str[offset - 1] : '';
    const next = offset + whole.length < str.length ? str[offset + whole.length] : '';
    if (JA_CONTEXT_CHAR_RE.test(prev) || JA_CONTEXT_CHAR_RE.test(next)) {
      return '……';
    }
    return `...${gap}`;
  });
  // 3c. Even-pair normalization for `…` (`U+2026`): lone `…` -> `……`, odd `………` -> `…………`
  s = s.replace(/…+([ \t]*)/g, (whole, gap: string, offset: number, str: string) => {
    const dotCount = whole.length - gap.length;
    const prev = offset > 0 ? str[offset - 1] : '';
    const next = offset + whole.length < str.length ? str[offset + whole.length] : '';
    const inJa = JA_CONTEXT_CHAR_RE.test(prev) || JA_CONTEXT_CHAR_RE.test(next);
    if (!inJa) return whole;
    const evenCount = dotCount % 2 === 0 ? dotCount : dotCount + 1;
    return '…'.repeat(evenCount);
  });

  // 4. Two-em dash (`――` U+2015 × 2, zero surrounding ASCII spaces):
  // 4a. Convert Chinese `——` (`U+2014+`) or mixed `[―—]+` in Japanese context into even `U+2015` pairs (`――`)
  s = s.replace(/([ \t]*)([―—]+)([ \t]*)/gu, (whole, lGap: string, run: string, rGap: string, offset: number, str: string) => {
    const prev = offset > 0 ? str[offset - 1] : '';
    const next = offset + whole.length < str.length ? str[offset + whole.length] : '';
    const inJa =
      run.includes('―') ||
      run.length >= 2 && (JA_CONTEXT_CHAR_RE.test(prev) || JA_CONTEXT_CHAR_RE.test(next)) ||
      (JA_CHAR_RE.test(prev) && JA_CHAR_RE.test(next));
    if (!inJa) return whole;
    const evenLen = run.length <= 2 ? 2 : run.length % 2 === 0 ? run.length : run.length + 1;
    // Preserve leading indentation at start of line if any, otherwise strip ASCII gaps around `――`
    const keepLead = offset === 0 || str[offset - 1] === '\n' ? lGap : '';
    const keepTrail = offset + whole.length >= str.length || str[offset + whole.length] === '\n' ? rGap : '';
    return `${keepLead}${'―'.repeat(evenLen)}${keepTrail}`;
  });
  // 4b. Convert `--` (2 hyphens, not `---` HR or `-->` arrow or pipe cells) adjacent to Japanese into `――`
  s = s.replace(
    /([ \t]*)(?<![-|<])--(?![->|])([ \t]*)/g,
    (whole, lGap: string, rGap: string, offset: number, str: string) => {
      const prev = offset > 0 ? str[offset - 1] : '';
      const next = offset + whole.length < str.length ? str[offset + whole.length] : '';
      if (JA_CONTEXT_CHAR_RE.test(prev) || JA_CONTEXT_CHAR_RE.test(next)) {
        const keepLead = offset === 0 || str[offset - 1] === '\n' ? lGap : '';
        return `${keepLead}――`;
      }
      return whole;
    }
  );

  // 5. Reader comma `、` & period `。` & `!`/`?` normalization:
  // 5a. Stray Chinese fullwidth comma `，` (U+FF0C) adjacent to Japanese -> `、` (U+3001)
  s = s.replace(/，/g, (whole, offset: number, str: string) => {
    const prev = offset > 0 ? str[offset - 1] : '';
    const next = offset + 1 < str.length ? str[offset + 1] : '';
    if (JA_CONTEXT_CHAR_RE.test(prev) || JA_CONTEXT_CHAR_RE.test(next) || /[0-9A-Za-z]/.test(prev) && JA_CONTEXT_CHAR_RE.test(next)) {
      return '、';
    }
    return whole;
  });
  // 5b. ASCII `,`, `.`, `!`, `?` immediately attached to Japanese text
  s = s.replace(/([,.!?])/g, (mark, _g1, offset: number, str: string) => {
    const prev = offset > 0 ? str[offset - 1] : '';
    const next = offset + 1 < str.length ? str[offset + 1] : '';
    if (mark === '.') {
      if (prev === '.' || next === '.') return mark;
      if (isLineLeadingEnumeratorDot(str, offset)) return mark;
      if (/\d/.test(prev) && /\d/.test(next)) return mark;
      if (JA_CHAR_RE.test(prev) || /[\u3000」』）】〕〉》]/.test(prev) && (next === '' || next === '\n' || next === '\r' || JA_CONTEXT_CHAR_RE.test(next))) {
        return '。';
      }
      return mark;
    }
    if (mark === ',') {
      if (/\d/.test(prev) && /\d/.test(next)) return mark;
      if (JA_CHAR_RE.test(prev) || (JA_CHAR_RE.test(next) && prev !== ' ' && prev !== '\t')) {
        return '、';
      }
      return mark;
    }
    if (mark === '!') {
      if (next === '[') return mark; // Markdown image `![alt](url)`
      if (JA_CONTEXT_CHAR_RE.test(prev) || JA_CHAR_RE.test(next)) return '！';
      return mark;
    }
    if (mark === '?') {
      if (JA_CONTEXT_CHAR_RE.test(prev) || JA_CHAR_RE.test(next)) return '？';
      return mark;
    }
    return mark;
  });

  // 6. Quotes (`「」` / nested `『』`) & fullwidth parentheses `（）`
  s = s
    .split('\n')
    .map((line) => convertJapaneseQuotesInLine(line))
    .join('\n');

  // Balanced ASCII parentheses `(注釈)` containing Japanese characters (or immediately flanked by Japanese) -> `（注釈）`
  s = s.replace(
    /\(([^()\r\n]+)\)/gu,
    (whole, inner: string, offset: number, str: string) => {
      // Never touch `[link](url)` syntax (URL is already protected, but guard `]` on left just in case)
      const prev = offset > 0 ? str[offset - 1] : '';
      const next = offset + whole.length < str.length ? str[offset + whole.length] : '';
      if (prev === ']') return whole;
      if (JA_CHAR_RE.test(inner) || (JA_CHAR_RE.test(prev) && JA_CHAR_RE.test(next))) {
        return `（${inner.trim()}）`;
      }
      return whole;
    }
  );

  // 7. Bracket & nakaguro spacing cleanup (`ja-no-space-around-parentheses` & `ja-no-space-around-nakaguro`):
  // 7a. Remove stray ASCII spaces immediately inside Japanese brackets: `「 テスト 」` -> `「テスト」`
  s = s
    .replace(/([「『（【〔〈《])[ \t]+/gu, '$1')
    .replace(/[ \t]+([」』）】〕〉》])/gu, '$1');
  // 7b. Remove stray ASCII spaces outside Japanese brackets when adjacent to Japanese characters: `日本語 （注） です` -> `日本語（注）です`
  s = s
    .replace(new RegExp(`([${JA_CHAR_BODY}、。！？])[ \\t]+([「『（【〔〈《])`, 'gu'), '$1$2')
    .replace(new RegExp(`([」』）】〕〉》])[ \\t]+([${JA_CHAR_BODY}、。！？])`, 'gu'), '$1$2');
  // 7c. Remove stray ASCII spaces around Katakana middle dot `・` (unless line-leading bullet `・ `)
  s = s.replace(/(?<!^[ \t]*)(\S)[ \t]*・[ \t]*(?=\S)/gm, '$1・');

  // 8. Literary / Novel mode (`ja-novel`) specific rules (JIS X 4051 / Kakuyomu / Pixiv):
  if (mode === 'ja-novel') {
    // 8a. Fullwidth space `　` (U+3000) after `!`/`?` runs (`！`, `？`, `！？`, `！！`) before non-bracket prose on the same line
    s = s.replace(
      /([！？]+)[ \t\u3000]*(?=[^\s\u3000」』）】〕］｝〉》”’"'！？。、♡♥☆★♪♫\uE004])/gu,
      (whole, marks: string, offset: number, str: string) => {
        // Check if what follows is a PUA token representing a kaomoji vs normal ruby/URL
        const afterIdx = offset + whole.length;
        if (str[afterIdx] === '\uE003') {
          const slotIdx = str.charCodeAt(afterIdx + 1) - puaBase;
          const orig = vault[slotIdx] ?? '';
          // If followed by kaomoji like `！(≧▽≦)`, do not force fullwidth space unless desired; for Ruby `｜漢字《かんじ》`, DO insert `　`!
          if (orig.startsWith('(') || orig.startsWith('_(')) {
            return marks;
          }
        }
        return `${marks}\u3000`;
      }
    );

    // 8b. Dialogue line opening rule (`行頭括弧の字下げなし`): remove accidental fullwidth indent `　` before line-leading `「` or `『`
    s = s.replace(/^([ \t]*)\u3000+([「『])/gm, '$1$2');
  }

  // 9. Collapse accidental multiple mid-line ASCII spaces (preserving 2-space EOL Markdown hard breaks & fullwidth `　`!)
  s = s.replace(/([^\s\u3000]) {2,}(?! )(?!\r?\n|$)/g, '$1 ');

  // Restore shielded tokens
  for (let i = 0; i < vault.length; i++) {
    const tok = `\uE003${String.fromCharCode(puaBase + i)}\uE004`;
    s = s.split(tok).join(vault[i]);
  }

  return s;
}
