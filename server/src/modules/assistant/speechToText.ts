import { logger } from '../../config/logger.js';
import { getGeminiModelChain, isCloudflareAiConfigured, isGeminiConfigured, postJson, ProviderHttpError } from './aiProviders.js';
import { detectLanguageFromText } from './assistantRoutes.js';

/**
 * Server speech-to-text with spoken-language identification for the Dr. Drishti assistant.
 *
 * The browser recogniser must be told the language in advance, so Telugu spoken while the app is in
 * English comes back as garbled English. Here the recording is transcribed by Gemini (audio input) or,
 * failing that, Cloudflare Workers AI Whisper, both of which identify the language themselves.
 *
 * Audio and transcripts are handled in memory only: nothing is stored, and nothing but provider
 * status codes is logged.
 */
export type SpeechLanguage = 'en' | 'te' | 'hi' | 'ta' | 'kn' | 'ml';
export type SpeechProvider = 'gemini' | 'cloudflare';

export const SPEECH_LANGUAGES: readonly SpeechLanguage[] = ['en', 'te', 'hi', 'ta', 'kn', 'ml'];
export const SPEECH_AUDIO_TYPES: readonly string[] = [
  'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/flac',
];
export const MAX_SPEECH_BYTES = 3 * 1024 * 1024; // ~90 s of 16 kHz mono WAV; the client stops at 30 s

export interface TranscriptionRequest {
  audio: Buffer;
  mimeType: string;
  /** The app's current language, used only when the audio itself is ambiguous. */
  hint?: SpeechLanguage;
}

export interface TranscriptionResult {
  text: string;
  language: SpeechLanguage;
  provider: SpeechProvider;
}

const DEFAULT_WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';
const TOTAL_BUDGET_MS = 25_000;

const LANGUAGE_ALIASES: Record<string, SpeechLanguage> = {
  en: 'en', english: 'en',
  te: 'te', telugu: 'te',
  hi: 'hi', hindi: 'hi',
  ta: 'ta', tamil: 'ta',
  kn: 'kn', kannada: 'kn',
  ml: 'ml', malayalam: 'ml',
};

const LANGUAGE_NAMES: Record<SpeechLanguage, string> = {
  en: 'English', te: 'Telugu', hi: 'Hindi', ta: 'Tamil', kn: 'Kannada', ml: 'Malayalam',
};

const env = (name: string): string => process.env[name]?.trim() || '';

export function isSpeechToTextAvailable(): boolean {
  return isGeminiConfigured() || isCloudflareAiConfigured();
}

/** Maps a provider's language label ("te", "Telugu", "te-IN") to an app language, or null if unsupported. */
export function normaliseSpeechLanguage(value: unknown): SpeechLanguage | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().split(/[-_]/)[0];
  return LANGUAGE_ALIASES[key] ?? null;
}

/**
 * The written script decides first (Telugu script means Telugu, whatever the provider says),
 * then the provider's language label, then Latin text means English, and only then the hint.
 */
export function resolveTranscriptLanguage(text: string, providerLanguage: SpeechLanguage | null, hint: SpeechLanguage = 'en'): SpeechLanguage {
  const byScript = detectLanguageFromText(text);
  if (byScript !== 'en') return byScript;
  if (providerLanguage) return providerLanguage;
  return /\p{Script=Latin}/u.test(text) ? 'en' : hint;
}

function buildGeminiPrompt(hint?: SpeechLanguage): string {
  return [
    'You are the speech-to-text engine of a rural health assistant in Andhra Pradesh, India.',
    'Speakers usually use Telugu, Hindi or English, and often mix English words into Telugu or Hindi.',
    'Transcribe the audio exactly as spoken. Write Telugu in Telugu script and Hindi in Devanagari script;',
    'keep words spoken in English in Latin script. Do not translate, summarise, answer or add anything.',
    'Identify the main language of the speech. If there is no clear speech, return an empty text.',
    hint ? `The app is currently set to ${LANGUAGE_NAMES[hint]}; use that only if the audio is truly ambiguous.` : '',
    'Reply only with JSON: {"text": string, "language": "te" | "hi" | "en" | "ta" | "kn" | "ml"}',
  ].filter(Boolean).join(' ');
}

