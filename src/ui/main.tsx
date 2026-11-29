import React from 'react';
import { createRoot } from 'react-dom/client';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { BootConfig, DocumentSnapshot, HostFileDescriptor } from '../shared/protocol.js';
import { AppRoot } from './App.js';
import './styles.css';

declare global {
  interface Window {
    __AMARK_BOOT__?: BootConfig;
  }
}

function extractHostFile(obj: unknown): HostFileDescriptor | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  const candidate = (rec.file ?? rec.hostFile) as Record<string, unknown> | undefined;
  if (
    candidate &&
    typeof candidate.resourceUri === 'string' &&
    candidate.resourceUri.trim() &&
    typeof candidate.name === 'string'
  ) {
    return {
      name: candidate.name,
      resourceUri: candidate.resourceUri.trim(),
    };
  }
  return null;
}

async function bootstrap(): Promise<void> {
  const mcpApp = new App({ name: 'Amark', version: '0.3.0-beta.2' }, {});

  let initialSnapshot: DocumentSnapshot | null = null;
  let initialHostFile: HostFileDescriptor | null = null;

  // Register handlers BEFORE connect() so initial tool input/result notifications are never missed.
  mcpApp.ontoolinput = (params) => {
    const hf = extractHostFile(params.arguments);
    if (hf) {
      initialHostFile = hf;
    }
  };

  mcpApp.ontoolresult = (result) => {
    const sc = result.structuredContent as
      | (DocumentSnapshot & { deferredContent?: boolean; hostFile?: HostFileDescriptor | null })
      | undefined;
    const hf = extractHostFile(sc);
    if (hf) {
      initialHostFile = hf;
    }
    if (sc && sc.workspace && !sc.deferredContent && !hf) {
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
        initialHostFile={initialHostFile}
      />
    </React.StrictMode>
  );
}

void bootstrap();
