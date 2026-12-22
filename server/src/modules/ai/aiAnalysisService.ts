import axios from 'axios';
import FormData from 'form-data';
import { logger } from '../../config/logger.js';
import { analyzeOralPhotoWithGemini, checkPhotoShowsMouthWithAi, isAnyAiProviderConfigured, OralPhotoAnalysisResult } from '../assistant/geminiService.js';

// Read on each call: server.ts loads .env only after this module has been imported.
const aiServiceUrl = () => (process.env.AI_SERVICE_URL?.trim() || 'http://127.0.0.1:8000').replace(/\/+$/, '');

export interface ScreeningImageQuality {
  ok: boolean;
  reason?: string | null;
  blurScore?: number;
  brightness?: number;
}

export interface OralModelResult {
  label: string;
  confidence: number;
  probabilities: Record<string, number>;
  referToSpecialist: boolean;
  modelVersion: string;
  imageQuality?: ScreeningImageQuality;
}

export interface DentalModelResult {
  findings: Array<{ label: string; probability: number; threshold: number; flagged: boolean }>;
  seeDentistRecommended: boolean;
  modelVersion: string;
  imageQuality?: ScreeningImageQuality;
}

export interface OralImageAnalysis extends OralModelResult {
  geminiAnalysis?: OralPhotoAnalysisResult;
  /** Result of the trained mouth-lining model, when it could read the photo. */
  oralModel?: OralModelResult;
  /** Result of the trained dental model on the same photo, when it could read the photo. */
  dentalModel?: DentalModelResult;
}

export class AiProviderUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = 'AI_PROVIDER_UNAVAILABLE';
}

export class InvalidScreeningImageError extends Error {
  readonly statusCode = 422;
  constructor(message: string, readonly code = 'IMAGE_QUALITY_REJECTED') { super(message); }
}

interface ScreeningImage {
  buffer: Buffer;
  filename: string;
  mimeType: string;
}

const isFraction = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

function toImageQuality(quality: any): { imageQuality?: ScreeningImageQuality } {
  if (!quality) return {};
  return { imageQuality: {
    ok: Boolean(quality.ok),
    reason: quality.reason ?? null,
    ...(typeof quality.blur_score === 'number' ? { blurScore: quality.blur_score } : {}),
    ...(typeof quality.brightness === 'number' ? { brightness: quality.brightness } : {}),
  } };
}

/** Sends the photo to the trained-model service and rejects placeholder models and unreadable photos. */
async function callModelService(path: string, image: ScreeningImage, unavailableMessage: string): Promise<any> {
  let data: any;
  try {
    const formData = new FormData();
    formData.append('image', image.buffer, { filename: image.filename || 'screening.jpg', contentType: image.mimeType });
    const response = await axios.post(`${aiServiceUrl()}${path}`, formData, {
      headers: formData.getHeaders(),
      timeout: 20000,
      maxBodyLength: 9 * 1024 * 1024,
    });
    data = response.data;
  } catch (error) {
    if (axios.isAxiosError(error) && [400, 413, 422].includes(error.response?.status ?? 0)) {
      const detail = error.response?.data?.detail;
      if (detail?.code === 'MOUTH_PHOTO_REQUIRED') {
        throw new InvalidScreeningImageError('Please take a clear close-up inside the mouth showing teeth, gums, tongue or inner cheek.', detail.code);
      }
      throw new InvalidScreeningImageError(detail?.message || 'Please choose a clear JPEG or PNG photo up to 8 MB.');
    }
    logger.error({ path, err: axios.isAxiosError(error) ? error.message : 'Invalid model response' }, 'Trained screening model service is unavailable');
    throw new AiProviderUnavailableError(unavailableMessage);
  }
  if (data?.is_placeholder === true || data?.isPlaceholder === true) {
    throw new AiProviderUnavailableError('The configured screening model is not trained and cannot analyze this image.');
  }
  if (data?.image_quality?.ok === false) {
    throw new InvalidScreeningImageError(data.image_quality.reason || 'The image is not clear enough. Please capture it again.');
  }
  if (data?.mouth_verified !== true) {
    throw new AiProviderUnavailableError('Mouth photo verification is unavailable. Please try again later.');
  }
  return data;
}

/**
 * Run before any optional external provider or text-only fallback sees a photo request.
 * When the trained-model service cannot be reached and a cloud AI is configured, the cloud AI checks the photo instead;
 * a photo it does not accept as a mouth photo is rejected before any detailed analysis.
 */
export async function verifyMouthPhoto(image: ScreeningImage): Promise<void> {
  try {
    await callModelService('/validate-mouth', image, 'Mouth photo verification is unavailable. Please try again later.');
  } catch (error) {
    if (!(error instanceof AiProviderUnavailableError) || !isAnyAiProviderConfigured()) throw error;
    logger.warn('Mouth photo check service unavailable; using cloud AI to check the photo');
    let check: Awaited<ReturnType<typeof checkPhotoShowsMouthWithAi>>;
    try {
      check = await checkPhotoShowsMouthWithAi({ imageBase64: image.buffer.toString('base64'), mimeType: image.mimeType });
    } catch (aiError) {
      logger.warn({ err: aiError instanceof Error ? aiError.message.slice(0, 200) : 'unknown' }, 'Cloud AI mouth photo check failed');
      throw error;
    }
    if (!check.showsMouth) {
      throw new InvalidScreeningImageError('Please take a clear close-up inside the mouth showing teeth, gums, tongue or inner cheek.', 'MOUTH_PHOTO_REQUIRED');
    }
  }
}

