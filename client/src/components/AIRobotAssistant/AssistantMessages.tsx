import React from 'react';
import { RobotCharacter } from './RobotCharacter';
import { LanguageCode } from '../../i18n';
import { makeT } from '../../portal/lib';
import { DIcon } from './drishtiIcons';

export interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  speechText?: string;
  timestamp: string;
  language?: LanguageCode;
  navigateTo?: string | null;
  suggestedActions?: string[];
  imageUrl?: string;
  doctorRecommendation?: {
    specialty: string;
    facility: string;
    urgency: string;
    timelineDays: number;
    consultationReason: string;
  };
  photoAnalysis?: any;
}

interface AssistantMessagesProps {
  messages: ChatMessage[];
  onNavigateTab?: (tabId: string) => void;
  onSelectAction?: (actionText: string) => void;
  onToggleSpeakMessage?: (msg: ChatMessage) => void;
  speakingMessageId?: string | null;
  isSpeakingPaused?: boolean;
  isThinking?: boolean;
  labels?: { listen: string; stop: string; resume: string };
  lang?: LanguageCode;
}

/** Renders **bold** spans and line breaks; everything else stays plain text. */
const formatMarkdown = (text: string) => {
  const lines = text.split('\n');
  return lines.map((line, index) => (
    <React.Fragment key={index}>
      {line.split(/(\*\*.*?\*\*)/g).map((part, pIdx) =>
        part.startsWith('**') && part.endsWith('**') ? <strong key={pIdx}>{part.slice(2, -2)}</strong> : part
      )}
      {index < lines.length - 1 && <br />}
    </React.Fragment>
  ));
};

const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const Equalizer: React.FC = () => (
  <span className="dd-eq" aria-hidden="true"><i /><i /><i /></span>
);

export const AssistantMessages: React.FC<AssistantMessagesProps> = ({
  messages,
  onNavigateTab,
  onSelectAction,
  onToggleSpeakMessage,
  speakingMessageId,
  isSpeakingPaused,
  labels = { listen: 'Listen', stop: 'Stop', resume: 'Resume' },
  isThinking,
  lang = 'en',
}) => {
  const t = makeT(lang);

  return (
    <div className="dd-thread">
      {messages.map((msg) => {
        const isUser = msg.sender === 'user';
        const isSpeakingThis = !isUser && speakingMessageId === msg.id;
        const referral = !isUser ? msg.doctorRecommendation : undefined;
        const isUrgent = referral?.urgency?.toLowerCase() === 'urgent';

        return (
          <div key={msg.id} className={`dd-row ${isUser ? 'is-user' : 'is-assistant'}`}>
            {!isUser && (
              <span className="dd-msg-avatar" aria-hidden="true">
                <RobotCharacter state={isSpeakingThis ? (isSpeakingPaused ? 'idle' : 'speaking') : 'idle'} size={26} />
              </span>
            )}

            <div
              className={`dd-bubble ${isUser ? 'is-user' : 'is-assistant'}${isSpeakingThis ? ' is-speaking' : ''}`}
              lang={msg.language}
            >
              {msg.imageUrl && (
                <figure className="dd-msg-photo">
                  <img src={msg.imageUrl} alt={t('drishti.photoAttached')} />
                </figure>
              )}

              <div className="dd-msg-text">{formatMarkdown(msg.text)}</div>

              {referral && (
                <div className={`dd-referral${isUrgent ? ' is-urgent' : ''}`}>
                  <div className="dd-referral-head">
                    <span className="dd-referral-label"><DIcon.stethoscope size={15} />{t('drishti.specialistTitle')}</span>
                    {referral.urgency && (
                      <span className="dd-pill">{isUrgent ? t('drishti.urgent') : titleCase(referral.urgency)}</span>
                    )}
                  </div>
                  <strong className="dd-referral-specialty">{referral.specialty}</strong>
                  <ul className="dd-referral-facts">
                    {referral.facility && (
                      <li><DIcon.clinic size={15} /><span><b>{t('drishti.referralCentre')}:</b> {referral.facility}</span></li>
                    )}
                    <li><DIcon.clock size={15} /><span>{t('drishti.withinDays', { days: referral.timelineDays || 14 })}</span></li>
                  </ul>
                  {referral.consultationReason && (
                    <div className="dd-referral-reason">{t('drishti.reason')}: {referral.consultationReason}</div>
                  )}
                </div>
              )}

              {!isUser && msg.navigateTo && onNavigateTab && (
                <button type="button" className="dd-nav-btn" onClick={() => onNavigateTab(msg.navigateTo!)}>
                  {t('drishti.openModule', { name: titleCase(msg.navigateTo) })}
                  <DIcon.arrow size={16} />
                </button>
              )}

              {!isUser && msg.suggestedActions && msg.suggestedActions.length > 0 && onSelectAction && (
                <div className="dd-suggestions">
                  {msg.suggestedActions.map((action, aIdx) => (
                    <button key={aIdx} type="button" className="dd-suggestion" onClick={() => onSelectAction(action)} disabled={isThinking}>
                      <span>{action}</span>
                      <DIcon.chevron size={16} />
                    </button>
                  ))}
                </div>
              )}

              <div className="dd-meta">
                {!isUser && onToggleSpeakMessage && (
                  <button
                    type="button"
                    className={`dd-listen${isSpeakingThis ? ' is-active' : ''}`}
                    onClick={() => onToggleSpeakMessage(msg)}
                    aria-label={isSpeakingThis ? (isSpeakingPaused ? labels.resume : labels.stop) : labels.listen}
                  >
                    {isSpeakingThis ? (
                      isSpeakingPaused ? <><DIcon.play size={13} />{labels.resume}</> : <><Equalizer />{labels.stop}</>
                    ) : (
                      <><DIcon.volume size={14} />{labels.listen}</>
                    )}
                  </button>
                )}
                <time className="dd-time">{msg.timestamp}</time>
              </div>
            </div>
          </div>
        );
      })}

      {isThinking && (
        <div className="dd-row is-assistant" aria-label={t('drishti.thinking')}>
          <span className="dd-msg-avatar" aria-hidden="true"><RobotCharacter state="thinking" size={26} /></span>
          <div className="dd-bubble is-assistant dd-typing"><i /><i /><i /></div>
        </div>
      )}
    </div>
  );
};
