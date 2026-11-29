import type { LocaleId, ReformatPresetId } from '../protocol.js';
import { ZH_CN_MESSAGES, type AmarkMessages } from './zh-CN.js';
import { EN_MESSAGES } from './en.js';
import { JA_MESSAGES } from './ja.js';

export type { AmarkMessages } from './zh-CN.js';

export const REFORMAT_PRESET_IDS: ReadonlyArray<ReformatPresetId> = [
  'unicode-plain',
  'markdown-repair',
  'obsidian-syntax',
];

export interface ReformatPresetEntry {
  id: ReformatPresetId;
  name: string;
  desc: string;
  prompt: string;
}

export function getReformatPresetList(locale?: LocaleId | string | null): ReadonlyArray<ReformatPresetEntry> {
  const rp = getMessages(locale).floatingAi.reformatPresets;
  return [
    { id: 'unicode-plain', ...rp.unicodePlain },
    { id: 'markdown-repair', ...rp.markdownRepair },
    { id: 'obsidian-syntax', ...rp.obsidianSyntax },
  ];
}

export function getReformatPreset(
  locale?: LocaleId | string | null,
  presetId?: ReformatPresetId | string | null
): ReformatPresetEntry {
  const list = getReformatPresetList(locale);
  return list.find((item) => item.id === presetId) ?? list[0];
}

export interface LocaleOptionMeta {
  id: LocaleId;
  nativeLabel: string;
  englishLabel: string;
  implemented: boolean;
}

export const LOCALE_OPTIONS: ReadonlyArray<LocaleOptionMeta> = [
  { id: 'zh-CN', nativeLabel: '简体中文', englishLabel: 'Chinese (Simplified)', implemented: true },
  { id: 'en', nativeLabel: 'English', englishLabel: 'English', implemented: true },
  { id: 'ja', nativeLabel: '日本語', englishLabel: 'Japanese', implemented: true },
  { id: 'ko', nativeLabel: '한국어', englishLabel: 'Korean', implemented: false },
];

export function resolveEffectiveLocale(locale?: LocaleId | string | null): 'zh-CN' | 'en' | 'ja' {
  if (locale === 'en') return 'en';
  if (locale === 'ja') return 'ja';
  // Default to 'zh-CN'; reserved 'ko' gracefully falls back to 'zh-CN' until Phase 3
  return 'zh-CN';
}

export function getMessages(locale?: LocaleId | string | null): AmarkMessages {
  const eff = resolveEffectiveLocale(locale);
  if (eff === 'en') return EN_MESSAGES;
  if (eff === 'ja') return JA_MESSAGES;
  return ZH_CN_MESSAGES;
}

/**
 * Lightweight zero-dependency `{placeholder}` formatter.
 */
export function formatMsg(
  template: string,
  vars?: Record<string, string | number | undefined | null>
): string {
  if (!vars) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
    const val = vars[key];
    return val === undefined || val === null ? '' : String(val);
  });
}
