import React, { useState, useEffect, useRef, useCallback } from 'react';
import { RobotCharacter, RobotState } from './RobotCharacter';
import { AssistantChatPanel } from './AssistantChatPanel';
import { androidDevice } from '../../services/deviceInference';
import { ChatMessage } from './AssistantMessages';
import { useLanguage } from './useLanguage';
import { askAssistant, fetchServerSpeechSupport, transcribeSpeech } from './assistantService';
import { AssistantVoiceEngine, AUTO_DETECT_UNAVAILABLE, FemaleVoiceInfo } from './assistantVoice';
import { SUPPORTED_LANGUAGES } from './languageConfig';
import { LanguageCode } from '../../i18n';
import { AuthUser, AuthTokens } from '../AuthPanel';
import {
  RED_FLAG_SYMPTOM_RULES,
  VOICE_STATUS_TEXT,
  VoiceLanguageCode,
} from './safetyMessages';
import './assistant.css';
import './drishtiPanel.css'; // the chat panel; assistant.css holds the dock and mascot
import { DrishtiScreening } from './DrishtiScreening';
import { useWakeWord } from './useWakeWord';
import { makeT } from '../../portal/lib';

/** "Open camera", "take a photo", "check my mouth" in English, Telugu and Hindi. */
const CAMERA_COMMAND = /(open|start|turn on)\s+(the\s+)?camera|take\s+(a\s+)?(photo|picture)|scan\s+(my\s+)?mouth|check\s+my\s+mouth|కెమెరా|ఫోటో\s*తీ|నోరు\s*చెక్|कैमरा|फ़?ोटो\s*(लो|लें|खींच)|मुँह\s*(की)?\s*जाँच/i;
const WAKE_KEY = 'aarogya_drishti_wake';

function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, base64] = dataUrl.split(',');
  const mime = /data:([^;]+)/.exec(meta)?.[1] || 'image/jpeg';
  const bytes = atob(base64 || '');
  const buffer = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) buffer[i] = bytes.charCodeAt(i);
  return new Blob([buffer], { type: mime });
}

export interface AIRobotAssistantProps {
  currentLang: LanguageCode;
  onSelectLang: (lang: LanguageCode) => void;
  onNavigateTab: (tabId: string) => void;
  isOpen: boolean;
  onClose: () => void;
  authToken?: string;
  currentUser?: AuthUser | null;
  isPatientContext?: boolean;
  onLoginSuccess?: (user: AuthUser, tokens: AuthTokens) => void;
  activeTab?: string;
}

const STORAGE_MIN_KEY = 'aarogya_ai_robot_minimized';
const STORAGE_MUTE_KEY = 'aarogya_ai_robot_muted';
const STORAGE_CONTINUOUS_KEY = 'aarogya_ai_robot_continuous';

