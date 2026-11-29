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
  ['😳', '(⁄ ⁄•⁄ω⁄•⁄ ⁄)'],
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

function pickCollisionFreePuaPair(sourceText: string): { open: string; close: string } {
  for (let code = 0xe000; code <= 0xe0df; code += 2) {
    const open = String.fromCodePoint(code);
    const close = String.fromCodePoint(code + 1);
    if (!sourceText.includes(open) && !sourceText.includes(close)) {
      return { open, close };
    }
  }
  return { open: '\uE0FE', close: '\uE0FF' };
}

function encodePuaIndex(idx: number, open: string, close: string): string {
  const hex = idx.toString(16);
  let out = open;
  for (let i = 0; i < hex.length; i++) {
    out += String.fromCodePoint(0xe100 + parseInt(hex[i], 16));
  }
  return out + close;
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
 * and strip Variation Selector-16 (\uFE0F) & orphaned keycap marks (\u20E3) so glyphs stay monochrome.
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

  // Strip Variation Selector-16 (\uFE0F), ZWJ (\u200D), and orphaned Combining Keycap (\u20E3)
  out = out.replace(/[\uFE0F\u200D\u20E3]/g, '');

  // Convert any remaining unmapped astral color sticker emoji into clean Japanese star symbol ☆
  out = out.replace(ASTRAL_COLOR_EMOJI_RE, '☆');

  return out;
}

export interface ProtectedTokenVault {
  text: string;
  restore: (formatted: string) => string;
}

export interface LightNovelVaultSession {
  openSentinel: string;
  shield: (segment: string) => string;
  restore: (formattedDocument: string) => string;
}

/**
 * Create a document-wide PUA token vault using dynamically chosen collision-free PUA delimiters
 * so even documents already containing `\uE000` never suffer sentinel collision.
 */
export function createLightNovelVaultSession(sourceDocument = ''): LightNovelVaultSession {
  const { open, close } = pickCollisionFreePuaPair(sourceDocument);
  const vault: string[] = [];
  const stash = (match: string): string => {
    const idx = vault.length;
    vault.push(match);
    return encodePuaIndex(idx, open, close);
  };
  const restoreRe = new RegExp(`${open}([\\uE100-\\uE10F]+)${close}`, 'g');

  return {
    openSentinel: open,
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
      formattedDocument.replace(restoreRe, (whole, encoded: string) => {
        const idx = decodePuaIndex(encoded);
        return idx >= 0 && idx < vault.length ? vault[idx] : whole;
      }),
  };
}

/**
 * Convenience single-string wrapper over `createLightNovelVaultSession`.
 */
export function shieldLightNovelTokens(input: string): ProtectedTokenVault {
  const session = createLightNovelVaultSession(input);
  return {
    text: session.shield(input),
    restore: session.restore,
  };
}

const LIGHT_NOVEL_INTERIOR_HINT_RE =
  /[\u4e00-\u9fff\u3040-\u30ff。，、！？…—～·♡♥■□◆◇★☆♪♫†✿✓✕〇\uE000-\uE0FF]/u;

const JAPANESE_KANA_RE = /[\u3040-\u309f\u30a0-\u30ff]/u;

/**
 * Stack-paired single-line corner-quote nesting (`「outer「inner」outer」` -> `「outer『inner』outer」`).
 * Only converts inner pairs that are strictly enclosed inside a CLOSED outer `「...」` on the same line,
 * so an unclosed `「` on one line NEVER corrupts subsequent lines or sibling quotes!
 */
function normalizeNestedCornerQuotesInLine(line: string): string {
  const chars = Array.from(line);
  const openStack: number[] = [];
  const pairs: Array<{ open: number; close: number }> = [];

  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '「') {
      openStack.push(i);
    } else if (chars[i] === '」' && openStack.length > 0) {
      const openIdx = openStack.pop()!;
      pairs.push({ open: openIdx, close: i });
    }
  }

  for (const p of pairs) {
    const enclosedByClosedOuter = pairs.some(
      (outer) => outer.open < p.open && outer.close > p.close
    );
    if (enclosedByClosedOuter) {
      chars[p.open] = '『';
      chars[p.close] = '』';
    }
  }
  return chars.join('');
}

