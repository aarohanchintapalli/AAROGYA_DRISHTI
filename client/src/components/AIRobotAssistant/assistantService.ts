import { androidDevice } from '../../services/deviceInference';
import { LanguageCode, translations } from '../../i18n';
import {
  AssistantAnswer,
  generateLocalAssistantResponse,
} from './multilingualAssistantService';
import { detectLanguageFromText } from './languageDetector';

const LANGUAGE_CODES: LanguageCode[] = ['en', 'te', 'hi', 'ta', 'kn', 'ml'];

export interface ChatHistoryEntry {
  sender: 'user' | 'assistant';
  text: string;
  language?: string;
}

export interface AssistantQueryOptions {
  query: string;
  language: LanguageCode;
  languageMode?: 'auto' | 'manual';
  activeTab?: string;
  authToken?: string;
  conversationHistory?: ChatHistoryEntry[];
  image?: string;
  mimeType?: string;
}

/**
 * Remove markdown symbols, asterisks, hash headers, bullet points, emojis and URLs
 * so speechText is 100% natural and clean for speech synthesis.
 */
export function cleanSpeechText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[*_#`~>[\]()]/g, '')
    .replace(/[•●▪■]/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface SpeechTranscript {
  text: string;
  language: LanguageCode;
}

/** True when the server can transcribe speech and identify its language (a Gemini or Cloudflare key is configured). */
export async function fetchServerSpeechSupport(): Promise<boolean> {
  try {
    const res = await fetch('/api/v1/assistant/voice-capabilities');
    if (!res.ok) return false;
    const payload = await res.json();
    return Boolean(payload?.data?.transcription);
  } catch {
    return false;
  }
}

/**
 * Sends one recorded utterance for transcription with language identification.
 * Returns null when the service is unreachable or fails, so the caller can fall back to the browser recogniser.
 */
export async function transcribeSpeech(audio: Blob, hint: LanguageCode, authToken?: string): Promise<SpeechTranscript | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    const form = new FormData();
    form.append('audio', audio, audio.type === 'audio/wav' ? 'speech.wav' : 'speech.webm');
    form.append('language', hint);
    const res = await fetch('/api/v1/assistant/transcribe', {
      method: 'POST',
      headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
      body: form,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const payload = await res.json();
    const data = payload?.data;
    if (!data || typeof data.text !== 'string') return null;
    return { text: data.text, language: LANGUAGE_CODES.includes(data.language) ? data.language : hint };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function askAssistant(
  options: AssistantQueryOptions
): Promise<AssistantAnswer> {
  const {
    query,
    language,
    languageMode = 'auto',
    activeTab = 'dashboard',
    authToken,
    conversationHistory = [],
    image,
    mimeType = 'image/jpeg',
  } = options;

  if (androidDevice && image) {
    try {
      const raw = image.startsWith('data:') ? image : 'data:' + mimeType + ';base64,' + image;
      if (!/^data:image\/(jpeg|png);base64,/i.test(raw) || raw.length>11200000) throw new Error('Invalid image');
      const { checkUploadPhoto } = await import('../../services/aiEngineService');
      await checkUploadPhoto(await (await fetch(raw)).blob());
    } catch {
      const message = translations[language]?.portal?.screening?.mouthRequired || translations.en.portal.screening.mouthRequired;
      return { answerText: message, speechText: message, language, topic: 'photo_error', animation: 'error', suggestedActions: [] };
    }
  }

  // Recent 6 turns history to preserve context without excessive payload
  const recentHistory = conversationHistory.slice(-6).map((item) => ({
    role: item.sender === 'user' ? 'user' : 'assistant',
    text: item.text,
  }));

  // Allow a sleeping Render service to wake before showing the retry action.
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), androidDevice && !image ? 20000 : 75000);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }

    // The public text endpoint accepts forms. Keep authenticated and image payloads as JSON.
    const guestText = androidDevice && !authToken && !image;
    const form = new URLSearchParams();
    if (guestText) {
      delete headers['Content-Type'];
      form.set('message', query);
      form.set('language', language);
      form.set('languageMode', languageMode);
      form.set('context[activeTab]', activeTab);
      recentHistory.forEach((turn, index) => {
        form.set('conversationHistory[' + index + '][role]', turn.role);
        form.set('conversationHistory[' + index + '][text]', turn.text);
      });
    }
    const res = await fetch('/api/v1/assistant/query', {
      method: 'POST',
      headers,
      body: guestText ? form : JSON.stringify({
        message: query,
        query,
        language,
        languageMode,
        context: { activeTab },
        conversationHistory: recentHistory,
        image,
        imageBase64: image,
        mimeType,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (image && !res.ok) {
      const payload = await res.json().catch(() => null);
      const copy = translations[language]?.portal?.screening ?? translations.en.portal.screening;
      const message = payload?.error?.code === 'MOUTH_PHOTO_REQUIRED'
        ? copy.mouthRequired || translations.en.portal.screening.mouthRequired
        : payload?.error?.message || copy.checkUnavailable || translations.en.portal.screening.checkUnavailable;
      return { answerText: message, speechText: message, language, topic: 'photo_error', animation: 'error', suggestedActions: [] };
    }
    if (res.ok) {
      const payload = await res.json();
      if (payload.success && payload.data) {
        const data = payload.data;
        const answerText = data.answerText || data.response || '';
        const responseLanguage =
          languageMode === 'manual'
            ? language
            : LANGUAGE_CODES.includes(data.language)
              ? data.language
              : language;
        const answerLanguageMismatch =
          answerText && detectLanguageFromText(answerText, responseLanguage) !== responseLanguage;
        const rawSpeech = data.speechText || answerText;
        const speechLanguageMismatch =
          rawSpeech && detectLanguageFromText(rawSpeech, responseLanguage) !== responseLanguage;
        let spokenText = rawSpeech;

        if (answerLanguageMismatch || speechLanguageMismatch) {
          const localizedAnswer = generateLocalAssistantResponse(query, responseLanguage, activeTab);
          if (answerLanguageMismatch) {
            return {
              ...localizedAnswer,
              speechText: cleanSpeechText(localizedAnswer.speechText || localizedAnswer.answerText),
            };
          }
          spokenText = localizedAnswer.speechText || localizedAnswer.answerText;
        }

        return {
          answerText,
          speechText: cleanSpeechText(spokenText),
          language: responseLanguage,
          topic: data.topic || 'general',
          animation:
            data.animation === 'warning' || data.animation === 'error'
              ? 'error'
              : 'speaking',
          navigateTo: data.navigateTo || null,
          suggestedActions: data.suggestedActions || [],
          doctorRecommendation: data.doctorRecommendation || undefined,
          photoAnalysis: data.photoAnalysis || undefined,
        };
      }
    }
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError' && !(androidDevice && !image)) {
      const timeoutMessages: Record<string, { written: string; spoken: string }> = {
        te: {
          written: 'సమాధానం ఇవ్వడంలో ఆలస్యం అయింది (75 సెకన్లు). దయచేసి నెట్‌వర్క్ తనిఖీ చేసి మరలా అడగండి.',
          spoken: 'సమాధానం ఇవ్వడంలో ఆలస్యం అయింది. దయచేసి మరొకసారి ప్రయత్నించండి.',
        },
        hi: {
          written: 'सर्वर से उत्तर मिलने में समय लगा (75 सेकंड)। कृपया नेटवर्क जांचें और पुनः प्रयास करें।',
          spoken: 'उत्तर मिलने में समय लग रहा है। कृपया पुनः प्रयास करें।',
        },
        en: {
          written: 'The response timed out after 75 seconds. Please check your network and try asking again.',
          spoken: 'The response timed out. Please try asking your question again.',
        },
      };
      const msg = timeoutMessages[language] || timeoutMessages.en;
      return {
        answerText: msg.written,
        speechText: msg.spoken,
        language,
        topic: 'timeout',
        animation: 'error',
        suggestedActions: ['Try again', 'Check connection'],
      };
    }
    // Network offline - seamlessly use local multilingual engine
  }

  if (image) {
    const message = translations[language]?.portal?.screening?.checkUnavailable || translations.en.portal.screening.checkUnavailable;
    return { answerText: message, speechText: message, language, topic: 'photo_error', animation: 'error', suggestedActions: [] };
  }

  // Resilient fallback to local comprehensive knowledge base
  const localRes = generateLocalAssistantResponse(query, language, activeTab);
  return {
    ...localRes,
    answerText: androidDevice ? (language === 'te' ? 'ఆఫ్‌లైన్ సహాయం' : language === 'hi' ? 'ऑफ़लाइन सहायता' : 'Offline help') + '\n\n' + localRes.answerText : localRes.answerText,
    speechText: cleanSpeechText(localRes.speechText || localRes.answerText),
  };
}
