import React, { useEffect, useRef } from 'react';
import { RobotCharacter, RobotState } from './RobotCharacter';
import { LanguageSelector } from './LanguageSelector';
import { AssistantMessages, ChatMessage } from './AssistantMessages';
import { AssistantInput } from './AssistantInput';
import { LanguageCode } from '../../i18n';
import { LanguageMode } from './useLanguage';
import { makeT } from '../../portal/lib';
import { DIcon } from './drishtiIcons';

interface Props {
  [key: string]: any;
  messages: ChatMessage[]; robotState: RobotState; currentLang: LanguageCode; langMode: LanguageMode;
  onSelectLang: (lang: any) => void; onSetAutoMode?: () => void;
  onSendMessage: (text: string, imageBase64?: string) => void; onToggleVoice: () => void;
  isListening: boolean; isThinking: boolean; isMuted: boolean; onToggleMute: () => void;
  isVoiceSupported: boolean; interimTranscript?: string; isSpeaking?: boolean;
  speakingLanguage?: LanguageCode; onStopVoice?: () => void; onToggleSpeakMessage?: (msg: ChatMessage) => void;
  speakingMessageId?: string | null; voiceErrorMessage?: string | null; onDismissVoiceError?: () => void;
  onClose: () => void; onNavigateTab?: (tabId: string) => void; isPatient?: boolean;
  statusText?: string; isSpeakingPaused?: boolean;
  wakeEnabled?: boolean; onToggleWake?: () => void; onOpenScreening?: () => void;
}

export const AssistantChatPanel: React.FC<Props> = ({ messages, robotState, currentLang, langMode, onSelectLang, onSetAutoMode, onSendMessage, onToggleVoice, isListening, isThinking, isMuted, onToggleMute, isVoiceSupported, interimTranscript = '', isSpeaking = false, onStopVoice, onToggleSpeakMessage, speakingMessageId, voiceErrorMessage, onDismissVoiceError, onClose, onNavigateTab, isPatient = false, statusText, isSpeakingPaused, wakeEnabled = false, onToggleWake, onOpenScreening }) => {
  const t = makeT(currentLang);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, [messages, isThinking]);

  const state = isListening ? 'listening' : isThinking ? 'thinking' : isSpeaking && !isSpeakingPaused ? 'speaking' : 'ready';
  const stateLabel = state === 'ready'
    ? t('drishti.statusReady')
    : statusText || t(`drishti.${state}`);

  return (
    <section id="assistant-chat-panel" className="dd-panel" role="dialog" aria-label={t('drishti.assistantName')}>
      <header className="dd-head">
        <span className={`dd-avatar is-${state}`} aria-hidden="true">
          <RobotCharacter state={robotState} size={36} />
          <span className="dd-avatar-dot" />
        </span>
        <div className="dd-head-text">
          <h2 className="dd-title">{isPatient ? t('drishti.healthGuide') : t('drishti.assistantName')}</h2>
          <div className="dd-subtitle">
            <span className={`dd-state is-${state}`} role="status">{stateLabel}</span>
            <span className="dd-demo-tag">DEMO AI</span>
          </div>
        </div>
        <div className="dd-head-actions">
          {onOpenScreening && (
            <button type="button" className="dd-icon-btn" onClick={onOpenScreening} aria-label={t('drishti.openCamera')} title={t('drishti.openCamera')}>
              <DIcon.camera size={20} />
            </button>
          )}
          {window.speechSynthesis && <button
            type="button"
            className={`dd-icon-btn${isMuted ? ' is-muted' : ''}`}
            onClick={onToggleMute}
            aria-label={isMuted ? t('drishti.soundOn') : t('drishti.soundOff')}
            title={isMuted ? t('drishti.soundOn') : t('drishti.soundOff')}
          >
            {isMuted ? <DIcon.volumeOff size={20} /> : <DIcon.volume size={20} />}
          </button>}
          <button type="button" className="dd-icon-btn is-close" onClick={onClose} aria-label={t('drishti.closeAssistant')} title={t('drishti.closeAssistant')}>
            <DIcon.x size={20} />
          </button>
        </div>
      </header>

      <div className="dd-toolbar">
        <LanguageSelector currentLang={currentLang} mode={langMode} onSelectLang={onSelectLang} onSetAutoMode={onSetAutoMode || (() => {})} />
        {isVoiceSupported && onToggleWake && (
          <button
            type="button"
            role="switch"
            className="dd-wake"
            aria-checked={wakeEnabled}
            onClick={onToggleWake}
            title={wakeEnabled ? t('drishti.wakeOn') : t('drishti.wakeOff')}
          >
            <DIcon.mic size={15} />
            <span>{t('drishti.wakeShort')} <small className="dd-wake-hint">{t('drishti.wakeHint')}</small></span>
            <span className="dd-switch" aria-hidden="true" />
          </button>
        )}
      </div>

      {voiceErrorMessage && (
        <div className="dd-alert" role="alert">
          <DIcon.alert size={17} />
          <span>{voiceErrorMessage}</span>
          <button type="button" className="dd-icon-btn is-small" onClick={onDismissVoiceError} aria-label={t('common.close')}>
            <DIcon.x size={15} />
          </button>
        </div>
      )}

      <div className="dd-messages" ref={scrollRef}>
        <AssistantMessages
          messages={messages}
          lang={currentLang}
          onNavigateTab={onNavigateTab}
          onSelectAction={onSendMessage}
          onToggleSpeakMessage={onToggleSpeakMessage}
          speakingMessageId={speakingMessageId}
          isSpeakingPaused={isSpeakingPaused}
          isThinking={isThinking}
          labels={{ listen: t('drishti.listen'), stop: t('drishti.stop'), resume: t('drishti.resume') }}
        />
      </div>

      <AssistantInput
        onSendMessage={onSendMessage}
        onToggleVoice={onToggleVoice}
        onStopSpeaking={onStopVoice}
        isListening={isListening}
        isThinking={isThinking}
        isSpeaking={isSpeaking}
        isVoiceSupported={isVoiceSupported}
        interimTranscript={interimTranscript}
        placeholder={t(isVoiceSupported ? 'drishti.placeholder' : 'drishti.textPlaceholder')}
        lang={currentLang}
        autoDetect={langMode === 'auto'}
      />
    </section>
  );
};
