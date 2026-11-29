import React from 'react';
import { createRoot } from 'react-dom/client';
import { App, applyDocumentTheme } from '@modelcontextprotocol/ext-apps';
import type { BootConfig, DocumentSnapshot, HostFileDescriptor } from '../shared/protocol.js';
import { AMARK_VERSION } from '../shared/version.js';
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
  const mcpApp = new App({ name: 'Amark', version: AMARK_VERSION }, {});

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

  const resolveBootTheme = (): 'light' | 'dark' => {
    const mode = initialSnapshot?.settings?.themeMode ?? 'system';
    if (mode === 'dark') return 'dark';
    if (mode === 'light') return 'light';
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
    return 'light';
  };

  try {
    await mcpApp.connect();
  } catch {
    // Allow standalone preview outside MCP host during local browser debugging
  }

  const bootTheme = resolveBootTheme();
  applyDocumentTheme(bootTheme);
  document.documentElement.dataset.theme = bootTheme;
  document.documentElement.classList.toggle('dark', bootTheme === 'dark');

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