export const AIRobotAssistant: React.FC<AIRobotAssistantProps> = ({
  currentLang: appLang,
  onSelectLang: setAppLang,
  onNavigateTab,
  isOpen,
  onClose,
  authToken,
  currentUser,
  isPatientContext = false,
  activeTab = 'dashboard',
}) => {
  const isPatient = isPatientContext || currentUser?.role?.toLowerCase() === 'patient';
  // Language & Auto-detection Hook
  const {
    currentLang,
    mode: langMode,
    selectLanguage,
    setMode: setLangMode,
    handleInputTextDetection,
  } = useLanguage(appLang);
  const currentLangRef = useRef(currentLang);
  currentLangRef.current = currentLang;

  // Follow the parent app's language when it changes (and once on mount). Comparing with the
  // assistant's own language instead would undo every automatic switch to the spoken language.
  const syncedAppLangRef = useRef<LanguageCode | null>(null);
  useEffect(() => {
    if (syncedAppLangRef.current !== appLang) {
      syncedAppLangRef.current = appLang;
      selectLanguage(appLang, false);
    }
  }, [appLang, selectLanguage]);

  // Voice Engine Ref
  const voiceEngineRef = useRef<AssistantVoiceEngine | null>(null);

  // UI States
  const [isMinimized, setIsMinimized] = useState<boolean>(() => {
    return localStorage.getItem(STORAGE_MIN_KEY) === 'true';
  });
  const [isMuted, setIsMuted] = useState<boolean>(() => {
    if (!window.speechSynthesis) return true;
    return localStorage.getItem(STORAGE_MUTE_KEY) === 'true';
  });
  const [isContinuousConversation, setIsContinuousConversation] = useState<boolean>(() => {
    // Android wake-up gets a single follow-up question by default.
    if (androidDevice) return false;
    const saved = localStorage.getItem(STORAGE_CONTINUOUS_KEY);
    return saved !== null ? saved === 'true' : true; // Default ON
  });

  const [robotState, setRobotState] = useState<RobotState>('idle');
  const [isListening, setIsListening] = useState<boolean>(false);
  const [interimTranscript, setInterimTranscript] = useState<string>('');
  const [isThinking, setIsThinking] = useState<boolean>(false);
  const [isTranscribing, setIsTranscribing] = useState<boolean>(false);
  const [serverSpeech, setServerSpeech] = useState<boolean>(false);
  const authTokenRef = useRef(authToken);
  authTokenRef.current = authToken;
  const [isHovered, setIsHovered] = useState<boolean>(false);
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const [isSpeakingPaused, setIsSpeakingPaused] = useState<boolean>(false);
  const [speakingLanguage, setSpeakingLanguage] = useState<LanguageCode>(currentLang);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [voiceErrorMessage, setVoiceErrorMessage] = useState<string | null>(null);
  const hasAutoSpokenRef = useRef<boolean>(false);
  const listenAfterSpeechRef = useRef(false);

  // Continuous Female Voice-First Conversation States
  const [isVoiceConversationActive, setIsVoiceConversationActive] = useState<boolean>(false);
  const [showTextView, setShowTextView] = useState<boolean>(false);
  const [femaleVoiceInfo, setFemaleVoiceInfo] = useState<FemaleVoiceInfo | null>(null);
  const [screening, setScreening] = useState<{ photo?: Blob } | null>(null);
  const [wakeEnabled, setWakeEnabled] = useState<boolean>(() => { if (androidDevice) return false; try { return localStorage.getItem(WAKE_KEY) === 'on'; } catch { return false; } });
  const tr = makeT(currentLang);
  const signedIn = !!currentUser && !!authToken;
  useEffect(() => {
    if (!androidDevice) return;
    if (!signedIn) setWakeEnabled(false);
    const stopWhenHidden = () => {
      if (document.visibilityState !== 'visible') {
        listenAfterSpeechRef.current = false;
        voiceEngineRef.current?.endConversation();
      }
    };
    document.addEventListener('visibilitychange', stopWhenHidden);
    return () => document.removeEventListener('visibilitychange', stopWhenHidden);
  }, [signedIn]);

  function toggleWake() {
    if (androidDevice) {
      if (!wakeEnabled && !window.confirm(tr('drishti.androidWakeConsent'))) return;
      if (wakeEnabled) {
        listenAfterSpeechRef.current = false;
        voiceEngineRef.current?.endConversation();
      }
      setVoiceErrorMessage(null);
    } else {
      try { localStorage.setItem(WAKE_KEY, wakeEnabled ? 'off' : 'on'); } catch { /* optional */ }
    }
    setWakeEnabled(!wakeEnabled);
  }

  // Initialize Welcome Message in the active language
  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    {
      id: 'welcome-msg',
      sender: 'assistant',
      text: SUPPORTED_LANGUAGES[currentLang]?.sampleGreeting || SUPPORTED_LANGUAGES.en.sampleGreeting,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      language: currentLang,
      suggestedActions: SUPPORTED_LANGUAGES[currentLang]?.suggestedQuestions || SUPPORTED_LANGUAGES.en.suggestedQuestions,
    },
  ]);

  // Update welcome message if language changed and only welcome message exists
  useEffect(() => {
    setMessages((prev) => {
      if (prev.length === 1 && prev[0].id === 'welcome-msg') {
        return [
          {
            id: 'welcome-msg',
            sender: 'assistant',
            text: SUPPORTED_LANGUAGES[currentLang]?.sampleGreeting || SUPPORTED_LANGUAGES.en.sampleGreeting,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            language: currentLang,
            suggestedActions: SUPPORTED_LANGUAGES[currentLang]?.suggestedQuestions || SUPPORTED_LANGUAGES.en.suggestedQuestions,
          },
        ];
      }
      return prev;
    });
  }, [currentLang]);

  /**
   * Red-Flag Clinical Escalation Check
   * Inspects user query for ulcers > 2 weeks, white/red patches, lumps, bleeding, dysphagia, emergency symptoms
   */
  const checkClinicalRedFlags = useCallback(
    (queryText: string, lang: LanguageCode) => {
      const lower = queryText.toLowerCase();
      const voiceLang: VoiceLanguageCode = lang === 'te' ? 'te' : lang === 'hi' ? 'hi' : 'en';

      for (const rule of RED_FLAG_SYMPTOM_RULES) {
        const keywords = [
          ...(rule.keywords.en || []),
          ...(rule.keywords[voiceLang] || []),
        ];
        for (const kw of keywords) {
          if (lower.includes(kw.toLowerCase())) {
            return {
              triggered: true,
              urgency: rule.urgency,
              spokenText: rule.spokenAdvice[voiceLang] || rule.spokenAdvice.en,
              writtenText: rule.writtenAdvice[voiceLang] || rule.writtenAdvice.en,
            };
          }
        }
      }
      return { triggered: false };
    },
    []
  );

  // Handle User Message Submission
  const handleUserQuery = useCallback(
    async (text: string, imageBase64?: string, spokenLang?: LanguageCode) => {
      if ((!text.trim() && !imageBase64) || isThinking) return;

      // A photo or "open camera" goes through the saved screening flow (patients only; others are guided).
      if (imageBase64 || CAMERA_COMMAND.test(text)) {
        const reply: ChatMessage = {
          id: `asst-camera-${Date.now()}`,
          sender: 'assistant',
          text: tr(imageBase64 ? 'drishti.photoReceived' : 'drishti.openingCamera'),
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          language: currentLangRef.current,
        };
        setMessages((prev) => [...prev, { id: `user-${Date.now()}`, sender: 'user', text: text.trim() || tr('drishti.photoAttached'), timestamp: reply.timestamp, language: currentLangRef.current, imageUrl: imageBase64 }, reply]);
        voiceEngineRef.current?.stopListening();
        if (!isMuted) voiceEngineRef.current?.speakFemale(reply.text, currentLangRef.current);
        setScreening({ photo: imageBase64 ? dataUrlToBlob(imageBase64) : undefined });
        return;
      }

      // 1. Language: the server-identified spoken language (auto mode voice), else detect from the text
      let activeQueryLang: LanguageCode;
      if (spokenLang && langMode === 'auto') {
        activeQueryLang = spokenLang;
        if (spokenLang !== currentLangRef.current) selectLanguage(spokenLang, false);
      } else {
        activeQueryLang = handleInputTextDetection(text);
      }

      // Stop any speech currently playing
      voiceEngineRef.current?.stopSpeaking();

      // 2. Add user message
      const userMsg: ChatMessage = {
        id: `user-${Date.now()}`,
        sender: 'user',
        text: text.trim() || 'Attached oral photo for screening',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        language: activeQueryLang,
        imageUrl: imageBase64,
      };

      setMessages((prev) => [...prev, userMsg]);
      setIsThinking(true);
      setRobotState('thinking');
      setInterimTranscript('');

      // 3. Clinical Red-Flag Check (only when no photo attached, as photo goes directly to visual inspection)
      if (!imageBase64) {
        const redFlag = checkClinicalRedFlags(text, activeQueryLang);
        if (redFlag.triggered && redFlag.writtenText && redFlag.spokenText) {
          const asstMsgId = `asst-redflag-${Date.now()}`;
          const assistantMsg: ChatMessage = {
            id: asstMsgId,
            sender: 'assistant',
            text: redFlag.writtenText,
            speechText: redFlag.spokenText,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            language: activeQueryLang,
            navigateTo: 'hospitals',
            suggestedActions: ['Find Nearest PHC', 'Schedule Clinic Visit', 'Read Oral Guidelines'],
          };

          setMessages((prev) => [...prev, assistantMsg]);
          setIsThinking(false);

          if (!isMuted) {
            setSpeakingMessageId(asstMsgId);
            setSpeakingLanguage(activeQueryLang);
            voiceEngineRef.current?.speakFemale(redFlag.spokenText, activeQueryLang);
          } else {
            setRobotState('error');
            setTimeout(() => setRobotState('idle'), 2500);
          }
          return;
        }
      }

      // 4. Query Assistant Backend with conversation history and optional photo
      try {
        const historyPayload = messages.filter(m => m.id !== 'welcome-msg').slice(-6).map((m) => ({
          sender: m.sender,
          text: m.text,
          language: m.language,
        }));

        const answer = await askAssistant({
          query: text,
          language: activeQueryLang,
          languageMode: langMode,
          activeTab,
          authToken,
          conversationHistory: historyPayload,
          image: imageBase64,
        });

        const asstMsgId = `asst-${Date.now()}`;
        const responseLang = answer.language || activeQueryLang;
        if (langMode === 'auto' && responseLang !== currentLangRef.current) {
          selectLanguage(responseLang, false);
        }

        const assistantMsg: ChatMessage = {
          id: asstMsgId,
          sender: 'assistant',
          text: answer.answerText,
          speechText: answer.speechText,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          language: responseLang,
          navigateTo: answer.navigateTo,
          suggestedActions: answer.suggestedActions,
          doctorRecommendation: answer.doctorRecommendation,
          photoAnalysis: answer.photoAnalysis,
        };

        setMessages((prev) => [...prev, assistantMsg]);
        setIsThinking(false);

        // Auto-navigate to target screen if requested (e.g. patients, screening, specialists)
        if (answer.navigateTo) {
          onNavigateTab(answer.navigateTo);
        }

        // Vocalize response aloud in natural female voice
        if (!isMuted && answer.speechText) {
          setSpeakingMessageId(asstMsgId);
          setSpeakingLanguage(responseLang);
          voiceEngineRef.current?.speakFemale(answer.speechText, responseLang);
        } else {
          setRobotState('success');
          setTimeout(() => setRobotState('idle'), 2000);
        }
      } catch {
        setIsThinking(false);
        setRobotState('error');
        setTimeout(() => setRobotState('idle'), 2500);
      }
    },
    [isThinking, handleInputTextDetection, checkClinicalRedFlags, messages, activeTab, authToken, isMuted, langMode, selectLanguage, onNavigateTab]
  );

  const handleUserQueryRef = useRef(handleUserQuery);
  handleUserQueryRef.current = handleUserQuery;
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;
  const isContinuousConversationRef = useRef(isContinuousConversation);
  isContinuousConversationRef.current = isContinuousConversation;

  // Keep the recognizer alive across renders so incoming messages do not reset the mic.
  useEffect(() => {
    const voiceEngine = new AssistantVoiceEngine({
      onStartListening: () => {
        setIsListening(true);
        setRobotState('listening');
        setInterimTranscript('');
        setVoiceErrorMessage(null);
      },
      onStopListening: () => {
        setIsListening(false);
        setRobotState((prev) => (prev === 'listening' ? 'idle' : prev));
      },
      onTranscript: (transcript, isFinal, detectedLang) => {
        setInterimTranscript(transcript);
        if (isFinal && transcript.trim()) {
          setInterimTranscript('');
          handleUserQueryRef.current(transcript.trim(), undefined, detectedLang);
        }
      },
      onTranscribing: (busy) => {
        setIsTranscribing(busy);
        setRobotState(busy ? 'thinking' : 'idle');
      },
      onStartSpeaking: (_text, lang, voiceInfo) => {
        setIsSpeaking(true);
        setIsSpeakingPaused(false);
        setSpeakingLanguage(lang);
        setFemaleVoiceInfo(voiceInfo);
        setRobotState('speaking');
      },
      onPauseSpeaking: () => {
        setIsSpeakingPaused(true);
        setRobotState('idle');
      },
      onResumeSpeaking: () => {
        setIsSpeakingPaused(false);
        setRobotState('speaking');
      },
      onStopSpeaking: () => {
        setIsSpeaking(false);
        setIsSpeakingPaused(false);
        setSpeakingMessageId(null);
        setRobotState('idle');
      },
      onContinuousCycleReady: (lang) => {
        if (isContinuousConversationRef.current || listenAfterSpeechRef.current) {
          listenAfterSpeechRef.current = false;
          if (!androidDevice || document.visibilityState === 'visible') voiceEngineRef.current?.startListening(lang);
        }
      },
      onError: (errMsg) => {
        setIsListening(false);
        setIsSpeaking(false);
        setIsSpeakingPaused(false);
        setSpeakingMessageId(null);
        setRobotState('error');
        const t2 = makeT(currentLangRef.current);
        setVoiceErrorMessage(errMsg === AUTO_DETECT_UNAVAILABLE ? t2('drishti.autoDetectUnavailable') : /silence|no speech/i.test(errMsg) ? t2('drishti.noSpeech') : /not supported/i.test(errMsg) ? t2('drishti.voiceUnsupported') : /permission|not-allowed|denied/i.test(errMsg) ? t2('drishti.micPermission') : errMsg);
        setTimeout(() => {
          setRobotState((prev) => (prev === 'error' ? 'idle' : prev));
        }, 4000);
      },
      onVoicesLoaded: () => {
        const currentEngine = voiceEngineRef.current;
        if (currentEngine) {
          setFemaleVoiceInfo(currentEngine.resolveFemaleVoice(currentLangRef.current));
        }
      },
    });

    voiceEngine.setMuted(isMutedRef.current);
    voiceEngine.enableContinuousConversation(isContinuousConversation);
    voiceEngineRef.current = voiceEngine;
    setFemaleVoiceInfo(voiceEngine.resolveFemaleVoice(currentLangRef.current));

    return () => {
      voiceEngine.endConversation();
      voiceEngineRef.current = null;
    };
  }, []);

  useEffect(() => {
    voiceEngineRef.current?.setMuted(isMuted);
  }, [isMuted]);

  // Automatic language detection needs server speech-to-text: the browser recogniser has to be told the language.
  useEffect(() => {
    let active = true;
    fetchServerSpeechSupport().then((available) => { if (active) setServerSpeech(available); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    voiceEngineRef.current?.setAutoDetect(
      (androidDevice || langMode === 'auto') && serverSpeech
        ? (audio, hint) => transcribeSpeech(audio, hint, authTokenRef.current)
        : null
    );
  }, [langMode, serverSpeech]);

  useEffect(() => {
    voiceEngineRef.current?.enableContinuousConversation(isContinuousConversation);
  }, [isContinuousConversation]);

  // Synchronize female voice profile when language changes
  useEffect(() => {
    if (voiceEngineRef.current) {
      setFemaleVoiceInfo(voiceEngineRef.current.resolveFemaleVoice(currentLang));
    }
  }, [currentLang]);

  // Handle Mute Toggle
  const handleToggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      localStorage.setItem(STORAGE_MUTE_KEY, String(next));
      voiceEngineRef.current?.setMuted(next);
      return next;
    });
  }, []);

  // Voice Playback Controls
  const handlePauseVoice = useCallback(() => {
    voiceEngineRef.current?.pauseSpeaking();
  }, []);

  const handleResumeVoice = useCallback(() => {
    voiceEngineRef.current?.resumeSpeaking();
  }, []);

  const handleStopVoice = useCallback(() => {
    voiceEngineRef.current?.stopSpeaking();
  }, []);

  const handleReplayVoice = useCallback(() => {
    voiceEngineRef.current?.replay();
  }, []);

  // Toggle vocalization for individual message
  const handleToggleSpeakMessage = useCallback(
    (msg: ChatMessage) => {
      if (speakingMessageId === msg.id && isSpeaking) {
        if (isSpeakingPaused) {
          voiceEngineRef.current?.resumeSpeaking();
        } else {
          voiceEngineRef.current?.stopSpeaking();
        }
      } else {
        const textToSpeak = msg.speechText || msg.text;
        const msgLang = msg.language || currentLang;
        setSpeakingMessageId(msg.id);
        setSpeakingLanguage(msgLang);
        voiceEngineRef.current?.speakFemale(textToSpeak, msgLang);
      }
    },
    [speakingMessageId, isSpeaking, isSpeakingPaused, currentLang]
  );

  // Handle Speech STT Toggle (Microphone click in text view) with Barge-in
  const handleToggleVoice = useCallback(() => {
    if (androidDevice && wakeEnabled) window.DrishtiPortal?.setWake?.(false, '');
    // 1. Barge-in: If speaking, stop immediately and listen
    if (isSpeaking) {
      voiceEngineRef.current?.interrupt();
      return;
    }

    if (isListening) {
      voiceEngineRef.current?.stopListening();
      setInterimTranscript('');
    } else {
      // The recognizer uses this language; auto mode detects the final transcript script.
      voiceEngineRef.current?.startListening(currentLang);
    }
  }, [isSpeaking, isListening, currentLang, wakeEnabled]);

  // Continuous Female Voice-First Conversation Controls
  const handleStartVoiceConversation = useCallback(() => {
    setIsVoiceConversationActive(true);
    setIsMinimized(false);
    localStorage.setItem(STORAGE_MIN_KEY, 'false');
    voiceEngineRef.current?.enableContinuousConversation(true);
    voiceEngineRef.current?.startListening(currentLang);
  }, [currentLang]);

  // "Hey Drishti" / "Hello Drishti": open the assistant, greet in the user's language and listen for the request.
  useWakeWord({
    enabled: wakeEnabled && (!androidDevice || signedIn),
    paused: isListening || isSpeaking || isThinking || isTranscribing || Boolean(screening) || (androidDevice && listenAfterSpeechRef.current),
    lang: currentLang,
    onWake: () => {
      if (!isOpen) onClose(); // the parent's onClose toggles the panel open
      setIsMinimized(false);
      hasAutoSpokenRef.current = true;
      const greeting = makeT(currentLangRef.current)('drishti.wakeGreeting');
      setMessages((prev) => [...prev, { id: `asst-wake-${Date.now()}`, sender: 'assistant', text: greeting, timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), language: currentLangRef.current }]);
      if (androidDevice && !voiceEngineRef.current?.isSpeechRecognitionSupported()) {
        setVoiceErrorMessage(tr('drishti.androidWakeType'));
        if (!isMuted && voiceEngineRef.current?.isSpeechSynthesisSupported()) voiceEngineRef.current.speakFemale(greeting, currentLangRef.current);
        return;
      }
      if (isMuted || (androidDevice && !voiceEngineRef.current?.isSpeechSynthesisSupported())) {
        voiceEngineRef.current?.startListening(currentLangRef.current);
        return;
      }
      listenAfterSpeechRef.current = true;
      voiceEngineRef.current?.enableContinuousConversation(true);
      voiceEngineRef.current?.speakFemale(greeting, currentLangRef.current);
    },
    onUnavailable: (reason) => {
      setWakeEnabled(false);
      setVoiceErrorMessage(tr(reason === 'permission' ? 'drishti.micPermission'
        : androidDevice ? 'drishti.androidWakeUnavailable' : 'drishti.voiceUnsupported'));
    },
  });

  // Automatically speak welcome guidance (Steps 1, 2, 3) in the active language
  const autoSpeakWelcomeGuidance = useCallback(() => {
    if (hasAutoSpokenRef.current || isMuted) return;
    const welcomeSpeech =
      SUPPORTED_LANGUAGES[currentLang]?.spokenWelcome ||
      SUPPORTED_LANGUAGES.en.spokenWelcome;
    if (!welcomeSpeech || !voiceEngineRef.current) return;

    hasAutoSpokenRef.current = true;
    setSpeakingMessageId('welcome-msg');
    setSpeakingLanguage(currentLang);
    voiceEngineRef.current.speakFemale(welcomeSpeech, currentLang);
  }, [currentLang, isMuted]);

  // Trigger auto-speech when application loads / assistant is open
  useEffect(() => {
    if (isOpen && !isMinimized && !hasAutoSpokenRef.current && !isMuted) {
      // Primary attempt: Speak shortly after mount once voices are initialized
      const timer = setTimeout(() => {
        autoSpeakWelcomeGuidance();
      }, 700);

      // Autoplay fallback: If browser restricts audio before user gesture,
      // trigger auto-speech on the user's first tap/click/touch anywhere on screen
      const handleFirstInteraction = () => {
        if (!hasAutoSpokenRef.current && !isMuted) {
          autoSpeakWelcomeGuidance();
        }
        window.removeEventListener('click', handleFirstInteraction);
        window.removeEventListener('pointerdown', handleFirstInteraction);
        window.removeEventListener('touchstart', handleFirstInteraction);
        window.removeEventListener('keydown', handleFirstInteraction);
      };

      window.addEventListener('click', handleFirstInteraction, { once: true });
      window.addEventListener('pointerdown', handleFirstInteraction, { once: true });
      window.addEventListener('touchstart', handleFirstInteraction, { once: true });
      window.addEventListener('keydown', handleFirstInteraction, { once: true });

      return () => {
        clearTimeout(timer);
        window.removeEventListener('click', handleFirstInteraction);
        window.removeEventListener('pointerdown', handleFirstInteraction);
        window.removeEventListener('touchstart', handleFirstInteraction);
        window.removeEventListener('keydown', handleFirstInteraction);
      };
    }
  }, [isOpen, isMinimized, isMuted, autoSpeakWelcomeGuidance]);

  const handleEndVoiceConversation = useCallback(() => {
    setIsVoiceConversationActive(false);
    voiceEngineRef.current?.endConversation();
    setRobotState('idle');
  }, []);

  const handleInterruptVoice = useCallback(() => {
    voiceEngineRef.current?.interrupt();
  }, []);

  const handleToggleContinuousConversation = useCallback(() => {
    setIsContinuousConversation((prev) => {
      const next = !prev;
      localStorage.setItem(STORAGE_CONTINUOUS_KEY, String(next));
      voiceEngineRef.current?.enableContinuousConversation(next);
      return next;
    });
  }, []);

  // Handle Minimize
  const handleMinimize = useCallback(() => {
    setIsMinimized((prev) => {
      const next = !prev;
      localStorage.setItem(STORAGE_MIN_KEY, String(next));
      return next;
    });
  }, []);

  // Handle Dock Click (floating robot in bottom-right)
  const handleDockClick = useCallback(() => {
    if (isOpen && !isMinimized) {
      setIsMinimized(true);
      localStorage.setItem(STORAGE_MIN_KEY, 'true');
    } else {
      setIsMinimized(false);
      localStorage.setItem(STORAGE_MIN_KEY, 'false');
      if (!isOpen) {
        onClose();
      }
    }
  }, [isOpen, isMinimized, onClose]);

  // Handle Close Button Click (✕ in panel header)
  const handlePanelClose = useCallback(() => {
    setIsMinimized(false);
    localStorage.setItem(STORAGE_MIN_KEY, 'false');
    if (isVoiceConversationActive) {
      voiceEngineRef.current?.endConversation();
      setIsVoiceConversationActive(false);
    }
    onClose();
  }, [onClose, isVoiceConversationActive]);

  // Clear Chat History & Restart
  const handleClearHistory = useCallback(() => {
    setMessages([
      {
        id: 'welcome-msg',
        sender: 'assistant',
        text: SUPPORTED_LANGUAGES[currentLang]?.sampleGreeting || SUPPORTED_LANGUAGES.en.sampleGreeting,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        language: currentLang,
        suggestedActions: SUPPORTED_LANGUAGES[currentLang]?.suggestedQuestions || SUPPORTED_LANGUAGES.en.suggestedQuestions,
      },
    ]);
    voiceEngineRef.current?.stopSpeaking();
    setSpeakingMessageId(null);
    setRobotState('idle');
  }, [currentLang]);

  // Handle Language Selection from Assistant (Auto, te, hi, en)
  const handleLanguageChange = useCallback(
    (lang: LanguageCode) => {
      selectLanguage(lang, true);
      setAppLang(lang);
    },
    [selectLanguage, setAppLang]
  );

  const handleSetAutoMode = useCallback(() => {
    setLangMode('auto');
  }, [setLangMode]);

  // Determine current robot animation state
  const effectiveRobotState: RobotState = isThinking || isTranscribing
    ? 'thinking'
    : isListening
    ? 'listening'
    : isSpeaking && !isSpeakingPaused
    ? 'speaking'
    : robotState !== 'idle'
    ? robotState
    : isHovered
    ? 'hover'
    : 'idle';

  const isVoiceSupported = androidDevice ? serverSpeech && !!navigator.mediaDevices?.getUserMedia : !!voiceEngineRef.current?.isSpeechRecognitionSupported();

  // Localized status text
  const voiceLangKey: VoiceLanguageCode = currentLang === 'te' ? 'te' : currentLang === 'hi' ? 'hi' : 'en';
  const statusDict = VOICE_STATUS_TEXT[voiceLangKey] || VOICE_STATUS_TEXT.en;
  const currentStatusText = isListening
    ? statusDict.listening
    : isTranscribing
    ? tr('drishti.recognising')
    : isThinking
    ? statusDict.processing
    : isSpeaking
    ? statusDict.speaking
    : statusDict.idle;

  return (
    <div className="ai-robot-floating-container" aria-live="polite">
      {/* Expandable Chat Panel */}
      {isOpen && !isMinimized && (
        <AssistantChatPanel
          messages={messages.map((m) => m.id === 'welcome-msg'
            ? { ...m, text: SUPPORTED_LANGUAGES[currentLang]?.sampleGreeting || m.text, language: currentLang, suggestedActions: SUPPORTED_LANGUAGES[currentLang]?.suggestedQuestions || m.suggestedActions }
            : m)}
          wakeEnabled={wakeEnabled}
          onToggleWake={(androidDevice ? signedIn : isVoiceSupported) ? toggleWake : undefined}
          onOpenScreening={() => setScreening({})}
          robotState={effectiveRobotState}
          currentLang={currentLang}
          langMode={langMode}
          onSelectLang={handleLanguageChange}
          onSetAutoMode={handleSetAutoMode}
          onSendMessage={handleUserQuery}
          onToggleVoice={handleToggleVoice}
          isListening={isListening}
          isThinking={isThinking || isTranscribing}
          isMuted={isMuted}
          onToggleMute={handleToggleMute}
          isVoiceSupported={isVoiceSupported}
          interimTranscript={interimTranscript}
          isSpeaking={isSpeaking}
          isSpeakingPaused={isSpeakingPaused}
          speakingLanguage={speakingLanguage}
          onPauseVoice={handlePauseVoice}
          onResumeVoice={handleResumeVoice}
          onStopVoice={handleStopVoice}
          onReplayVoice={handleReplayVoice}
          onToggleSpeakMessage={window.speechSynthesis ? handleToggleSpeakMessage : undefined}
          speakingMessageId={speakingMessageId}
          voiceErrorMessage={voiceErrorMessage}
          onDismissVoiceError={() => setVoiceErrorMessage(null)}
          onMinimize={handleMinimize}
          onClose={handlePanelClose}
          onClearHistory={handleClearHistory}
          onNavigateTab={onNavigateTab}
          isPatient={isPatient}
          quickSuggestions={
            isPatient
              ? currentLang === 'te'
                ? [
                    'నా అపాయింట్‌మెంట్ వివరాలు ఏమిటి?',
                    'రోజువారీ నోటి శుభ్రత ఎలా పాటించాలి?',
                    'దగ్గర్లోని CHC ఆసుపత్రి ఎక్కడ ఉంది?',
                    'నా నోటి స్క్రీనింగ్ రిపోర్ట్ అర్థం ఏమిటి?',
                  ]
                : currentLang === 'hi'
                ? [
                    'मेरी अगली अपॉइंटमेंट कब है?',
                    'दांत और मसूड़ों की सफाई के आसान नियम',
                    'नजदीकी सामुदायिक स्वास्थ्य केंद्र कहां है?',
                    'मेरी ओरल रिपोर्ट का क्या मतलब है?',
                  ]
                : [
                    'When is my next dental appointment?',
                    'Daily oral hygiene and brushing tips',
                    'Where is the nearest CHC hospital?',
                    'Explain my oral screening report',
                  ]
              : SUPPORTED_LANGUAGES[currentLang]?.suggestedQuestions ||
                SUPPORTED_LANGUAGES.en.suggestedQuestions
          }
          activeTab={activeTab}
          isVoiceConversationActive={isVoiceConversationActive}
          onStartVoiceConversation={handleStartVoiceConversation}
          onEndVoiceConversation={handleEndVoiceConversation}
          onInterruptVoice={handleInterruptVoice}
          femaleVoiceInfo={femaleVoiceInfo}
          showTextView={showTextView}
          onToggleShowTextView={() => setShowTextView((prev) => !prev)}
          isContinuousConversation={isContinuousConversation}
          onToggleContinuousConversation={handleToggleContinuousConversation}
          statusText={currentStatusText}
        />
      )}

      {screening && (
        <DrishtiScreening
          lang={currentLang}
          user={currentUser}
          initialPhoto={screening.photo}
          onClose={() => setScreening(null)}
          onNavigate={(hash) => { window.location.hash = hash; }}
          speak={(text) => { if (!isMuted && text) { voiceEngineRef.current?.stopSpeaking(); voiceEngineRef.current?.speakFemale(text, currentLang); } }}
        />
      )}

      {/* Floating Trigger Dock (Bottom-Right Mascot) */}
      <button
        type="button"
        className={`robot-trigger-dock ${isVoiceConversationActive ? 'voice-convo-live' : ''}`}
        onClick={handleDockClick}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        aria-expanded={isOpen && !isMinimized}
        aria-controls="assistant-chat-panel"
        aria-label={isOpen && !isMinimized ? 'Minimize Dr. Drishti AI Guide' : 'Open Dr. Drishti AI Guide'}
        title="Dr. Drishti AI Guide"
      >
        <RobotCharacter
          state={effectiveRobotState}
          size={64}
          showTooltip={!isOpen || isMinimized}
          tooltipText={isVoiceConversationActive ? 'Dr. Drishti Voice Active 🎙️' : 'Chat with Dr. Drishti AI 🤖'}
        />

        <div className="robot-badge-status">
          <span className="status-dot"></span>
          <span>{langMode === 'auto' ? 'AUTO' : currentLang.toUpperCase()}</span>
          {isVoiceConversationActive && <span className="badge-live-mic">🎙️ LIVE</span>}
          {isSpeaking && !isSpeakingPaused && <span>🔊</span>}
        </div>
      </button>
    </div>
  );
};

export default AIRobotAssistant;
