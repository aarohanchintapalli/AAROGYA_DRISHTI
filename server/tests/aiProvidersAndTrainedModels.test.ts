import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { getConfiguredAiProviders, isAnyAiProviderConfigured } from '../src/modules/assistant/aiProviders.js';
import { analyzeOralPhotoWithGemini } from '../src/modules/assistant/geminiService.js';
import { analyzeOralScreeningImage, InvalidScreeningImageError, toScreeningModules } from '../src/modules/ai/aiAnalysisService.js';
import { buildPatientScreeningSummary } from '../src/modules/ai/patientScreeningSummary.js';

const visionJson = {
  observedCondition: 'A pale area is visible.',
  conditionCategory: 'white_lesion',
  riskTier: 'low_risk_support',
  confidenceScore: 0.8,
  anatomicalSite: 'Inner cheek',
  visualFindings: ['Pale patch'],
  recommendedDoctor: { specialty: 'Dentist', facility: 'District hospital', urgency: 'routine', timelineDays: 30, consultationReason: 'Routine review' },
  answerText: 'A pale area is visible.',
  speechText: 'A pale area is visible.',
};
const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
const fail = (status: number) => ({ ok: false, status, text: async () => 'unavailable' });
const geminiReply = (text: string) => ok({ candidates: [{ content: { parts: [{ text }] } }] });
const grokReply = (text: string) => ok({ output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text }] }] });
const cloudflareReply = (text: string) => ok({ choices: [{ message: { content: text } }] });

/** Replaces fetch with one handler per provider host. */
function stubProviders(handlers: { gemini?: () => any; grok?: () => any; cloudflare?: () => any }) {
  const calls: Array<{ provider: string; url: string; headers: any; body: any }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
    const host = new URL(String(url)).hostname;
    const provider = host === 'generativelanguage.googleapis.com' ? 'gemini' : host === 'api.grok.com' ? 'grok' : host === 'api.cloudflare.com' ? 'cloudflare' : host;
    calls.push({ provider, url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return (handlers as any)[provider]!();
  }));
  return calls;
}

const photo = { imageBase64: 'aGVsbG8=', mimeType: 'image/jpeg', language: 'en' as const };

beforeEach(() => {
  for (const name of ['AI_PROVIDER_ORDER', 'GEMINI_API_KEY', 'XAI_API_KEY', 'XAI_MODEL', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_AI_MODEL', 'GEMINI_FALLBACK_MODELS']) vi.stubEnv(name, '');
  vi.stubEnv('GEMINI_ATTEMPTS_PER_MODEL', '1');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Cloud AI providers', () => {
  it('uses only configured providers, in the configured order', () => {
    expect(isAnyAiProviderConfigured()).toBe(false);
    vi.stubEnv('GEMINI_API_KEY', 'g');
    vi.stubEnv('XAI_API_KEY', 'x');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'c');
    expect(getConfiguredAiProviders()).toEqual(['gemini', 'grok']); // Cloudflare also needs its account ID
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acc');
    expect(getConfiguredAiProviders()).toEqual(['gemini', 'grok', 'cloudflare']);
    vi.stubEnv('AI_PROVIDER_ORDER', 'cloudflare, grok, unknown');
    expect(getConfiguredAiProviders()).toEqual(['cloudflare', 'grok']);
  });

  it('falls back from Gemini to Grok to Cloudflare and keeps keys out of URLs', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'gem-key');
    vi.stubEnv('XAI_API_KEY', 'xai-key');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acc-1');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-token');
    const calls = stubProviders({ gemini: () => fail(403), grok: () => fail(401), cloudflare: () => cloudflareReply('```json\n' + JSON.stringify(visionJson) + '\n```') });

    const result = await analyzeOralPhotoWithGemini(photo);

    expect(calls.map((call) => call.provider)).toEqual(['gemini', 'grok', 'cloudflare']);
    expect(calls.every((call) => !/gem-key|xai-key|cf-token/.test(call.url))).toBe(true);
    expect(calls[2].url).toContain('/accounts/acc-1/ai/v1/chat/completions');
    expect(calls[2].headers.Authorization).toBe('Bearer cf-token');
    expect(calls[2].body.messages.at(-1).content[1].image_url.url).toBe('data:image/jpeg;base64,aGVsbG8=');
    expect(result.analyzedByProvider).toBe('cloudflare');
  });

  it('sends Grok the photo without storing it, and applies the same wording filter to its answer', async () => {
    vi.stubEnv('XAI_API_KEY', 'xai-key');
    const calls = stubProviders({ grok: () => grokReply(JSON.stringify({ ...visionJson, possibleConditions: ['mouth ulcer', 'oral carcinoma'] })) });

    const result = await analyzeOralPhotoWithGemini(photo);

    expect(calls[0].body.store).toBe(false);
    expect(calls[0].body.input.at(-1).content[0]).toMatchObject({ type: 'input_image', image_url: 'data:image/jpeg;base64,aGVsbG8=' });
    expect(result.analyzedByProvider).toBe('grok');
    expect(result.possibleConditions).toEqual(['mouth ulcer']);
  });

  it('moves on when a provider keeps returning unusable output', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g');
    vi.stubEnv('XAI_API_KEY', 'x');
    const calls = stubProviders({ gemini: () => geminiReply('{"riskTier":'), grok: () => grokReply(JSON.stringify(visionJson)) });
    const result = await analyzeOralPhotoWithGemini(photo);
    expect(calls.map((call) => call.provider)).toEqual(['gemini', 'gemini', 'grok']);
    expect(result.analyzedByProvider).toBe('grok');
  });
});

