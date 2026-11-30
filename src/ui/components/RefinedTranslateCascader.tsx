import React, { useState } from 'react';
import { ArrowLeft, ChevronRight, Languages } from 'lucide-react';
import type { RefinedStyleId, TranslateTargetLang } from '../../shared/protocol.js';
import {
  TRANSLATE_TARGET_LANGUAGES,
  ZH_REFINED_STYLE_PRESETS,
} from '../../shared/translatePresets.js';
import { useI18n } from '../i18n.js';

interface RefinedTranslateCascaderProps {
  onBack: () => void;
  onSelectPreset: (targetLang: TranslateTargetLang, styleId: RefinedStyleId) => void;
}

export const RefinedTranslateCascader: React.FC<RefinedTranslateCascaderProps> = ({
  onBack,
  onSelectPreset,
}) => {
  const { locale, m } = useI18n();
  const [selectedLang, setSelectedLang] = useState<TranslateTargetLang | null>(null);

  if (!selectedLang) {
    return (
      <div className="vmark-cascader-pane" onMouseDown={(e) => e.stopPropagation()}>
        <div className="vmark-cascader-head">
          <button
            type="button"
            className="vmark-cascader-back"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onBack}
          >
            <ArrowLeft size={11} />
            <span>{m.translate.backToMenu}</span>
          </button>
          <span className="vmark-cascader-title">
            <Languages size={11} />
            <span>{m.translate.level2LangHeading}</span>
          </span>
        </div>

        <div className="vmark-cascader-list">
          {TRANSLATE_TARGET_LANGUAGES.map((lang) => {
            if (!lang.implemented) {
              return (
                <button
                  key={lang.id}
                  type="button"
                  className="vmark-dropdown-item"
                  disabled
                  title={m.translate.comingSoonTip}
                >
                  <span>{lang.nativeLabel}</span>
                  <span className="vmark-cascader-badge">{m.translate.comingSoonBadge}</span>
                </button>
              );
            }
            return (
              <button
                key={lang.id}
                type="button"
                className="vmark-dropdown-item vmark-cascader-lang-active"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setSelectedLang(lang.id)}
              >
                <span style={{ fontWeight: 600 }}>{lang.nativeLabel}</span>
                <ChevronRight size={13} style={{ marginLeft: 'auto', opacity: 0.72 }} />
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const selectedLangLabel =
    TRANSLATE_TARGET_LANGUAGES.find((l) => l.id === selectedLang)?.nativeLabel ?? selectedLang;

  return (
    <div className="vmark-cascader-pane" onMouseDown={(e) => e.stopPropagation()}>
      <div className="vmark-cascader-head">
        <button
          type="button"
          className="vmark-cascader-back"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setSelectedLang(null)}
        >
          <ArrowLeft size={11} />
          <span>{selectedLangLabel}</span>
        </button>
        <span className="vmark-cascader-title">{m.translate.level3StyleHeading}</span>
      </div>

      <div className="vmark-cascader-style-scroll">
        {ZH_REFINED_STYLE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="vmark-cascader-style-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onSelectPreset(selectedLang, preset.id)}
          >
            <div className="vmark-cascader-style-top">
              <span className="vmark-cascader-style-name">{preset.label[locale]}</span>
              <span className="vmark-cascader-style-code">{preset.id}</span>
            </div>
            <div className="vmark-cascader-style-desc">{preset.desc[locale]}</div>
          </button>
        ))}
      </div>
    </div>
  );
};
