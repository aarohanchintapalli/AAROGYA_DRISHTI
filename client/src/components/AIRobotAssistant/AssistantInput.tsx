import React, { useState, useEffect, useRef } from 'react';
import { LanguageCode } from '../../i18n';
import { makeT } from '../../portal/lib';
import { DIcon } from './drishtiIcons';

interface AssistantInputProps {
  onSendMessage: (text: string, imageBase64?: string) => void;
  onToggleVoice: () => void;
  onStopSpeaking?: () => void;
  isListening: boolean;
  isThinking: boolean;
  isSpeaking?: boolean;
  isVoiceSupported: boolean;
  interimTranscript?: string;
  placeholder?: string;
  lang?: LanguageCode;
  /** Auto-detect mode: any of Telugu, Hindi or English may be spoken. */
  autoDetect?: boolean;
}

const LANGUAGE_NATIVE_NAMES: Partial<Record<LanguageCode, string>> = { te: 'తెలుగు', hi: 'हिंदी', en: 'English' };

/**
 * Composer: one live voice bar (listening or speaking, never both), the photo preview,
 * the input row and the DEMO AI disclaimer.
 */
export const AssistantInput: React.FC<AssistantInputProps> = ({
  onSendMessage,
  onToggleVoice,
  onStopSpeaking,
  isListening,
  isThinking,
  isSpeaking = false,
  isVoiceSupported,
  interimTranscript = '',
  placeholder,
  lang = 'en',
  autoDetect = true,
}) => {
  const t = makeT(lang);
  const [inputText, setInputText] = useState('');
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const voiceFilledRef = useRef(false);

  // Mirror the interim transcript into the field while listening; the final transcript is sent
  // by the voice engine itself, so clear the mirrored text when listening ends to avoid a resend.
  useEffect(() => {
    if (isListening && interimTranscript) {
      voiceFilledRef.current = true;
      setInputText(interimTranscript);
    } else if (!isListening && voiceFilledRef.current) {
      voiceFilledRef.current = false;
      setInputText('');
    }
  }, [isListening, interimTranscript]);

  const clearPhoto = () => {
    setSelectedImage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (uploadEvent) => setSelectedImage(uploadEvent.target?.result as string);
    reader.readAsDataURL(file);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if ((!inputText.trim() && !selectedImage) || isThinking) return;
    onSendMessage(inputText.trim(), selectedImage || undefined);
    voiceFilledRef.current = false;
    setInputText('');
    clearPhoto();
  };

  const canSend = Boolean(inputText.trim() || selectedImage) && !isThinking;
  const micLabel = !isVoiceSupported
    ? t('drishti.voiceUnsupported')
    : isSpeaking
    ? t('drishti.interrupt')
    : isListening
    ? t('drishti.done')
    : t('drishti.speakQuestion');

  return (
    <div className="dd-foot">
      {isListening ? (
        <div className="dd-live is-listening" role="status">
          <span className="dd-live-dot" aria-hidden="true" />
          <span className="dd-live-text">
            <strong>{t('drishti.listening')}</strong>
            <span>{interimTranscript ? `“${interimTranscript}”` : (autoDetect ? t('drishti.listeningHint') : t('drishti.listeningHintManual', { language: LANGUAGE_NATIVE_NAMES[lang] || lang }))}</span>
          </span>
          <button type="button" className="dd-live-btn" onClick={onToggleVoice}>
            <DIcon.stop size={14} />{t('drishti.done')}
          </button>
        </div>
      ) : isSpeaking && onStopSpeaking ? (
        <div className="dd-live is-speaking" role="status">
          <span className="dd-eq" aria-hidden="true"><i /><i /><i /></span>
          <span className="dd-live-text"><strong>{t('drishti.speaking')}</strong></span>
          <button type="button" className="dd-live-btn" onClick={onStopSpeaking}>
            <DIcon.stop size={14} />{t('drishti.stop')}
          </button>
        </div>
      ) : null}

      {selectedImage && (
        <div className="dd-photo-chip">
          <img src={selectedImage} alt="" />
          <span className="dd-photo-chip-text">
            <strong>{t('drishti.photoReady')}</strong>
            <span>{t('drishti.photoReadyHint')}</span>
          </span>
          <button type="button" className="dd-icon-btn is-small" onClick={clearPhoto} aria-label={t('drishti.removePhoto')} title={t('drishti.removePhoto')}>
            <DIcon.x size={16} />
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="dd-composer">
        <input
          type="file"
          ref={fileInputRef}
          accept="image/jpeg,image/png,image/webp"
          onChange={handlePhotoSelect}
          hidden
          aria-label={t('drishti.attachPhoto')}
        />
        <button
          type="button"
          className={`dd-tool${selectedImage ? ' is-on' : ''}`}
          onClick={() => fileInputRef.current?.click()}
          disabled={isThinking}
          aria-label={t('drishti.attachPhoto')}
          title={t('drishti.attachPhoto')}
        >
          <DIcon.image size={20} />
        </button>

        <input
          type="text"
          className="dd-field"
          value={inputText}
          onChange={(e) => { voiceFilledRef.current = false; setInputText(e.target.value); }}
          placeholder={isListening ? t('drishti.listening') : selectedImage ? t('drishti.photoReadyHint') : placeholder || t('drishti.placeholder')}
          disabled={isThinking}
          aria-label={placeholder || t('drishti.placeholder')}
          lang={lang}
        />

        <button
          type="button"
          className={`dd-tool${isListening ? ' is-listening' : ''}${isSpeaking ? ' is-interrupt' : ''}`}
          onClick={onToggleVoice}
          disabled={!isVoiceSupported || isThinking}
          aria-label={micLabel}
          title={micLabel}
          aria-pressed={isListening}
        >
          {isSpeaking ? <DIcon.bolt size={20} /> : <DIcon.mic size={20} />}
        </button>

        <button type="submit" className="dd-send" disabled={!canSend} aria-label={t('drishti.send')} title={t('drishti.send')}>
          <DIcon.send size={19} />
        </button>
      </form>

      <p className="dd-disclaimer">
        <DIcon.shield size={13} />
        <span>{isVoiceSupported ? t('drishti.disclaimer') : t('drishti.voiceUnsupported')}</span>
      </p>
    </div>
  );
};
