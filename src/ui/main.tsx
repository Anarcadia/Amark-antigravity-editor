import React from 'react';
import { createRoot } from 'react-dom/client';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { BootConfig, DocumentSnapshot } from '../shared/protocol.js';
import { AppRoot } from './App.js';
import './styles.css';

declare global {
  interface Window {
    __AMARK_BOOT__?: BootConfig;
  }
}

async function bootstrap(): Promise<void> {
  const mcpApp = new App({ name: 'Amark', version: '0.3.0-beta.1' }, {});

  let initialSnapshot: DocumentSnapshot | null = null;

  // Register handlers BEFORE connect() so initial tool input/result notifications are never missed.
  mcpApp.ontoolresult = (result) => {
    const sc = result.structuredContent as
      | (DocumentSnapshot & { deferredContent?: boolean })
      | undefined;
    if (sc && sc.workspace && !sc.deferredContent) {
      initialSnapshot = sc;
    }
  };

  mcpApp.onhostcontextchanged = (ctx) => {
    if (ctx.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme = ctx.theme;
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  };

  try {
    await mcpApp.connect();
    const ctx = mcpApp.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme = ctx.theme;
    }
    if (ctx?.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  } catch {
    // Allow standalone preview outside MCP host during local browser debugging
  }

  const rootEl = document.getElementById('root');
  if (!rootEl) return;

  createRoot(rootEl).render(
    <React.StrictMode>
      <AppRoot
        mcpApp={mcpApp}
        bootConfig={window.__AMARK_BOOT__ ?? {}}
        initialSnapshot={initialSnapshot}
      />
    </React.StrictMode>
  );
}

void bootstrap();
