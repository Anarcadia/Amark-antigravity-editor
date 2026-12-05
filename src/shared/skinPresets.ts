export type SkinPresetId =
  | 'meadow-inkstone'
  | 'forest-night'
  | 'morandi'
  | 'warm-parchment'
  | 'absolutely';

export type SkinPolarity = 'light' | 'dark';

export type SkinGroupId = 'inkstone' | 'parchment';

export interface SkinPresetMeta {
  id: SkinPresetId;
  polarity: SkinPolarity;
  group: SkinGroupId;
  /** Paired counterpart skin when following OS Light/Dark transitions */
  pairedId: SkinPresetId;
  /** Preview swatch: [canvasBg, accentColor] */
  swatch: readonly [string, string];
}

export const SKIN_PRESET_IDS: readonly SkinPresetId[] = [
  'meadow-inkstone',
  'forest-night',
  'morandi',
  'warm-parchment',
  'absolutely',
] as const;

export const SKIN_PRESETS: Record<SkinPresetId, SkinPresetMeta> = {
  'meadow-inkstone': {
    id: 'meadow-inkstone',
    polarity: 'light',
    group: 'inkstone',
    pairedId: 'forest-night',
    swatch: ['#FAFBF9', '#386B4B'],
  },
  'forest-night': {
    id: 'forest-night',
    polarity: 'dark',
    group: 'inkstone',
    pairedId: 'meadow-inkstone',
    swatch: ['#181B18', '#469155'],
  },
  morandi: {
    id: 'morandi',
    polarity: 'light',
    group: 'parchment',
    pairedId: 'warm-parchment',
    swatch: ['#F4F1EA', '#C86D51'],
  },
  'warm-parchment': {
    id: 'warm-parchment',
    polarity: 'dark',
    group: 'parchment',
    pairedId: 'morandi',
    swatch: ['#242320', '#D97757'],
  },
  absolutely: {
    id: 'absolutely',
    polarity: 'light',
    group: 'parchment',
    pairedId: 'warm-parchment',
    swatch: ['#FCFCFB', '#D97757'],
  },
};

export function isValidSkinPreset(value: unknown): value is SkinPresetId {
  return (
    value === 'meadow-inkstone' ||
    value === 'forest-night' ||
    value === 'morandi' ||
    value === 'warm-parchment' ||
    value === 'absolutely'
  );
}

export interface HostThemeState {
  schema?: number;
  enabled: boolean;
  mode: SkinPolarity | null;
  lightPreset: string;
  darkPreset: string;
  activePreset: string;
  updatedAt?: string;
}

export function mapHostPresetToAmarkSkin(
  rawPreset: string | null | undefined,
  polarity: SkinPolarity
): SkinPresetId | null {
  const key = String(rawPreset || '').trim().toLowerCase();
  if (!key || key === 'native' || key === 'default light' || key === 'default dark') {
    return null;
  }
  let mapped: SkinPresetId | null = null;
  if (
    key === 'meadow' ||
    key === 'meadow-inkstone' ||
    key === 'chuanban-meadow-light' ||
    key === 'qoder' ||
    key === 'qoder-light'
  ) {
    mapped = 'meadow-inkstone';
  } else if (
    key === 'morandi' ||
    key === 'chuanban-morandi-light' ||
    key === 'vintage-deep' ||
    key === 'chuanban-vintage-deep-light'
  ) {
    mapped = 'morandi';
  } else if (
    key === 'absolutely' ||
    key === 'chuanban-absolutely-light' ||
    key === 'claude-desktop-purewhite' ||
    key === 'chuanban-claude-purewhite-light'
  ) {
    mapped = 'absolutely';
  } else if (
    key === 'forest-night' ||
    key === 'chuanban-forest-night-dark' ||
    key === 'qoder-dark' ||
    key === 'onyx' ||
    key === 'chuanban-onyx-slate-dark' ||
    key === 'deep-slate'
  ) {
    mapped = 'forest-night';
  } else if (
    key === 'claude-warm' ||
    key === 'chuanban-claude-warm-dark' ||
    key === 'warm-night' ||
    key === 'warm-parchment'
  ) {
    mapped = 'warm-parchment';
  }
  if (!mapped) return null;
  return SKIN_PRESETS[mapped].polarity === polarity ? mapped : SKIN_PRESETS[mapped].pairedId;
}

