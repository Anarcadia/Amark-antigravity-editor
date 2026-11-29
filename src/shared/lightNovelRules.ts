/**
 * Light Novel & Japanese Web-Fiction Typography Rules (`light-novel-corner`)
 *
 * 1. Converts glossy Apple color bitmap emojis into crisp Japanese monochrome
 *    text symbols (♡, ♥, ■, □, ★, ☆, ♪, ♫, †, ✿, ✓, ✕, 〇) and classic kaomoji,
 *    and strips U+FE0F (Variation Selector-16) so dual-presentation symbols
 *    always render as monochrome text glyphs rather than color stickers.
 * 2. Protects consecutive full-stop runs (`。。`, `。。。`, `。。。。`) so they are
 *    never flagged as errors or collapsed.
 * 3. Shields Japanese kaomoji (e.g. `(´・ω・｀)`, `(〃'▽'〃)`, `_(:з」∠)_`, `o(*￣︶￣*)o`)
 *    during CJK fullwidth/spacing passes so halfwidth parens, quotes, and Latin/Cyrillic/Greek
 *    glyphs inside kaomoji are never mangled.
 */

// Ordered longest-first where multi-codepoint sequences exist
const APPLE_COLOR_EMOJI_MAP: ReadonlyArray<readonly [string, string]> = [
  // Multi-codepoint heart & face sequences first
  ['❤️‍🔥', '♥'],
  ['❤️‍🩹', '♡'],
  ['❣️', '♡'],
  ['❤️', '♡'],
  ['♥️', '♥'],
  ['♠️', '♠'],
  ['♣️', '♣'],
  ['♦️', '♦'],
  ['✨', '☆'],
  ['🌟', '★'],
  ['⭐', '★'],
  ['💫', '☆'],
  ['🎵', '♪'],
  ['🎶', '♫'],

  // Hearts -> monochrome Japanese novel hearts
  ['💕', '♡♡'],
  ['💞', '♡♡'],
  ['💓', '♡♡'],
  ['💗', '♡♡'],
  ['💖', '♡♡'],
  ['💘', '♡♡'],
  ['💝', '♡♡'],
  ['🧡', '♡'],
  ['💛', '♡'],
  ['💚', '♡'],
  ['💙', '♡'],
  ['💜', '♡'],
  ['🩷', '♡'],
  ['🩵', '♡'],
  ['🩶', '♡'],
  ['🤍', '♡'],
  ['💟', '♡'],
  ['🖤', '♥'],
  ['🤎', '♥'],
  ['💔', '✕♡'],
  ['❤', '♡'],

  // Colored squares / circles -> monochrome censoring blocks (伏字 ■ / □) & geometric shapes
  ['⬛', '■'],
  ['◼️', '■'],
  ['◼', '■'],
  ['◾', '■'],
  ['▪️', '■'],
  ['🟦', '■'],
  ['🟥', '■'],
  ['🟧', '■'],
  ['🟨', '■'],
  ['🟩', '■'],
  ['🟪', '■'],
  ['🟫', '■'],
  ['⬜', '□'],
  ['◻️', '□'],
  ['◻', '□'],
  ['◽', '□'],
  ['▫️', '□'],
  ['🔶', '◆'],
  ['🔷', '◆'],
  ['🔸', '◇'],
  ['🔹', '◇'],
  ['⚫', '●'],
  ['🔴', '●'],
  ['🔵', '●'],
  ['🟢', '●'],
  ['🟡', '●'],
  ['🟣', '●'],
  ['🟠', '●'],
  ['🟤', '●'],
  ['⚪', '○'],

  // Punctuation / check / cross / manga marks
  ['‼️', '！！'],
  ['⁉️', '！？'],
  ['❗', '！'],
  ['❗️', '！'],
  ['❕', '！'],
  ['❓', '？'],
  ['❔', '？'],
  ['✅', '✓'],
  ['✔️', '✓'],
  ['❌', '✕'],
  ['✖️', '✕'],
  ['⭕', '〇'],
  ['💢', '(╬)'],
  ['💤', 'zzZ'],
  ['🔥', '☆'],
  ['💀', '†'],
  ['☠️', '†'],
  ['⚔️', '†'],
  ['🗡️', '†'],
  ['🌸', '✿'],
  ['💮', '✿'],
  ['🍀', '♣'],
  ['🎉', 'ヽ(✿ﾟ▽ﾟ)ノ'],
  ['🎊', 'ヽ(✿ﾟ▽ﾟ)ノ'],

  // Apple yellow face & gesture emojis -> authentic Japanese kaomoji
  ['🥰', "(〃'▽'〃)♡"],
  ['😍', "(〃'▽'〃)♡"],
  ['😘', '(^з^)-☆'],
  ['😚', '(^з^)'],
  ['😊', '(´∀｀)'],
  ['☺️', '(´∀｀)'],
  ['🙂', '(´∀｀)'],
  ['😀', '(´∀｀)'],
  ['😃', '(´∀｀)'],
  ['😄', '(＾▽＾)'],
  ['😁', '(＾▽＾)'],
  ['😆', '(≧▽≦)'],
  ['😂', '(≧▽≦)'],
  ['🤣', '(≧▽≦)'],
  ['😉', '(^_−)☆'],
  ['😎', '(￣ー￣)'],
  ['😳', '(*/ω＼*)'],
  ['🥺', '(´；ω；｀)'],
  ['😢', '(T_T)'],
  ['😭', '(T_T)'],
  ['😅', '(￣▽￣;)'],
  ['😥', '(￣▽￣;)'],
  ['😓', '(￣▽￣;)'],
  ['💦', '(￣▽￣;)'],
  ['💧', '；'],
  ['😡', '(╬▔皿▔)'],
  ['😠', '(╬▔皿▔)'],
  ['🤬', '(╬▔皿▔)'],
  ['😱', '(°Д°)'],
  ['😨', '(°Д°)'],
  ['😰', '(°Д°)'],
  ['😮', '(・o・)'],
  ['😲', '(・o・)'],
  ['😐', '(￣_￣)'],
  ['😑', '(￣_￣)'],
  ['🙄', '(￣_￣)'],
  ['😒', '(￣_￣)'],
  ['😴', '(－_－) zzZ'],
  ['😪', '(－_－) zzZ'],
  ['🤔', '(´・ω・｀)'],
  ['🫠', '_(:з」∠)_'],
  ['🙃', '(￣▽￣)'],
  ['👍', '(￣▽￣)b'],
  ['🙏', '(＞人＜)'],
];

