import React, { createContext, useContext, useEffect, useMemo } from 'react';
import type { LocaleId } from '../shared/protocol.js';
import {
  formatMsg,
  getMessages,
  resolveEffectiveLocale,
  type AmarkMessages,
} from '../shared/i18n/index.js';

interface I18nContextValue {
  locale: 'zh-CN' | 'en';
  rawLocale: LocaleId;
  m: AmarkMessages;
  fmt: typeof formatMsg;
}

const DEFAULT_VALUE: I18nContextValue = {
  locale: 'zh-CN',
  rawLocale: 'zh-CN',
  m: getMessages('zh-CN'),
  fmt: formatMsg,
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_VALUE);

export const I18nProvider: React.FC<{
  locale?: LocaleId;
  children: React.ReactNode;
}> = ({ locale = 'zh-CN', children }) => {
  const effective = resolveEffectiveLocale(locale);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = effective;
    }
  }, [effective]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale: effective,
      rawLocale: locale,
      m: getMessages(effective),
      fmt: formatMsg,
    }),
    [effective, locale]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
