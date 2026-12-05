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

/**
 * Resolve both the active polarity (`light` | `dark`) and the active skin preset.
 *
 * Fixed group pairing when `themeMode === 'system'` (or when stored polarity mismatches):
 * - Inkstone group: `meadow-inkstone` (Light) ⇄ `forest-night` (Dark)
 * - Parchment group: `morandi` (Light) ⇄ `warm-parchment` (Dark),
 *   and `absolutely` (Light) ⇄ `warm-parchment` (Dark)
 */
export function resolveActiveAppearance(
  themeMode: 'system' | 'light' | 'dark',
  skinPreset: SkinPresetId | undefined,
  systemOrHostPolarity: SkinPolarity
): { effectiveTheme: SkinPolarity; effectiveSkin: SkinPresetId } {
  const preset: SkinPresetId = isValidSkinPreset(skinPreset) ? skinPreset : 'meadow-inkstone';
  const effectiveTheme: SkinPolarity =
    themeMode === 'dark' ? 'dark' : themeMode === 'light' ? 'light' : systemOrHostPolarity;
  const meta = SKIN_PRESETS[preset];
  const effectiveSkin = meta.polarity === effectiveTheme ? preset : meta.pairedId;
  return { effectiveTheme, effectiveSkin };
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