/**
 * Strip physical spaces injected around `——` em-dashes on the same line.
 */
export function stripHardEmdashSpacing(segment: string): string {
  return segment.replace(/([^\s])[ \t]*——[ \t]*([^\s])/gu, '$1——$2');
}

/**
 * Finalize light-novel corner quote pairing (including standalone `“……”` / `"。。。"` lines,
 * single-line balanced nested `「...『...』...」`, and stripping spaces around corner brackets & `——`).
 */
export function finalizeLightNovelSegment(segment: string): string {
  let out = stripHardEmdashSpacing(segment);

  // Convert remaining paired Chinese curly quotes ONLY when interior or line carries CJK/LN context
  // (preserving pure English `She whispered, “Good morning.”`!)
  out = out.replace(/\u201c([^\u201d\r\n]*)\u201d/g, (whole, inner: string, offset: number) => {
    const neighborSlice = out.slice(Math.max(0, offset - 2), Math.min(out.length, offset + whole.length + 2));
    return LIGHT_NOVEL_INTERIOR_HINT_RE.test(inner) || LIGHT_NOVEL_INTERIOR_HINT_RE.test(neighborSlice)
      ? `「${inner}」`
      : whole;
  });
  out = out.replace(/\u2018([^\u2019\r\n]*)\u2019/g, (whole, inner: string, offset: number) => {
    const neighborSlice = out.slice(Math.max(0, offset - 2), Math.min(out.length, offset + whole.length + 2));
    return LIGHT_NOVEL_INTERIOR_HINT_RE.test(inner) || LIGHT_NOVEL_INTERIOR_HINT_RE.test(neighborSlice)
      ? `『${inner}』`
      : whole;
  });

  // Convert paired straight quotes whose interior clearly carries CJK punctuation, LN symbols, or shielded `。。。`/kaomoji
  out = out.replace(/"([^"\r\n]+)"/g, (whole, inner: string) =>
    LIGHT_NOVEL_INTERIOR_HINT_RE.test(inner) ? `「${inner}」` : whole
  );
  out = out.replace(
    /(^|[\s「（《【，。！？：；])'([^'\r\n]+)'(?=$|[\s」）》】，。！？：；])/gm,
    (whole, lead: string, inner: string) =>
      LIGHT_NOVEL_INTERIOR_HINT_RE.test(inner) ? `${lead}『${inner}』` : whole
  );

  // Normalize nested `「outer「inner」outer」` -> `「outer『inner』outer」` strictly per single `\n` line
  out = out
    .split('\n')
    .map((line) => normalizeNestedCornerQuotesInLine(line))
    .join('\n');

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
 * when switching a Chinese draft to a curly-quote template.
 * When `preserveJapaneseKana` is true (`vmark-default`), Japanese Hiragana/Katakana quotes like `の「かぎかっこ」` stay intact.
 */
export function convertCornerQuotesToCurly(
  segment: string,
  opts?: { preserveJapaneseKana?: boolean }
): string {
  if (!opts?.preserveJapaneseKana) {
    return segment
      .replace(/「/g, '\u201c')
      .replace(/」/g, '\u201d')
      .replace(/『/g, '\u2018')
      .replace(/』/g, '\u2019');
  }

  let out = segment.replace(/『([^』\r\n]*)』/g, (whole, inner: string, offset: number) => {
    const ctx = segment.slice(Math.max(0, offset - 2), Math.min(segment.length, offset + whole.length + 2));
    if (JAPANESE_KANA_RE.test(inner) || JAPANESE_KANA_RE.test(ctx)) {
      return whole;
    }
    return `\u2018${inner}\u2019`;
  });

  out = out.replace(/「([^」\r\n]*)」/g, (whole, inner: string, offset: number) => {
    const ctx = out.slice(Math.max(0, offset - 2), Math.min(out.length, offset + whole.length + 2));
    if (JAPANESE_KANA_RE.test(inner) || JAPANESE_KANA_RE.test(ctx)) {
      return whole;
    }
    return `\u201c${inner}\u201d`;
  });

  return out;
}
