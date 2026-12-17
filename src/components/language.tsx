'use client';

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import catalog from '@/lib/ui-messages.json';

export type Language = 'zh' | 'ja' | 'en';
const messages: Record<string, string[]> = catalog;
const translate = (language: Language, value: string) =>
  language === 'zh' ? value : messages[value]?.[language === 'en' ? 0 : 1] ?? value;

function format(text: string, args: unknown[]): string {
  return args.length ? text.replace(/\{(\d+)\}/g, (token, index) => Number(index) < args.length ? String(args[Number(index)]) : token) : text;
}

const LanguageContext = createContext({
  language: 'zh' as Language,
  tr: (value: string, ...args: unknown[]) => format(value, args),
  choose: (_value: Language) => { void _value; },
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>('zh');
  useEffect(() => {
    let preferred: string | null = null;
    try { preferred = localStorage.getItem('libretv-language'); } catch {}
    const code = preferred || navigator.language.split('-')[0];
    setLanguage(code === 'ja' || code === 'zh' ? code : 'en');
  }, []);
  useEffect(() => {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : language;
    document.title = translate(language, 'LibreTV - 免费在线视频搜索与观看平台');
  }, [language]);
  const value = useMemo(() => ({
    language,
    tr: (text: string, ...args: unknown[]) => format(translate(language, text), args),
    choose: (next: Language) => {
      try { localStorage.setItem('libretv-language', next); } catch {}
      setLanguage(next);
    },
  }), [language]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export const useLanguage = () => useContext(LanguageContext);

export function LanguageSelect() {
  const { language, choose } = useLanguage();
  return <select className="input max-w-24 px-1 py-1 text-sm" aria-label="语言 / 言語 / Language"
    value={language} onChange={e => choose(e.target.value as Language)}>
    <option value="zh" lang="zh">中文</option>
    <option value="ja" lang="ja">日本語</option>
    <option value="en" lang="en">English</option>
  </select>;
}