// Astral-plane pictorial emoji fallback (U+1F300..U+1FAFF), leaving BMP monochrome symbols (U+2000..U+2BFF) intact
const ASTRAL_COLOR_EMOJI_RE = /[\u{1F300}-\u{1FAFF}](?:[\u{1F3FB}-\u{1F3FF}]|\u200D[\u{1F300}-\u{1FAFF}\u2600-\u27BF])*/gu;

// Facial / kaomoji interior indicator characters that distinguish a kaomoji `(´・ω・｀)` from normal prose `(补充说明)`
const KAOMOJI_SIGNATURES_RE =
  /[ω∀▽▼дД益皿￣｀´〃≧≦╯╰╭╮ﾉヾ๑•̀́︿︹˘˚°ﾟ^＾∪∩⊂⊃っつз∠¬╬╥﹏⁄＼／⊥⊤]|T_T|>_<|QAQ|QwQ|TwT|OvO|OwO|=w=|;w;|°Д°|・o・|＞人＜|\^_\^|\^_−|-_-|;_;|=_=|\^-\^/u;

// Matches optional left wing + ASCII-parenthesized face + optional right wing/tail (never crossing Markdown table pipes `|`)
const PAREN_KAOMOJI_CANDIDATE_RE =
  /(?:[oOヽヾ╭╮╰╯_ψΨ✧☆♪♡♥]{0,2})\([^()|\r\n]{1,22}\)(?:[oOノﾉ╭╮╰╯_b☆♪♡♥-]{0,3}|[ \t]*zzZ)?/gu;

const SPECIAL_FIXED_KAOMOJI_RE = /_\(:з」∠\)_|∠\(\s*ᐛ\s*」∠\)[_＿]/gu;

function encodePuaIndex(idx: number): string {
  const hex = idx.toString(16);
  let out = '\uE000';
  for (let i = 0; i < hex.length; i++) {
    out += String.fromCodePoint(0xe100 + parseInt(hex[i], 16));
  }
  return out + '\uE001';
}

function decodePuaIndex(encodedDigits: string): number {
  let hex = '';
  for (const ch of encodedDigits) {
    const digit = (ch.codePointAt(0) ?? 0xe100) - 0xe100;
    hex += digit.toString(16);
  }
  return parseInt(hex, 16);
}

/**
 * Convert Apple color bitmap emojis into monochrome Japanese text symbols / kaomoji,
 * and strip Variation Selector-16 (\uFE0F) so dual-presentation glyphs stay monochrome.
 */
export function convertAppleEmojiToJapaneseSymbols(input: string): string {
  let out = input;

  // Strip skin-tone modifiers first so 👍🏻 matches 👍 cleanly
  out = out.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '');

  for (const [emoji, replacement] of APPLE_COLOR_EMOJI_MAP) {
    if (out.includes(emoji)) {
      out = out.split(emoji).join(replacement);
    }
  }

  // Strip Variation Selector-16 (\uFE0F) & lingering ZWJ (\u200D) so symbols like ♥, ★, ♪, ☀ render as text glyphs
  out = out.replace(/[\uFE0F\u200D]/g, '');

  // Convert any remaining unmapped astral color sticker emoji into clean Japanese star symbol ☆
  out = out.replace(ASTRAL_COLOR_EMOJI_RE, '☆');

  return out;
}

export interface ProtectedTokenVault {
  text: string;
  restore: (formatted: string) => string;
}

/**
 * Shield `。。+` runs and Japanese kaomoji with PUA placeholders (`\uE000...\uE001`)
 * so CJK fullwidth parenthesis, quote-bending, and spacing passes never corrupt them.
 */
export interface LightNovelVaultSession {
  shield: (segment: string) => string;
  restore: (formattedDocument: string) => string;
}

