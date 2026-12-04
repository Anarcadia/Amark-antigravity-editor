// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../src/ui/i18n.js';
import { TopToolbar } from '../src/ui/components/TopToolbar.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('TopToolbar copy path & copy filename buttons', () => {
  let hostEl: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    root = createRoot(hostEl);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    hostEl.remove();
    vi.restoreAllMocks();
  });

  function renderToolbar(opts: {
    title: string;
    filePath: string | null;
    locale?: 'zh-CN' | 'en' | 'ja';
  }) {
    act(() => {
      root.render(
        React.createElement(I18nProvider, {
          locale: opts.locale ?? 'zh-CN',
          children: React.createElement(TopToolbar, {
            title: opts.title,
            filePath: opts.filePath,
            revision: 'rev-1',
            dirty: false,
            saving: false,
            mode: 'wysiwyg',
            transportKind: 'ws',
            canRollbackCjk: false,
            settingsOpen: false,
            onToggleSettings: vi.fn(),
            onModeChange: vi.fn(),
            onOptimizeCjk: vi.fn(),
            onRollbackCjk: vi.fn(),
            onRequestRefinedDocument: vi.fn(),
            onBackToWorkspace: vi.fn(),
            onSaveCopy: vi.fn(),
          }),
        })
      );
    });
  }

  it('copies the exact absolute path and basename filename for both macOS and Windows paths', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const macPath = '/Users/demo/Documents/Workspace/logs/2026-03-01.md';
    renderToolbar({ title: '2026-03-01.md', filePath: macPath });

    const copyPathBtn = hostEl.querySelector(
      '[data-copy-action="path"]'
    ) as HTMLButtonElement;
    const copyNameBtn = hostEl.querySelector(
      '[data-copy-action="filename"]'
    ) as HTMLButtonElement;

    expect(copyPathBtn).toBeTruthy();
    expect(copyNameBtn).toBeTruthy();
    expect(copyPathBtn.disabled).toBe(false);
    expect(copyNameBtn.disabled).toBe(false);

    await act(async () => {
      copyPathBtn.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenLastCalledWith(macPath);
    expect(copyPathBtn.classList.contains('is-copied')).toBe(true);
    expect(copyPathBtn.textContent).toContain('已复制');

    await act(async () => {
      copyNameBtn.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenLastCalledWith('2026-03-01.md');
    expect(copyNameBtn.classList.contains('is-copied')).toBe(true);
    expect(copyPathBtn.classList.contains('is-copied')).toBe(false);

    // Windows absolute path with backslashes: absolute path stays exact, filename extracts basename cleanly
    const winPath = 'C:\\Users\\bao\\Documents\\Notes\\daily-note.md';
    renderToolbar({ title: 'daily-note.md', filePath: winPath });

    await act(async () => {
      copyPathBtn.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenLastCalledWith(winPath);

    await act(async () => {
      copyNameBtn.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenLastCalledWith('daily-note.md');
  });

  it('disables copy path on virtual buffers without filePath while keeping copy filename working with execCommand fallback', async () => {
    // Simulate sandboxed iframe where navigator.clipboard rejects
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('NotAllowedError')) },
    });
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand,
    });

    renderToolbar({ title: 'virtual-draft.md', filePath: null });

    const copyPathBtn = hostEl.querySelector(
      '[data-copy-action="path"]'
    ) as HTMLButtonElement;
    const copyNameBtn = hostEl.querySelector(
      '[data-copy-action="filename"]'
    ) as HTMLButtonElement;

    expect(copyPathBtn.disabled).toBe(true);
    expect(copyNameBtn.disabled).toBe(false);

    await act(async () => {
      copyNameBtn.click();
      await Promise.resolve();
    });
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(copyNameBtn.classList.contains('is-copied')).toBe(true);
  });
});
