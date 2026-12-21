import { LanguageCode } from '../../i18n';
import React from 'react';
import { makeT } from '../../portal/lib';
import { DIcon } from './drishtiIcons';

export type AssistantLanguage = 'te' | 'hi' | 'en';
export type SelectorMode = 'auto' | 'manual';

interface LanguageSelectorProps {
  currentLang: AssistantLanguage | string;
  mode: SelectorMode;
  onSelectLang: (lang: AssistantLanguage) => void;
  onSetAutoMode: () => void;
}

const OPTIONS: { code: AssistantLanguage; label: string; title: string }[] = [
  { code: 'te', label: 'తెలుగు', title: 'Telugu (తెలుగు) - te-IN' },
  { code: 'hi', label: 'हिंदी', title: 'Hindi (हिंदी) - hi-IN' },
  { code: 'en', label: 'English', title: 'English (India) - en-IN' },
];

/** Segmented control: Auto detect, Telugu, Hindi, English. */
export const LanguageSelector: React.FC<LanguageSelectorProps> = ({ currentLang, mode, onSelectLang, onSetAutoMode }) => {
  const t = makeT(currentLang as LanguageCode);
  const isAuto = mode === 'auto';

  return (
    <div className="dd-seg" role="radiogroup" aria-label={t('drishti.languageLabel')}>
      <button type="button" role="radio" aria-checked={isAuto} onClick={onSetAutoMode} title={t('drishti.autoDetectHint')}>
        <DIcon.globe size={15} />
        <span>{t('drishti.autoShort')}</span>
      </button>
      {OPTIONS.map((option) => (
        <button
          key={option.code}
          type="button"
          role="radio"
          lang={option.code}
          aria-checked={!isAuto && currentLang === option.code}
          onClick={() => onSelectLang(option.code)}
          title={option.title}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
};