/**
 * Resolve both the active polarity (`light` | `dark`) and the active skin preset.
 *
 * Fixed group pairing when `themeMode === 'system'` (or when stored polarity mismatches):
 * - Inkstone group: `meadow-inkstone` (Light) ⇄ `forest-night` (Dark)
 * - Parchment group: `morandi` (Light) ⇄ `warm-parchment` (Dark),
 *   and `absolutely` (Light) ⇄ `warm-parchment` (Dark)
 *
 * When paired with `chuanban-antigravity-theme(-patch)` v6.3.4+ (`hostThemeState` present)
 * and `themeMode === 'system'`, polarity tracks `hostThemeState.mode` in real time, and
 * when `syncHostSkin !== false`, custom host presets map directly to matching Amark skins
 * without overwriting the user's stored `skinPreset`.
 */
export function resolveActiveAppearance(
  themeMode: 'system' | 'light' | 'dark',
  skinPreset: SkinPresetId | undefined,
  systemOrHostPolarity: SkinPolarity,
  hostSync?: {
    hostThemeState?: HostThemeState | null;
    syncHostSkin?: boolean;
  }
): { effectiveTheme: SkinPolarity; effectiveSkin: SkinPresetId } {
  const preset: SkinPresetId = isValidSkinPreset(skinPreset) ? skinPreset : 'meadow-inkstone';
  const hostState =
    hostSync?.hostThemeState && hostSync.hostThemeState.enabled !== false
      ? hostSync.hostThemeState
      : null;
  const effectiveTheme: SkinPolarity =
    themeMode === 'dark'
      ? 'dark'
      : themeMode === 'light'
        ? 'light'
        : hostState?.mode === 'dark' || hostState?.mode === 'light'
          ? hostState.mode
          : systemOrHostPolarity;

  if (themeMode === 'system' && hostState && hostSync?.syncHostSkin !== false) {
    const rawHostPreset =
      String(hostState.lightPreset || '').trim().toLowerCase() === 'native'
        ? 'native'
        : effectiveTheme === 'dark'
          ? hostState.darkPreset || hostState.activePreset
          : hostState.lightPreset || hostState.activePreset;
    const mappedSkin = mapHostPresetToAmarkSkin(rawHostPreset, effectiveTheme);
    if (mappedSkin) {
      return { effectiveTheme, effectiveSkin: mappedSkin };
    }
  }

  const meta = SKIN_PRESETS[preset];
  const effectiveSkin = meta.polarity === effectiveTheme ? preset : meta.pairedId;
  return { effectiveTheme, effectiveSkin };
}

export function isHostSkinCurrentlySynced(
  themeMode: 'system' | 'light' | 'dark',
  effectiveTheme: SkinPolarity,
  hostThemeState: HostThemeState | null | undefined,
  syncHostSkin: boolean | undefined
): boolean {
  if (themeMode !== 'system' || syncHostSkin === false) return false;
  if (!hostThemeState || hostThemeState.enabled === false) return false;
  const rawHostPreset =
    String(hostThemeState.lightPreset || '').trim().toLowerCase() === 'native'
      ? 'native'
      : effectiveTheme === 'dark'
        ? hostThemeState.darkPreset || hostThemeState.activePreset
        : hostThemeState.lightPreset || hostThemeState.activePreset;
  return mapHostPresetToAmarkSkin(rawHostPreset, effectiveTheme) !== null;
}

/**
 * Resolve which skinPreset should be persisted when the user clicks the top-level
 * Light / Dark segmented button, preserving the active skin family.
 */
export function resolvePresetForPolaritySwitch(
  currentPreset: SkinPresetId | undefined,
  targetPolarity: SkinPolarity
): SkinPresetId {
  const preset: SkinPresetId = isValidSkinPreset(currentPreset) ? currentPreset : 'meadow-inkstone';
  const meta = SKIN_PRESETS[preset];
  if (meta.polarity === targetPolarity) {
    return preset;
  }
  return meta.pairedId;
}

/**
 * Given the currently effective skin in `system` follow mode, return its opposite-polarity
 * paired partner so the UI can mark which skin will activate when OS day/night flips.
 */
export function resolvePairedCounterpart(
  storedPreset: SkinPresetId | undefined,
  effectiveSkin: SkinPresetId
): SkinPresetId {
  const preset: SkinPresetId = isValidSkinPreset(storedPreset) ? storedPreset : 'meadow-inkstone';
  if (preset !== effectiveSkin && SKIN_PRESETS[preset].polarity !== SKIN_PRESETS[effectiveSkin].polarity) {
    return preset;
  }
  return SKIN_PRESETS[effectiveSkin].pairedId;
}