/** Module A: trained mouth-lining model (normal, benign_inflammatory, opmd, suspected_malignant). */
export async function runOralModel(image: ScreeningImage): Promise<OralModelResult> {
  const data = await callModelService('/predict', image, 'Oral screening is temporarily unavailable. No result was saved; please try again when the screening service is online.');
  if (typeof data?.label !== 'string' || !data.label.trim()) {
    throw new AiProviderUnavailableError('The screening model did not return a usable result.');
  }
  if (!isFraction(data.confidence)) {
    throw new AiProviderUnavailableError('The screening model did not return a valid confidence value.');
  }
  return {
    label: data.label,
    confidence: data.confidence,
    probabilities: data.probabilities && typeof data.probabilities === 'object' ? data.probabilities : {},
    referToSpecialist: Boolean(data.refer_to_specialist),
    modelVersion: String(data.model_version || 'configured-screening-model'),
    ...toImageQuality(data.image_quality),
  };
}

/** Module B: trained dental model (caries, gingivitis). */
export async function runDentalModel(image: ScreeningImage): Promise<DentalModelResult> {
  const data = await callModelService('/predict/dental', image, 'Dental screening is temporarily unavailable. No result was saved; please try again when the screening service is online.');
  const findings = Array.isArray(data?.findings) ? data.findings : null;
  if (!findings || !findings.every((item: any) => typeof item?.label === 'string' && isFraction(item.probability) && isFraction(item.threshold))) {
    throw new AiProviderUnavailableError('The dental screening model did not return usable findings.');
  }
  return {
    findings: findings.map((item: any) => ({ label: item.label, probability: item.probability, threshold: item.threshold, flagged: Boolean(item.flagged) })),
    seeDentistRecommended: Boolean(data.see_dentist_recommended),
    modelVersion: String(data.model_version || 'configured-dental-model'),
    ...toImageQuality(data.image_quality),
  };
}

/** Both trained models on one photo. A model that fails is left out; `oralError` says why the oral model has no result. */
export async function runTrainedModels(image: ScreeningImage): Promise<{ oralModel?: OralModelResult; dentalModel?: DentalModelResult; oralError?: unknown }> {
  const [oral, dental] = await Promise.allSettled([runOralModel(image), runDentalModel(image)]);
  for (const outcome of [oral, dental]) {
    if (outcome.status === 'rejected' && outcome.reason instanceof InvalidScreeningImageError) throw outcome.reason;
  }
  return {
    ...(oral.status === 'fulfilled' ? { oralModel: oral.value } : { oralError: oral.reason }),
    ...(dental.status === 'fulfilled' ? { dentalModel: dental.value } : {}),
  };
}

/**
 * Screens one photo with both trained models and, when a cloud AI key is configured, the detailed description
 * from Gemini, Grok or Cloudflare. They run in parallel and each result is kept separately.
 * When the cloud AI answers it is the main result; the trained models are stored alongside as a secondary view.
 */
export async function analyzeOralScreeningImage(input: ScreeningImage & {
  patientNote?: string;
  language?: 'en' | 'te' | 'hi' | 'ta' | 'kn' | 'ml';
}): Promise<OralImageAnalysis> {
  const describePhoto = async (): Promise<OralPhotoAnalysisResult | undefined> => {
    if (!isAnyAiProviderConfigured()) return undefined;
    try {
      return await analyzeOralPhotoWithGemini({
        imageBase64: input.buffer.toString('base64'),
        mimeType: input.mimeType,
        patientNote: input.patientNote,
        language: input.language,
      });
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }, 'Cloud AI image analysis failed; using the trained models only');
      return undefined;
    }
  };

  if (isAnyAiProviderConfigured()) await verifyMouthPhoto(input);
  const [geminiAnalysis, { oralModel, dentalModel, oralError }] = await Promise.all([describePhoto(), runTrainedModels(input)]);
  const trained = { ...(oralModel ? { oralModel } : {}), ...(dentalModel ? { dentalModel } : {}) };

  if (!geminiAnalysis) {
    if (!oralModel) throw oralError;
    return { ...oralModel, ...trained };
  }

  const imageQuality = oralModel?.imageQuality;
  return {
    label: geminiAnalysis.riskTier,
    confidence: geminiAnalysis.confidenceScore,
    probabilities: {},
    // The cloud AI is the main result; the trained model's own referral flag stays in oralModel for the secondary view.
    referToSpecialist: geminiAnalysis.recommendedDoctor.urgency === 'urgent',
    modelVersion: cloudModelVersion(geminiAnalysis),
    ...(imageQuality ? { imageQuality } : {}),
    geminiAnalysis,
    ...trained,
  };
}

export function cloudModelVersion(analysis: OralPhotoAnalysisResult): string {
  return `${analysis.analyzedByProvider || 'gemini'}-vision-${analysis.analyzedByModel}`;
}

/** Stored Module A / Module B sub-documents. Module A holds the trained model's own result whenever it is available. */
export function toScreeningModules(analysis: Pick<OralImageAnalysis, keyof OralModelResult | 'oralModel' | 'dentalModel'>, imageRef?: string) {
  const a = analysis.oralModel || analysis;
  return {
    moduleA: { label: a.label, confidence: a.confidence, probabilities: a.probabilities, modelVersion: a.modelVersion, source: 'server' as const, imageRef, ...(a.imageQuality ? { imageQuality: a.imageQuality } : {}) },
    ...(analysis.dentalModel ? { moduleB: { ...analysis.dentalModel, source: 'server' as const, imageRef } } : {}),
  };
}
