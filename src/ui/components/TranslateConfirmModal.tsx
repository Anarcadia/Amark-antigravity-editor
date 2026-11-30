import React, { useEffect } from 'react';
import { FilePlus2, Languages, Replace, X } from 'lucide-react';
import type {
  RefinedDeliveryChoice,
  RefinedScope,
  RefinedStyleId,
  TranslateTargetLang,
} from '../../shared/protocol.js';
import {
  TRANSLATE_TARGET_LANGUAGES,
  getRefinedStylePreset,
} from '../../shared/translatePresets.js';
import { useI18n } from '../i18n.js';

export interface PendingRefinedRequest {
  scope: RefinedScope;
  targetLang: TranslateTargetLang;
  styleId: RefinedStyleId;
}

interface TranslateConfirmModalProps {
  request: PendingRefinedRequest | null;
  onConfirm: (choice: RefinedDeliveryChoice) => void;
  onCancel: () => void;
}

export const TranslateConfirmModal: React.FC<TranslateConfirmModalProps> = ({
  request,
  onConfirm,
  onCancel,
}) => {
  const { locale, m, fmt } = useI18n();

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request, onCancel]);

  if (!request) return null;

  const langMeta =
    TRANSLATE_TARGET_LANGUAGES.find((l) => l.id === request.targetLang) ??
    TRANSLATE_TARGET_LANGUAGES[0];
  const styleMeta = getRefinedStylePreset(request.styleId);
  const scopeLabel =
    request.scope === 'document'
      ? m.translate.scopeDocumentBadge
      : m.translate.scopeSelectionBadge;

  return (
    <div
      className="vmark-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={m.translate.confirmModalTitle}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="vmark-modal-card">
        <div className="vmark-modal-meta-row">
          <span className="vmark-modal-chip">
            <Languages size={12} />
            <span>
              {fmt(m.translate.confirmModalMeta, {
                scope: scopeLabel,
                lang: langMeta.nativeLabel,
                style: styleMeta.label[locale],
              })}
            </span>
          </span>
          <button
            type="button"
            className="vmark-modal-close"
            onClick={onCancel}
            aria-label={m.translate.confirmNoBtn}
          >
            <X size={13} />
          </button>
        </div>

        <div className="vmark-modal-title">{m.translate.confirmModalTitle}</div>
        <p className="vmark-modal-sub">{m.translate.confirmModalSubOverwrite}</p>

        <div className="vmark-modal-actions">
          <button
            type="button"
            className="vmark-btn vmark-btn-primary"
            onClick={() => onConfirm('overwrite')}
          >
            <Replace size={12} />
            <span>{m.translate.confirmYesBtn}</span>
          </button>
          <button
            type="button"
            className="vmark-btn vmark-btn-pin"
            onClick={() => onConfirm('new_file')}
          >
            <FilePlus2 size={12} />
            <span>{m.translate.confirmNewDocBtn}</span>
          </button>
          <button type="button" className="vmark-btn" onClick={onCancel}>
            <span>{m.translate.confirmNoBtn}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