describe('Trained models alongside cloud AI', () => {
  const image = { buffer: Buffer.from('synthetic'), filename: 'oral.jpg', mimeType: 'image/jpeg' };
  const oral = { label: 'suspected_malignant', confidence: 0.91, probabilities: { suspected_malignant: 0.91 }, refer_to_specialist: true, model_version: 'v4.1.0-test', is_placeholder: false, image_quality: { ok: true, reason: null, blur_score: 90, brightness: 120 } };
  const dental = { findings: [{ label: 'caries', probability: 0.4, threshold: 0.037, flagged: true }, { label: 'gingivitis', probability: 0.01, threshold: 0.029, flagged: false }], see_dentist_recommended: true, model_version: 'v4.0.0-test', is_placeholder: false, image_quality: { ok: true, reason: null } };
  const stubModels = (oralData: any, dentalData: any) => vi.spyOn(axios, 'post').mockImplementation(async (url: string) => {
    const data = url.endsWith('/validate-mouth') ? {} : url.endsWith('/predict/dental') ? dentalData : oralData;
    if (data instanceof Error) throw data;
    return { data: { ...data, mouth_verified: true } } as any;
  });

  it('runs both trained models even when cloud AI answers, and keeps the cloud AI as the main result', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g');
    stubProviders({ gemini: () => geminiReply(JSON.stringify(visionJson)) });
    const post = stubModels(oral, dental);

    const analysis = await analyzeOralScreeningImage(image);

    expect(post).toHaveBeenCalledTimes(3);
    expect(post.mock.calls[0][0]).toMatch(/\/validate-mouth$/);
    expect(analysis.geminiAnalysis?.riskTier).toBe('low_risk_support');
    expect(analysis.oralModel?.label).toBe('suspected_malignant');
    expect(analysis.dentalModel?.findings).toHaveLength(2);
    expect(analysis.referToSpecialist).toBe(false);
    expect(analysis.oralModel?.referToSpecialist).toBe(true);

    const summary = buildPatientScreeningSummary({ screeningId: 'S', label: analysis.label, confidence: analysis.confidence, geminiAnalysis: analysis.geminiAnalysis, ...toScreeningModules(analysis, 'file_1') });
    expect(summary.riskLevel).toBe('low');
    expect(summary.trainedModels).toMatchObject({ lesion: { group: 'high_concern', confidence: 0.91, referralNeeded: true }, dental: [{ finding: 'caries', flagged: true }, { finding: 'gingivitis', flagged: false }] });
    expect(JSON.stringify(summary)).not.toMatch(/malignant|opmd/i);
  });

  it('works with the trained models alone and with cloud AI alone', async () => {
    stubModels(oral, dental);
    const trainedOnly = await analyzeOralScreeningImage(image);
    expect(trainedOnly).toMatchObject({ label: 'suspected_malignant', modelVersion: 'v4.1.0-test' });
    expect(trainedOnly.dentalModel?.seeDentistRecommended).toBe(true);

    vi.stubEnv('XAI_API_KEY', 'x');
    stubProviders({ grok: () => grokReply(JSON.stringify(visionJson)) });
    stubModels(new Error('offline'), new Error('offline'));
    const cloudOnly = await analyzeOralScreeningImage(image);
    expect(cloudOnly.modelVersion).toBe('grok-vision-grok-4.7');
    expect(cloudOnly.oralModel).toBeUndefined();
    expect(toScreeningModules(cloudOnly).moduleA.label).toBe('low_risk_support');
  });

  it('does not send images rejected by the mouth check to cloud AI analysis', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g');
    const calls = stubProviders({ gemini: () => geminiReply(JSON.stringify(visionJson)) });
    const post = vi.spyOn(axios, 'post');
    post.mockRejectedValueOnce({ isAxiosError: true, response: { status: 422, data: { detail: { code: 'MOUTH_PHOTO_REQUIRED' } } } });
    await expect(analyzeOralScreeningImage(image)).rejects.toMatchObject({ code: 'MOUTH_PHOTO_REQUIRED', statusCode: 422 });
    expect(calls).toHaveLength(0);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('uses Gemini alone when the trained-model service is down, after Gemini accepts the mouth photo', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g');
    const replies = [JSON.stringify({ showsMouth: true }), JSON.stringify(visionJson)];
    const calls = stubProviders({ gemini: () => geminiReply(replies.shift()!) });
    vi.spyOn(axios, 'post').mockRejectedValue(new Error('404 Not Found'));

    const analysis = await analyzeOralScreeningImage(image);

    expect(calls).toHaveLength(2);
    expect(calls[0].body.systemInstruction?.parts?.[0]?.text ?? JSON.stringify(calls[0].body)).toMatch(/showsMouth/);
    expect(analysis.geminiAnalysis?.riskTier).toBe('low_risk_support');
    expect(analysis.modelVersion).toMatch(/^gemini-vision-/);
    expect(analysis.oralModel).toBeUndefined();
    expect(analysis.dentalModel).toBeUndefined();
  });

  it('rejects the photo when the trained-model service is down and Gemini says it is not a mouth', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g');
    const calls = stubProviders({ gemini: () => geminiReply(JSON.stringify({ showsMouth: false })) });
    vi.spyOn(axios, 'post').mockRejectedValue(new Error('offline'));
    await expect(analyzeOralScreeningImage(image)).rejects.toMatchObject({ code: 'MOUTH_PHOTO_REQUIRED', statusCode: 422 });
    expect(calls).toHaveLength(1);
  });

  it('still returns 503 when both the trained-model service and the cloud AI check fail', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g');
    stubProviders({ gemini: () => fail(500) });
    vi.spyOn(axios, 'post').mockRejectedValue(new Error('offline'));
    await expect(analyzeOralScreeningImage(image)).rejects.toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE', statusCode: 503 });
  });

  it('never returns a made-up result when nothing could analyse the photo', async () => {
    stubModels(new Error('offline'), dental);
    await expect(analyzeOralScreeningImage(image)).rejects.toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE' });
    stubModels({ ...oral, image_quality: { ok: false, reason: 'Too blurry' } }, dental);
    await expect(analyzeOralScreeningImage(image)).rejects.toBeInstanceOf(InvalidScreeningImageError);
    stubModels({ ...oral, is_placeholder: true }, dental);
    await expect(analyzeOralScreeningImage(image)).rejects.toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE' });
  });
});
