// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../src/ui/i18n.js';
import {
  StartConversationModal,
  type StartConversationTarget,
} from '../src/ui/components/StartConversationModal.js';
import type { SelectionInfo } from '../src/shared/protocol.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('StartConversationModal refined translate shortcut', () => {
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

  const baseTarget: StartConversationTarget = {
    filePath: '/workspace/Clippings/guide.md',
    fileName: 'guide.md',
    preview: {
      filePath: '/workspace/Clippings/guide.md',
      workspaceName: 'Clippings',
      workspaceRoot: '/workspace/Clippings',
      projectId: 'proj_1',
      isCrossWorkspace: false,
      bridgeReady: true,
    },
  };

  function renderModal(opts?: {
    target?: StartConversationTarget;
    canRefinedTranslate?: boolean;
    onRequestRefinedTranslate?: ReturnType<typeof vi.fn>;
    onCancel?: ReturnType<typeof vi.fn>;
  }) {
    const onSubmit = vi.fn();
    const onRequestRefinedTranslate = opts?.onRequestRefinedTranslate ?? vi.fn();
    const onCancel = opts?.onCancel ?? vi.fn();

    act(() => {
      root.render(
        React.createElement(I18nProvider, {
          locale: 'zh-CN',
          children: React.createElement(StartConversationModal, {
            target: opts?.target ?? baseTarget,
            submitting: false,
            canBridgeCreate: true,
            canRefinedTranslate: opts?.canRefinedTranslate ?? true,
            onSubmit,
            onRequestRefinedTranslate,
            onCancel,
          }),
        })
      );
    });

    return { onSubmit, onRequestRefinedTranslate, onCancel };
  }

  it('shows refined translate chip next to starters and completes language -> style selection', () => {
    const { onRequestRefinedTranslate } = renderModal();

    const chips = Array.from(hostEl.querySelectorAll('button.vmark-recent-chip'));
    const labels = chips.map((b) => b.textContent?.trim());
    expect(labels).toContain('通读审阅提建议');
    expect(labels).toContain('精翻');

    const refinedBtn = hostEl.querySelector(
      'button.vmark-recent-chip-translate'
    ) as HTMLButtonElement | null;
    expect(refinedBtn).not.toBeNull();
    expect(refinedBtn?.disabled).toBe(false);

    // Click "精翻" -> opens RefinedTranslateCascader level 1 (target language)
    act(() => {
      refinedBtn!.click();
    });
    expect(hostEl.querySelector('.vmark-modal-cascader')).not.toBeNull();
    expect(hostEl.querySelector('textarea')).toBeNull();

    // Select Simplified Chinese
    const zhBtn = hostEl.querySelector(
      'button.vmark-cascader-lang-active'
    ) as HTMLButtonElement | null;
    expect(zhBtn).not.toBeNull();
    act(() => {
      zhBtn!.click();
    });

    // Select first style preset
    const styleBtn = hostEl.querySelector(
      'button.vmark-cascader-style-item'
    ) as HTMLButtonElement | null;
    expect(styleBtn).not.toBeNull();
    const codeText = styleBtn!.querySelector('.vmark-cascader-style-code')?.textContent?.trim();
    act(() => {
      styleBtn!.click();
    });

    expect(onRequestRefinedTranslate).toHaveBeenCalledTimes(1);
    expect(onRequestRefinedTranslate).toHaveBeenCalledWith(baseTarget, 'zh-CN', codeText, null);
  });

  it('supports Escape to exit refined picker back to modal input before closing modal', () => {
    const { onCancel } = renderModal();
    const refinedBtn = hostEl.querySelector(
      'button.vmark-recent-chip-translate'
    ) as HTMLButtonElement;

    act(() => {
      refinedBtn.click();
    });
    expect(hostEl.querySelector('.vmark-modal-cascader')).not.toBeNull();

    // First Escape returns to prompt textarea
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(hostEl.querySelector('.vmark-modal-cascader')).toBeNull();
    expect(hostEl.querySelector('textarea')).not.toBeNull();
    expect(onCancel).not.toHaveBeenCalled();

    // Second Escape closes modal
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('passes attached selection when refined translate is triggered with selection', () => {
    const sel: SelectionInfo = {
      text: 'Selected paragraph text',
      isEmpty: false,
      fromLine: 10,
      toLine: 12,
      mode: 'wysiwyg',
    };
    const targetWithSel: StartConversationTarget = {
      ...baseTarget,
      selection: sel,
    };
    const { onRequestRefinedTranslate } = renderModal({ target: targetWithSel });

    const refinedBtn = hostEl.querySelector(
      'button.vmark-recent-chip-translate'
    ) as HTMLButtonElement;
    expect(refinedBtn).not.toBeNull();

    act(() => {
      refinedBtn.click();
    });
    const zhBtn = hostEl.querySelector('button.vmark-cascader-lang-active') as HTMLButtonElement;
    act(() => {
      zhBtn.click();
    });
    const styleBtn = hostEl.querySelector('button.vmark-cascader-style-item') as HTMLButtonElement;
    const codeText = styleBtn.querySelector('.vmark-cascader-style-code')?.textContent?.trim();
    act(() => {
      styleBtn.click();
    });

    expect(onRequestRefinedTranslate).toHaveBeenCalledWith(targetWithSel, 'zh-CN', codeText, sel);
  });

  it('disables refined translate button when canRefinedTranslate is false', () => {
    renderModal({ canRefinedTranslate: false });
    const refinedBtn = hostEl.querySelector(
      'button.vmark-recent-chip-translate'
    ) as HTMLButtonElement;
    expect(refinedBtn.disabled).toBe(true);
  });
});
