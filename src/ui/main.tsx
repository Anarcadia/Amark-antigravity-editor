import React from 'react';
import { createRoot } from 'react-dom/client';
import { App, applyDocumentTheme, applyHostFonts } from '@modelcontextprotocol/ext-apps';
import { resolveActiveAppearance, type BootConfig } from '../shared/protocol.js';
import { detectWindowsClient } from '../shared/displayPaths.js';
import { AMARK_VERSION } from '../shared/version.js';
import { createBootstrapBridge, type HostAppEventTarget } from './bootstrapBridge.js';
import { createHostConnector } from './hostConnector.js';
import { AppRoot } from './App.js';
import { CursorTooltipHost } from './components/CursorTooltipHost.js';
import './styles.css';

declare global {
  interface Window {
    __AMARK_BOOT__?: BootConfig;
  }
}

async function bootstrap(): Promise<void> {
  const mcpApp = new App({ name: 'Amark', version: AMARK_VERSION }, {});
  const bootstrapBridge = createBootstrapBridge();

  // Attach shared reactive bridge BEFORE connect() so one-shot `tool-input` / `tool-result`
  // notifications are captured regardless of whether they arrive before or after React mounts `useEffect`.
  bootstrapBridge.attach(mcpApp as unknown as HostAppEventTarget);

  // Use bounded cold-start handshake timeout (2.2s) instead of the SDK's 60s default.
  // If the host iframe bridge misses the initial `ui/initialize` on cold renderer launch,
  // mount React immediately via local WS (`window.__AMARK_BOOT__`) and recover host bridge in background.
  const hostConnector = createHostConnector(mcpApp);
  await hostConnector.connectInitial();

  const bootState = bootstrapBridge.getState();
  const bootCfg = window.__AMARK_BOOT__ ?? {};
  const hostCtx = mcpApp.getHostContext();
  if (hostCtx?.styles?.css?.fonts) {
    applyHostFonts(hostCtx.styles.css.fonts);
  }
  const hostTheme =
    hostCtx?.theme === 'dark' || hostCtx?.theme === 'light' ? hostCtx.theme : null;
  const fallbackPolarity: 'light' | 'dark' =
    hostTheme ??
    (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light');
  const bootHostThemeState =
    bootState.latestToolSnapshot?.hostThemeState ?? bootCfg.hostThemeState ?? null;
  const { effectiveTheme: bootTheme, effectiveSkin: bootSkin } = resolveActiveAppearance(
    bootState.latestToolSnapshot?.settings?.themeMode ?? 'system',
    bootState.latestToolSnapshot?.settings?.skinPreset,
    fallbackPolarity,
    {
      hostThemeState: bootHostThemeState,
      syncHostSkin: bootState.latestToolSnapshot?.settings?.syncHostSkin,
    }
  );
  const hostFontSans = String(hostCtx?.styles?.variables?.['--font-sans'] ?? '');
  const bootChuanbanTheme = Boolean(
    bootCfg.chuanbanThemeActive ??
      bootState.latestToolSnapshot?.chuanbanThemeActive ??
      /Sarasa|AgSarasaUI|Anthropic/i.test(hostFontSans)
  );

  applyDocumentTheme(bootTheme);
  document.documentElement.dataset.theme = bootTheme;
  document.documentElement.dataset.skin = bootSkin;
  document.documentElement.dataset.clientOs = detectWindowsClient() ? 'win32' : 'darwin';
  document.documentElement.dataset.chuanbanTheme = bootChuanbanTheme ? 'on' : 'off';
  document.documentElement.classList.toggle('dark', bootTheme === 'dark');

  const rootEl = document.getElementById('root');
  if (!rootEl) return;

  createRoot(rootEl).render(
    <React.StrictMode>
      <AppRoot
        mcpApp={mcpApp}
        bootConfig={bootCfg}
        bootstrapBridge={bootstrapBridge}
        hostConnector={hostConnector}
        initialSnapshot={bootState.latestToolSnapshot}
        initialHostFile={bootState.pendingHostFile?.file ?? null}
      />
      <CursorTooltipHost />
    </React.StrictMode>
  );
}

void bootstrap();