/**
 * Create a document-wide PUA token vault that shields `。。+` runs and Japanese kaomoji
 * across multiple prose segments with globally unique PUA indices.
 */
export function createLightNovelVaultSession(): LightNovelVaultSession {
  const vault: string[] = [];
  const stash = (match: string): string => {
    const idx = vault.length;
    vault.push(match);
    return encodePuaIndex(idx);
  };

  return {
    shield: (segment: string): string => {
      let text = segment;
      // 1. Protect 2+ consecutive full-stop periods (`。。`, `。。。`, `。。。。`) unconditionally
      text = text.replace(/。{2,}/g, stash);
      // 2. Protect fixed wingless kaomoji such as `_(:з」∠)_`
      text = text.replace(SPECIAL_FIXED_KAOMOJI_RE, stash);
      // 3. Protect parenthesized kaomoji (only when containing kaomoji facial glyphs, not normal prose notes!)
      text = text.replace(PAREN_KAOMOJI_CANDIDATE_RE, (candidate) =>
        KAOMOJI_SIGNATURES_RE.test(candidate) ? stash(candidate) : candidate
      );
      return text;
    },
    restore: (formattedDocument: string): string =>
      formattedDocument.replace(/\uE000([\uE100-\uE10F]+)\uE001/g, (_, encoded: string) => {
        const idx = decodePuaIndex(encoded);
        return vault[idx] ?? '';
      }),
  };
}

/**
 * Convenience single-string wrapper over `createLightNovelVaultSession`.
 */
export function shieldLightNovelTokens(input: string): ProtectedTokenVault {
  const session = createLightNovelVaultSession();
  return {
    text: session.shield(input),
    restore: session.restore,
  };
}

const LIGHT_NOVEL_INTERIOR_HINT_RE =
  /[\u4e00-\u9fff\u3040-\u30ff。，、！？…—～·♡♥■□◆◇★☆♪♫†✿✓✕〇\uE000]/u;

function normalizeNestedCornerQuotesInParagraph(paragraph: string): string {
  let depth = 0;
  let out = '';
  for (const ch of paragraph) {
    if (ch === '「') {
      out += depth === 0 ? '「' : '『';
      depth += 1;
    } else if (ch === '」') {
      if (depth > 0) depth -= 1;
      out += depth === 0 ? '」' : '』';
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Strip physical spaces injected around `——` em-dashes on the same line.
 */
export function stripHardEmdashSpacing(segment: string): string {
  return segment.replace(/([^\s])[ \t]*——[ \t]*([^\s])/gu, '$1——$2');
}

/**
 * Finalize light-novel corner quote pairing (including standalone `“……”` / `"。。。"` lines,
 * nested `「...『...』...」`, and stripping spaces around corner brackets & `——`).
 */
export function finalizeLightNovelSegment(segment: string): string {
  let out = stripHardEmdashSpacing(segment);

  // Convert any remaining paired Chinese curly quotes (e.g. standalone `“……”` or `“♡”` lines without Han letters)
  out = out.replace(/\u201c([^\u201d\r\n]*)\u201d/g, '「$1」');
  out = out.replace(/\u2018([^\u2019\r\n]*)\u2019/g, '『$1』');

  // Convert paired straight quotes whose interior clearly carries CJK punctuation, LN symbols, or shielded `。。。`/kaomoji
  out = out.replace(/"([^"\r\n]+)"/g, (whole, inner: string) =>
    LIGHT_NOVEL_INTERIOR_HINT_RE.test(inner) ? `「${inner}」` : whole
  );
  out = out.replace(
    /(^|[\s「（《【，。！？：；])'([^'\r\n]+)'(?=$|[\s」）》】，。！？：；])/gm,
    (whole, lead: string, inner: string) =>
      LIGHT_NOVEL_INTERIOR_HINT_RE.test(inner) ? `${lead}『${inner}』` : whole
  );

  // Normalize nested `「outer「inner」outer」` -> `「outer『inner』outer」` per paragraph
  out = out
    .split(/\n\n/)
    .map((para) => normalizeNestedCornerQuotesInParagraph(para))
    .join('\n\n');

  // Remove leftover spaces adjacent to fullwidth corner brackets when switching from `vmark-default`
  out = out.replace(
    /([\u4e00-\u9fff\u3040-\u30ff，。！？、：；…—）》」』])[ \t]+([「『])/gu,
    '$1$2'
  );
  out = out.replace(
    /([」』])[ \t]+([\u4e00-\u9fff\u3040-\u30ff，。！？、：；…—（《「『])/gu,
    '$1$2'
  );

  return out;
}

/**
 * Convert paired corner quotes `「...」` / `『...』` back to standard Chinese curly quotes `“...”` / `‘...’`
 * when switching a draft to a curly-quote template (e.g. VMark Default or New Media).
 */
export function convertCornerQuotesToCurly(segment: string): string {
  return segment
    .replace(/「/g, '\u201c')
    .replace(/」/g, '\u201d')
    .replace(/『/g, '\u2018')
    .replace(/』/g, '\u2019');
}
