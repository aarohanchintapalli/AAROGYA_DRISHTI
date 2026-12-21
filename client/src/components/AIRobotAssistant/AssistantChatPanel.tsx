import React, { useEffect, useRef } from 'react';
import { RobotCharacter, RobotState } from './RobotCharacter';
import { LanguageSelector } from './LanguageSelector';
import { AssistantMessages, ChatMessage } from './AssistantMessages';
import { AssistantInput } from './AssistantInput';
import { LanguageCode } from '../../i18n';
import { LanguageMode } from './useLanguage';
import { makeT } from '../../portal/lib';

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
  return <div id="assistant-chat-panel" className="assistant-chat-panel assistant-simple-panel" role="dialog" aria-label={t('drishti.assistantName')}>
    <header className="panel-header-bar assistant-simple-header">
      <div className="header-robot-brand"><RobotCharacter state={robotState} size={34}/><div className="assistant-brand-title"><span>{isPatient ? t('drishti.healthGuide') : t('drishti.assistantName')}</span></div></div>
      <div className="assistant-simple-actions">
        {onOpenScreening && <button type="button" className="btn-header-tool" onClick={onOpenScreening} aria-label={t('drishti.openCamera')} title={t('drishti.openCamera')}>📷</button>}
        <button type="button" className="btn-header-tool" onClick={onToggleMute} aria-label={isMuted ? t('drishti.soundOn') : t('drishti.soundOff')} title={isMuted ? t('drishti.soundOn') : t('drishti.soundOff')}>{isMuted ? '🔇' : '🔊'}</button>
        <button type="button" className="btn-header-tool btn-header-close" onClick={onClose} aria-label="Close assistant">×</button>
      </div>
    </header>
    <LanguageSelector currentLang={currentLang} mode={langMode} onSelectLang={onSelectLang} onSetAutoMode={onSetAutoMode || (() => {})}/>
    {onToggleWake && <div className="assistant-wake-row"><button type="button" className={`drishti-wake-pill${wakeEnabled ? ' on' : ''}`} aria-pressed={wakeEnabled} onClick={onToggleWake}>🎙️ {wakeEnabled ? t('drishti.wakeOn') : t('drishti.wakeOff')}</button></div>}
    {(isListening || isSpeaking || isThinking) && <div className="assistant-simple-status" role="status">{statusText || (isListening ? t('drishti.listening') : isThinking ? t('drishti.thinking') : t('drishti.speaking'))} {isListening && interimTranscript ? ` “${interimTranscript}”` : ''}</div>}
    {voiceErrorMessage && <div className="assistant-error-alert-banner" role="alert">{voiceErrorMessage}<button type="button" onClick={onDismissVoiceError} aria-label={t('common.close')}>×</button></div>}
    <div className="assistant-simple-messages" ref={scrollRef}>
      <AssistantMessages messages={messages} onNavigateTab={onNavigateTab} onSelectAction={onSendMessage} onToggleSpeakMessage={onToggleSpeakMessage} speakingMessageId={speakingMessageId} isSpeakingPaused={isSpeakingPaused} isThinking={isThinking} labels={{ listen: t('drishti.listen'), stop: t('drishti.stop'), resume: t('drishti.resume') }}/>
      {isThinking && <div className="assistant-simple-thinking">{t('drishti.thinking')}</div>}
    </div>
    <AssistantInput onSendMessage={onSendMessage} onToggleVoice={onToggleVoice} onStopSpeaking={onStopVoice} isListening={isListening} isThinking={isThinking} isSpeaking={isSpeaking} isVoiceSupported={isVoiceSupported} interimTranscript={interimTranscript} placeholder={t('drishti.placeholder')} quickSuggestions={[]} activeLang={currentLang} errorMessage={null}/>
  </div>;
};