function parseJsonObject(text: string): any {
  const clean = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  return clean ? JSON.parse(clean) : {};
}

async function transcribeWithGemini(request: TranscriptionRequest, deadline: number): Promise<{ text: string; language: SpeechLanguage | null }> {
  const payload = {
    contents: [{
      role: 'user',
      parts: [
        { text: 'Transcribe this recording.' },
        { inlineData: { mimeType: request.mimeType, data: request.audio.toString('base64') } },
      ],
    }],
    systemInstruction: { parts: [{ text: buildGeminiPrompt(request.hint) }] },
    generationConfig: { maxOutputTokens: 2048, responseMimeType: 'application/json', temperature: 0 },
  };
  let lastError: unknown;
  for (const model of getGeminiModelChain()) {
    try {
      const json = await postJson(`Gemini STT ${model}`, `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { 'x-goog-api-key': env('GEMINI_API_KEY') }, payload, deadline);
      const parts: any[] = json?.candidates?.[0]?.content?.parts || [];
      const parsed = parseJsonObject(parts.filter((part) => typeof part?.text === 'string' && !part.thought).map((part) => part.text).join(''));
      return { text: typeof parsed?.text === 'string' ? parsed.text.trim() : '', language: normaliseSpeechLanguage(parsed?.language) };
    } catch (error) {
      lastError = error;
      const status = error instanceof ProviderHttpError ? error.status : undefined;
      logger.warn({ status, model }, 'Gemini speech-to-text request failed');
      if (status === 400 || status === 401 || status === 403) break; // the key or the audio is the problem, not the model
    }
  }
  throw lastError || new Error('Gemini speech-to-text failed');
}

async function transcribeWithWhisper(request: TranscriptionRequest, deadline: number): Promise<{ text: string; language: SpeechLanguage | null }> {
  const model = env('CLOUDFLARE_STT_MODEL') || DEFAULT_WHISPER_MODEL;
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env('CLOUDFLARE_ACCOUNT_ID'))}/ai/run/${model}`;
  // No `language` parameter: Whisper then identifies the spoken language itself.
  const json = await postJson(`Cloudflare STT ${model}`, url, { Authorization: `Bearer ${env('CLOUDFLARE_API_TOKEN')}` }, {
    audio: request.audio.toString('base64'),
    task: 'transcribe',
    vad_filter: true,
  }, deadline);
  const result = json?.result ?? json;
  return {
    text: typeof result?.text === 'string' ? result.text.trim() : '',
    language: normaliseSpeechLanguage(result?.transcription_info?.language ?? result?.language),
  };
}

const PROVIDERS: Array<{ name: SpeechProvider; configured: () => boolean; run: typeof transcribeWithGemini }> = [
  { name: 'gemini', configured: isGeminiConfigured, run: transcribeWithGemini },
  { name: 'cloudflare', configured: isCloudflareAiConfigured, run: transcribeWithWhisper },
];

/** Transcribes a short recording and identifies its language. Throws when every configured provider fails. */
export async function transcribeSpeech(request: TranscriptionRequest): Promise<TranscriptionResult> {
  const providers = PROVIDERS.filter((provider) => provider.configured());
  if (!providers.length) throw new Error('No speech-to-text provider is configured');

  const deadline = Date.now() + TOTAL_BUDGET_MS;
  let lastError: unknown;
  for (const [index, provider] of providers.entries()) {
    const now = Date.now();
    const providerDeadline = index === providers.length - 1 ? deadline : now + (deadline - now) * 0.6;
    try {
      const { text, language } = await provider.run(request, providerDeadline);
      return { text, language: resolveTranscriptLanguage(text, language, request.hint), provider: provider.name };
    } catch (error) {
      lastError = error;
      logger.warn({ provider: provider.name, err: error instanceof Error ? error.message.slice(0, 160) : 'unknown' }, 'Speech-to-text provider failed');
    }
  }
  throw lastError instanceof Error ? lastError : new Error('All speech-to-text providers failed');
}
