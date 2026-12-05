// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentStore } from '../src/server/documentStore.js';
import {
  DEFAULT_AMARK_SETTINGS,
  SKIN_PRESET_IDS,
  SKIN_PRESETS,
  isValidSkinPreset,
  isHostSkinCurrentlySynced,
  mapHostPresetToAmarkSkin,
  resolveActiveAppearance,
  resolvePairedCounterpart,
  resolvePresetForPolaritySwitch,
  type AmarkSettings,
} from '../src/shared/protocol.js';
import { I18nProvider } from '../src/ui/i18n.js';
import { SettingsPanel } from '../src/ui/components/SettingsPanel.js';
import {
  __resetMermaidRuntimeForTests,
  getActiveDocumentSkin,
  renderMermaidDiagram,
} from '../src/ui/utils/mermaidRuntime.js';

describe('Built-in 5 Chuanban Antigravity Skins & Paired System Follow', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  afterEach(() => {
    delete (globalThis as unknown as { mermaid?: unknown }).mermaid;
    __resetMermaidRuntimeForTests();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-skin');
  });

  it('validates all 5 built-in skin IDs and resolves fixed group pairing across day/night transitions', () => {
    expect(SKIN_PRESET_IDS).toEqual([
      'meadow-inkstone',
      'forest-night',
      'morandi',
      'warm-parchment',
      'absolutely',
    ]);
    for (const id of SKIN_PRESET_IDS) {
      expect(isValidSkinPreset(id)).toBe(true);
    }
    expect(isValidSkinPreset('unknown-skin')).toBe(false);

    // Pair #1: Meadow Inkstone (Light) <-> Forest Night (Dark)
    expect(resolveActiveAppearance('system', 'meadow-inkstone', 'light')).toEqual({
      effectiveTheme: 'light',
      effectiveSkin: 'meadow-inkstone',
    });
    expect(resolveActiveAppearance('system', 'meadow-inkstone', 'dark')).toEqual({
      effectiveTheme: 'dark',
      effectiveSkin: 'forest-night',
    });
    expect(resolveActiveAppearance('system', 'forest-night', 'light')).toEqual({
      effectiveTheme: 'light',
      effectiveSkin: 'meadow-inkstone',
    });

    // Pair #2: Morandi Mineral (Light) <-> Warm Parchment Night (Dark)
    expect(resolveActiveAppearance('system', 'morandi', 'light')).toEqual({
      effectiveTheme: 'light',
      effectiveSkin: 'morandi',
    });
    expect(resolveActiveAppearance('system', 'morandi', 'dark')).toEqual({
      effectiveTheme: 'dark',
      effectiveSkin: 'warm-parchment',
    });
    expect(resolveActiveAppearance('system', 'warm-parchment', 'light')).toEqual({
      effectiveTheme: 'light',
      effectiveSkin: 'morandi',
    });
    expect(resolveActiveAppearance('system', 'warm-parchment', 'dark')).toEqual({
      effectiveTheme: 'dark',
      effectiveSkin: 'warm-parchment',
    });

    // Warm Parchment Light (Absolutely!) pairs with Warm Parchment Night in dark mode and returns to Absolutely! in light mode
    expect(resolveActiveAppearance('system', 'absolutely', 'light')).toEqual({
      effectiveTheme: 'light',
      effectiveSkin: 'absolutely',
    });
    expect(resolveActiveAppearance('system', 'absolutely', 'dark')).toEqual({
      effectiveTheme: 'dark',
      effectiveSkin: 'warm-parchment',
    });
    expect(resolvePairedCounterpart('absolutely', 'warm-parchment')).toBe('absolutely');
    expect(resolvePairedCounterpart('morandi', 'morandi')).toBe('warm-parchment');

    // Segmented Light / Dark switch preserves active skin group
    expect(resolvePresetForPolaritySwitch('morandi', 'dark')).toBe('warm-parchment');
    expect(resolvePresetForPolaritySwitch('warm-parchment', 'light')).toBe('morandi');
    expect(resolvePresetForPolaritySwitch('absolutely', 'light')).toBe('absolutely');
    expect(resolvePresetForPolaritySwitch('absolutely', 'dark')).toBe('warm-parchment');
    expect(resolvePresetForPolaritySwitch('forest-night', 'light')).toBe('meadow-inkstone');
  });

  it('persists all 5 skinPresets in DocumentStore and rejects invalid values', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-skin-store-'));
    const wsDir = path.join(tmpDir, 'ws');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    try {
      const store = new DocumentStore({ dataDir, workspaceDir: wsDir });
      for (const preset of SKIN_PRESET_IDS) {
        const snap = store.updateSettings({
          themeMode: SKIN_PRESETS[preset].polarity,
          skinPreset: preset,
        });
        expect(snap.settings.skinPreset).toBe(preset);
        expect(snap.settings.themeMode).toBe(SKIN_PRESETS[preset].polarity);
      }

      // Reload from disk to verify persistence
      const reloaded = new DocumentStore({ dataDir, workspaceDir: wsDir });
      expect(reloaded.getSnapshot().settings.skinPreset).toBe('absolutely');

      // Invalid skinPreset is ignored cleanly
      const afterInvalid = reloaded.updateSettings({
        skinPreset: 'not-a-valid-skin' as unknown as AmarkSettings['skinPreset'],
      });
      expect(afterInvalid.settings.skinPreset).toBe('absolutely');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('renders all 5 clickable skin cards with swatches and paired badge in SettingsPanel', async () => {
    const onUpdateSettings = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      const settings: AmarkSettings = {
        ...DEFAULT_AMARK_SETTINGS,
        locale: 'zh-CN',
        themeMode: 'system',
        skinPreset: 'morandi',
      };

      await act(async () => {
        root.render(
          React.createElement(I18nProvider, {
            locale: 'zh-CN',
            children: React.createElement(SettingsPanel, {
              settings,
              effectiveTheme: 'light',
              effectiveSkin: 'morandi',
              workspaceRoot: '/workspace',
              transportKind: 'ws',
              onClose: () => {},
              onUpdateSettings,
              onPluginUpdate: () => {},
            }),
          })
        );
      });

      // Expand the Appearance & Built-in Skins accordion
      const heads = Array.from(container.querySelectorAll('.vmark-settings-accordion-head'));
      const skinHead = heads[heads.length - 1] as HTMLButtonElement;
      expect(skinHead.textContent).toContain('MO 莫兰迪矿物');

      await act(async () => {
        skinHead.click();
      });

      const skinButtons = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.vmark-skin-grid .vmark-skin-option')
      );
      expect(skinButtons).toHaveLength(5);
      expect(skinButtons.every((b) => !b.disabled)).toBe(true);

      const morandiBtn = container.querySelector<HTMLButtonElement>('[data-skin-option="morandi"]')!;
      const warmDarkBtn = container.querySelector<HTMLButtonElement>(
        '[data-skin-option="warm-parchment"]'
      )!;
      const absolutelyBtn = container.querySelector<HTMLButtonElement>(
        '[data-skin-option="absolutely"]'
      )!;

      expect(morandiBtn.classList.contains('is-selected')).toBe(true);
      expect(morandiBtn.textContent).toContain('自动生效');
      expect(warmDarkBtn.classList.contains('is-paired')).toBe(true);
      expect(warmDarkBtn.textContent).toContain('配对待命');

      // Clicking same-polarity Absolutely! while in system mode keeps system follow active
      await act(async () => {
        absolutelyBtn.click();
      });
      expect(onUpdateSettings).toHaveBeenLastCalledWith({
        themeMode: 'system',
        skinPreset: 'absolutely',
      });

      // Clicking opposite-polarity Warm Parchment Night locks dark mode immediately for preview
      await act(async () => {
        warmDarkBtn.click();
      });
      expect(onUpdateSettings).toHaveBeenLastCalledWith({
        themeMode: 'dark',
        skinPreset: 'warm-parchment',
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('re-configures Mermaid themeVariables when switching across Morandi and Warm Parchment skins', async () => {
    const initCalls: Array<Record<string, unknown>> = [];
    (globalThis as unknown as { mermaid: unknown }).mermaid = {
      initialize: (cfg: Record<string, unknown>) => {
        initCalls.push(cfg);
      },
      render: async (id: string) => ({
        svg: `<svg id="${id}"><g class="node"><rect/></g></svg>`,
      }),
    };

    document.documentElement.setAttribute('data-theme', 'light');
    document.documentElement.setAttribute('data-skin', 'morandi');
    expect(getActiveDocumentSkin()).toBe('morandi');

    const r1 = await renderMermaidDiagram('flowchart LR\n  A-->B', getActiveDocumentSkin());
    expect(r1.ok).toBe(true);
    expect(
      (initCalls[initCalls.length - 1]?.themeVariables as Record<string, unknown>)?.primaryBorderColor
    ).toBe('#3f6e7a');

    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.setAttribute('data-skin', 'warm-parchment');
    expect(getActiveDocumentSkin()).toBe('warm-parchment');

    const r2 = await renderMermaidDiagram('flowchart LR\n  A-->B', getActiveDocumentSkin());
    expect(r2.ok).toBe(true);
    expect(
      (initCalls[initCalls.length - 1]?.themeVariables as Record<string, unknown>)?.primaryBorderColor
    ).toBe('#d97757');
  });

  it('aligns live Antigravity theme hostThemeState presets (including onyx -> forest-night) without mutating stored skinPreset', () => {
    expect(mapHostPresetToAmarkSkin('meadow', 'light')).toBe('meadow-inkstone');
    expect(mapHostPresetToAmarkSkin('morandi', 'light')).toBe('morandi');
    expect(mapHostPresetToAmarkSkin('absolutely', 'light')).toBe('absolutely');
    expect(mapHostPresetToAmarkSkin('claude-desktop-purewhite', 'light')).toBe('absolutely');
    expect(mapHostPresetToAmarkSkin('vintage-deep', 'light')).toBe('morandi');
    expect(mapHostPresetToAmarkSkin('forest-night', 'dark')).toBe('forest-night');
    expect(mapHostPresetToAmarkSkin('onyx', 'dark')).toBe('forest-night');
    expect(mapHostPresetToAmarkSkin('claude-warm', 'dark')).toBe('warm-parchment');
    expect(mapHostPresetToAmarkSkin('native', 'light')).toBeNull();

    // Live host state overrides OS polarity & maps Morandi Light / Onyx Dark / Claude Warm Dark
    expect(
      resolveActiveAppearance('system', 'meadow-inkstone', 'light', {
        hostThemeState: {
          schema: 1,
          enabled: true,
          mode: 'dark',
          lightPreset: 'morandi',
          darkPreset: 'onyx',
          activePreset: 'onyx',
        },
        syncHostSkin: true,
      })
    ).toEqual({ effectiveTheme: 'dark', effectiveSkin: 'forest-night' });

    expect(
      resolveActiveAppearance('system', 'meadow-inkstone', 'light', {
        hostThemeState: {
          schema: 1,
          enabled: true,
          mode: 'dark',
          lightPreset: 'morandi',
          darkPreset: 'claude-warm',
          activePreset: 'claude-warm',
        },
        syncHostSkin: true,
      })
    ).toEqual({ effectiveTheme: 'dark', effectiveSkin: 'warm-parchment' });

    // Host `native` preserves polarity tracking but falls back to user's own skin family
    expect(
      resolveActiveAppearance('system', 'morandi', 'light', {
        hostThemeState: {
          schema: 1,
          enabled: true,
          mode: 'dark',
          lightPreset: 'native',
          darkPreset: 'onyx',
          activePreset: 'native',
        },
        syncHostSkin: true,
      })
    ).toEqual({ effectiveTheme: 'dark', effectiveSkin: 'warm-parchment' });

    // Opt-out (`syncHostSkin: false`) tracks polarity but preserves user's manual skin
    const hostMorandi = {
      schema: 1,
      enabled: true,
      mode: 'light' as const,
      lightPreset: 'morandi',
      darkPreset: 'claude-warm',
      activePreset: 'morandi',
    };
    expect(isHostSkinCurrentlySynced('system', 'light', hostMorandi, true)).toBe(true);
    expect(isHostSkinCurrentlySynced('system', 'light', hostMorandi, false)).toBe(false);
    expect(
      resolveActiveAppearance('system', 'meadow-inkstone', 'dark', {
        hostThemeState: hostMorandi,
        syncHostSkin: false,
      })
    ).toEqual({ effectiveTheme: 'light', effectiveSkin: 'meadow-inkstone' });
  });

  it('reads live PID-verified _host_theme_state.json in DocumentStore and rejects dead PIDs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amark-host-theme-'));
    const wsDir = path.join(tmpDir, 'ws');
    const dataDir = path.join(tmpDir, 'data');
    const themePatchDir = path.join(tmpDir, 'theme-patch');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'focus'), { recursive: true });
    fs.mkdirSync(path.join(themePatchDir, 'core'), { recursive: true });
    fs.writeFileSync(path.join(themePatchDir, 'core', 'daemon.mjs'), '// mock', 'utf8');

    try {
      const store = new DocumentStore({ dataDir, workspaceDir: wsDir, themePatchDir });
      try {
        expect(store.readHostThemeState()).toBeNull();

        const stateFile = path.join(dataDir, 'focus', '_host_theme_state.json');
        fs.writeFileSync(
          stateFile,
          JSON.stringify({
            schema: 1,
            pid: process.pid,
            enabled: true,
            mode: 'dark',
            lightPreset: 'morandi',
            darkPreset: 'claude-warm',
            activePreset: 'claude-warm',
            updatedAt: new Date().toISOString(),
          }),
          'utf8'
        );
        const liveSnap = store.getSnapshot();
        expect(liveSnap.hostThemeState?.mode).toBe('dark');
        expect(liveSnap.hostThemeState?.activePreset).toBe('claude-warm');

        // Persist syncHostSkin toggle
        const toggled = store.updateSettings({ syncHostSkin: false });
        expect(toggled.settings.syncHostSkin).toBe(false);

        // Dead PID must be ignored cleanly
        fs.writeFileSync(
          stateFile,
          JSON.stringify({
            schema: 1,
            pid: 99999999,
            enabled: true,
            mode: 'dark',
            lightPreset: 'morandi',
            darkPreset: 'onyx',
            activePreset: 'onyx',
          }),
          'utf8'
        );
        expect(store.readHostThemeState()).toBeNull();
      } finally {
        store.closeWatchers();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
