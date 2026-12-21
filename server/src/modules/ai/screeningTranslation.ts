/**
 * Shows a screening result in the language the user picked, even when the AI wrote it in another language.
 *
 * The free text of the cloud AI result is translated once per screening and language, through the same providers
 * (Gemini → Grok → Cloudflare), and cached in its own collection. The screening record itself is never modified
 * (Invariant 6) and clinician text is never machine-translated or replaced (Invariant 1). Every translated string
 * passes the prohibited-terms filter again; anything that fails it falls back to the original text.
 */
import mongoose, { Schema } from 'mongoose';
import { logger } from '../../config/logger.js';
import { isAnyAiProviderConfigured, requestAiJson } from '../assistant/aiProviders.js';
import { isUnsafePatientText } from '../assistant/geminiService.js';
import type { SummaryLanguage } from './patientScreeningSummary.js';

const LANGUAGE_NAME: Record<SummaryLanguage, string> = { en: 'English', te: 'Telugu (తెలుగు script)', hi: 'Hindi (हिन्दी, Devanagari script)' };
const TEXT_FIELDS = ['summary', 'observedCondition', 'anatomicalSite', 'imageObservation'] as const;
const LIST_FIELDS = ['visualFindings', 'possibleConditions', 'possibleCauses', 'reasons', 'warningSigns', 'thingsToAvoid', 'whatToTellDoctor', 'whenToSeekReview'] as const;
const STEP_FIELDS = ['suggestedDoctorType', 'facility', 'reason'] as const;
const TRANSLATE_TIMEOUT_MS = 25_000;

interface IScreeningTranslation {
  screeningId: string;
  language: SummaryLanguage;
  fields: Record<string, unknown>;
  provider?: string;
  model?: string;
  createdAt: Date;
}

const ScreeningTranslationSchema = new Schema<IScreeningTranslation>({
  screeningId: { type: String, required: true },
  language: { type: String, required: true, enum: ['en', 'te', 'hi'] },
  fields: { type: Schema.Types.Mixed, required: true },
  provider: String,
  model: String,
  createdAt: { type: Date, default: Date.now },
}, { collection: 'screening_translations', minimize: false });
ScreeningTranslationSchema.index({ screeningId: 1, language: 1 }, { unique: true });

export const ScreeningTranslation = (mongoose.models.ScreeningTranslation as mongoose.Model<IScreeningTranslation>)
  || mongoose.model<IScreeningTranslation>('ScreeningTranslation', ScreeningTranslationSchema);

type Summary = Record<string, any> & { nextStep?: Record<string, any>; textLanguage?: SummaryLanguage };

/** The translatable free text of a summary, without empty values. */
export function collectTranslatableText(summary: Summary): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of TEXT_FIELDS) if (typeof summary[key] === 'string' && summary[key]) out[key] = summary[key];
  for (const key of LIST_FIELDS) if (Array.isArray(summary[key]) && summary[key].length) out[key] = summary[key];
  for (const key of STEP_FIELDS) if (typeof summary.nextStep?.[key] === 'string' && summary.nextStep[key]) out[`nextStep.${key}`] = summary.nextStep[key];
  return out;
}

/** Keeps each translated value only when it has the original's shape and passes the safety filter; otherwise the original. */
export function sanitizeTranslation(source: Record<string, unknown>, translated: Record<string, unknown>): Record<string, unknown> {
  const ok = (value: unknown, max: number): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= max && !isUnsafePatientText(value);
  const out: Record<string, unknown> = {};
  for (const [key, original] of Object.entries(source)) {
    const value = translated?.[key];
    if (typeof original === 'string') out[key] = ok(value, 2000) ? value.trim() : original;
    else if (Array.isArray(original)) {
      out[key] = Array.isArray(value) && value.length === original.length
        ? original.map((item, index) => (ok(value[index], 500) ? (value[index] as string).trim() : item))
        : original;
    }
  }
  return out;
}

/** Puts flat translated fields (as produced by sanitizeTranslation) over the summary. */
export function applyTranslation(summary: Summary, fields: Record<string, unknown>): Summary {
  const result: Summary = { ...summary, nextStep: summary.nextStep ? { ...summary.nextStep } : summary.nextStep };
  for (const [key, value] of Object.entries(fields)) {
    if (key.startsWith('nextStep.')) { if (result.nextStep) result.nextStep[key.slice(9)] = value; } else result[key] = value;
  }
  return result;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('translation timed out')), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

/**
 * Returns the summary in `language`. When the AI text is already in that language, or no AI provider is available,
 * the summary is returned unchanged with `translation.status` saying why.
 */
export async function localizeSummary(screeningId: string, summary: Summary, language: SummaryLanguage): Promise<Summary> {
  const from = summary.textLanguage || 'en';
  const source = collectTranslatableText(summary);
  if (from === language || !Object.keys(source).length) return { ...summary, translation: { status: 'original', language: from } };

  try {
    const cached = await ScreeningTranslation.findOne({ screeningId, language }).lean();
    if (cached) return { ...applyTranslation(summary, sanitizeTranslation(source, cached.fields)), textLanguage: language, translation: { status: 'translated', language, from } };
    if (!isAnyAiProviderConfigured()) return { ...summary, translation: { status: 'unavailable', language: from } };

    const { parsed, provider, model } = await withTimeout(requestAiJson({
      system: [
        `Translate the values of this JSON object from ${LANGUAGE_NAME[from]} to ${LANGUAGE_NAME[language]} for a patient in a rural tribal area.`,
        'Use simple everyday words. Keep the same keys, the same structure and the same number of items in every list.',
        'Do not add, remove or change any meaning. Do not name diseases that are not already named. Return only the JSON object.',
      ].join(' '),
      turns: [{ role: 'user', text: JSON.stringify(source) }],
      maxOutputTokens: 2048,
    }, (value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('translation is not an object');
    }), TRANSLATE_TIMEOUT_MS);

    const fields = sanitizeTranslation(source, parsed);
    await ScreeningTranslation.updateOne({ screeningId, language }, { $setOnInsert: { fields, provider, model, createdAt: new Date() } }, { upsert: true });
    return { ...applyTranslation(summary, fields), textLanguage: language, translation: { status: 'translated', language, from } };
  } catch (error) {
    logger.warn({ screeningId, language, err: error instanceof Error ? error.message.slice(0, 160) : 'unknown' }, 'Screening summary translation failed; returning the original text');
    return { ...summary, translation: { status: 'unavailable', language: from } };
  }
}
