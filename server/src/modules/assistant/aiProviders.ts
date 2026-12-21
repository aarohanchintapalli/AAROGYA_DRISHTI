import { logger } from '../../config/logger.js';

/**
 * Cloud AI providers used for photo descriptions and chat: Google Gemini, xAI Grok and Cloudflare Workers AI.
 *
 * A provider takes part only when its key is configured. Providers are tried in AI_PROVIDER_ORDER
 * (default: gemini, grok, cloudflare); if one is down, rate-limited or returns unusable output, the next one is used.
 * Keys travel in headers only, so they never appear in URLs or logs.
 */
export type AiProviderName = 'gemini' | 'grok' | 'cloudflare';

export interface AiRequest {
  system: string;
  turns: Array<{ role: 'user' | 'assistant'; text: string }>;
  /** Attached to the last user turn. */
  image?: { mimeType: string; base64: string };
  /** More photos of the same subject, after `image`. Gemini and Grok receive them all; Cloudflare only `image`. */
  extraImages?: Array<{ mimeType: string; base64: string }>;
  maxOutputTokens: number;
}

interface AiReply {
  text: string;
  model: string;
}

const DEFAULT_ORDER: AiProviderName[] = ['gemini', 'grok', 'cloudflare'];
const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
const DEFAULT_GROK_MODEL = 'grok-4.7';
const DEFAULT_CLOUDFLARE_MODEL = '@cf/google/gemma-4-26b-a4b-it';
const MAX_CALL_MS = 45_000;
const MIN_CALL_MS = 3_000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

const env = (name: string): string => process.env[name]?.trim() || '';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function isGeminiConfigured(): boolean {
  return Boolean(env('GEMINI_API_KEY'));
}

export function isGrokConfigured(): boolean {
  return Boolean(env('XAI_API_KEY'));
}

export function isCloudflareAiConfigured(): boolean {
  return Boolean(env('CLOUDFLARE_ACCOUNT_ID') && env('CLOUDFLARE_API_TOKEN'));
}

const IS_CONFIGURED: Record<AiProviderName, () => boolean> = {
  gemini: isGeminiConfigured,
  grok: isGrokConfigured,
  cloudflare: isCloudflareAiConfigured,
};

/** Configured providers in the order they will be tried. Providers missing from AI_PROVIDER_ORDER are not used. */
export function getConfiguredAiProviders(): AiProviderName[] {
  const requested = env('AI_PROVIDER_ORDER').toLowerCase().split(',').map((item) => item.trim())
    .filter((item): item is AiProviderName => item in IS_CONFIGURED);
  const order = requested.length ? Array.from(new Set(requested)) : DEFAULT_ORDER;
  return order.filter((name) => IS_CONFIGURED[name]());
}

export function isAnyAiProviderConfigured(): boolean {
  return getConfiguredAiProviders().length > 0;
}

export function getGeminiModelName(): string {
  const model = env('GEMINI_MODEL');
  // Respect the configured model; only retired 1.5 names fall back to the default.
  return !model || model.startsWith('gemini-1.5') ? DEFAULT_GEMINI_MODEL : model;
}

/** Ordered list of Gemini models to try: configured model first, then GEMINI_FALLBACK_MODELS (comma-separated). */
export function getGeminiModelChain(): string[] {
  const fallbacks = (process.env.GEMINI_FALLBACK_MODELS ?? 'gemini-3.5-flash,gemini-flash-latest,gemini-flash-lite-latest')
    .split(',').map((item) => item.trim()).filter((item) => item && !item.startsWith('gemini-1.5'));
  return Array.from(new Set([getGeminiModelName(), ...fallbacks]));
}

export class ProviderHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function postJson(label: string, url: string, headers: Record<string, string>, body: unknown, deadline: number): Promise<any> {
  const timeoutMs = Math.min(MAX_CALL_MS, deadline - Date.now());
  if (timeoutMs < MIN_CALL_MS) throw new Error(`No time left to call ${label}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new ProviderHttpError(res.status, `${label} returned HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`);
    return await res.json();
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)} seconds`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Gemini: overloaded, rate-limited and timed-out calls are retried with backoff, then the next model is tried. */
async function callGemini(request: AiRequest, deadline: number): Promise<AiReply> {
  const contents = request.turns.map((turn, index) => ({
    role: turn.role === 'user' ? 'user' : 'model',
    parts: [
      { text: turn.text },
      ...(request.image && index === request.turns.length - 1
        ? [request.image, ...(request.extraImages || [])].map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } }))
        : []),
    ],
  }));
  const payload = {
    contents,
    generationConfig: { maxOutputTokens: request.maxOutputTokens, responseMimeType: 'application/json' },
    systemInstruction: { parts: [{ text: request.system }] },
  };
  const attempts = Math.max(1, Number(process.env.GEMINI_ATTEMPTS_PER_MODEL || 2));
  let lastError: unknown;

  for (const model of getGeminiModelChain()) {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (deadline - Date.now() < MIN_CALL_MS) throw lastError || new Error('Gemini time budget exhausted');
      try {
        const json = await postJson(`Gemini ${model}`, `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { 'x-goog-api-key': env('GEMINI_API_KEY') }, payload, deadline);
        const parts: any[] = json?.candidates?.[0]?.content?.parts || [];
        // "thought" parts are emitted by thinking models and are not part of the answer.
        return { text: parts.filter((part) => typeof part?.text === 'string' && !part.thought).map((part) => part.text).join(''), model };
      } catch (error) {
        lastError = error;
        const status = error instanceof ProviderHttpError ? error.status : undefined;
        logger.warn({ status, model, attempt }, 'Gemini model request failed');
        if (status === 404) break; // model unavailable for this key: try the next model
        if (status !== undefined && !RETRYABLE_STATUS.has(status)) throw error; // 400/401/403: retrying will not help
      }
      if (attempt < attempts) await sleep(1_200 * attempt + Math.floor(Math.random() * 400));
    }
  }
  throw lastError || new Error('All Gemini candidate models failed');
}

/** xAI Grok through the Responses API. `store: false` stops xAI keeping the photo and answer for later retrieval. */
async function callGrok(request: AiRequest, deadline: number): Promise<AiReply> {
  const model = env('XAI_MODEL') || DEFAULT_GROK_MODEL;
  const input = [
    { role: 'system', content: request.system },
    ...request.turns.map((turn, index) => ({
      role: turn.role,
      content: request.image && index === request.turns.length - 1
        ? [
            ...[request.image, ...(request.extraImages || [])].map((img) => ({ type: 'input_image', image_url: `data:${img.mimeType};base64,${img.base64}`, detail: 'high' })),
            { type: 'input_text', text: turn.text },
          ]
        : turn.text,
    })),
  ];
  const json = await postJson(`Grok ${model}`, 'https://api.grok.com/v1/responses', { Authorization: `Bearer ${env('XAI_API_KEY')}` }, {
    model,
    input,
    store: false,
    max_output_tokens: request.maxOutputTokens,
    text: { format: { type: 'json_object' } },
    // The 4.20 family does not accept an effort setting.
    ...(model.startsWith('grok-4.20') ? {} : { reasoning: { effort: 'low' } }),
  }, deadline);
  const text = (Array.isArray(json?.output) ? json.output : [])
    .filter((item: any) => item?.type === 'message')
    .flatMap((item: any) => (Array.isArray(item.content) ? item.content : []))
    .filter((part: any) => part?.type === 'output_text' && typeof part.text === 'string')
    .map((part: any) => part.text)
    .join('');
  return { text, model };
}

/** Cloudflare Workers AI through its OpenAI-compatible chat completions endpoint. */
async function callCloudflare(request: AiRequest, deadline: number): Promise<AiReply> {
  const model = env('CLOUDFLARE_AI_MODEL') || DEFAULT_CLOUDFLARE_MODEL;
  const messages = [
    { role: 'system', content: request.system },
    ...request.turns.map((turn, index) => ({
      role: turn.role,
      content: request.image && index === request.turns.length - 1
        ? [
            { type: 'text', text: turn.text },
            { type: 'image_url', image_url: { url: `data:${request.image.mimeType};base64,${request.image.base64}` } },
          ]
        : turn.text,
    })),
  ];
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env('CLOUDFLARE_ACCOUNT_ID'))}/ai/v1/chat/completions`;
  const json = await postJson(`Cloudflare ${model}`, url, { Authorization: `Bearer ${env('CLOUDFLARE_API_TOKEN')}` }, {
    model,
    messages,
    // The default model thinks before answering and that counts against the limit, so leave room for it.
    max_completion_tokens: request.maxOutputTokens + 2048,
  }, deadline);
  const content = json?.choices?.[0]?.message?.content;
  return { text: typeof content === 'string' ? content : '', model };
}

const CALL: Record<AiProviderName, (request: AiRequest, deadline: number) => Promise<AiReply>> = {
  gemini: callGemini,
  grok: callGrok,
  cloudflare: callCloudflare,
};

function parseJsonText(text: string): unknown {
  const clean = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  if (!clean) throw new Error('The AI provider returned an empty response');
  return JSON.parse(clean);
}

/**
 * Asks the configured providers for a JSON answer and returns the first usable one.
 * `validate` must throw when the answer cannot be used; an unusable answer is retried once before moving on.
 */
export async function requestAiJson(
  request: AiRequest,
  validate: (parsed: any) => void = () => undefined
): Promise<{ parsed: any; provider: AiProviderName; model: string }> {
  const providers = getConfiguredAiProviders();
  if (!providers.length) throw new Error('No AI provider is configured');

  const deadline = Date.now() + Math.max(15_000, Number(process.env.GEMINI_TOTAL_BUDGET_MS || 110_000));
  let lastError: unknown;

  for (const [index, provider] of providers.entries()) {
    const now = Date.now();
    // Keep half of the remaining time for the providers that come after this one.
    const providerDeadline = index === providers.length - 1 ? deadline : now + (deadline - now) / 2;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      let reply: AiReply;
      try {
        reply = await CALL[provider](request, providerDeadline);
      } catch (error) {
        lastError = error;
        logger.warn({ provider, err: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }, 'AI provider call failed');
        break;
      }
      try {
        const parsed = parseJsonText(reply.text);
        validate(parsed);
        return { parsed, provider, model: reply.model };
      } catch (error) {
        lastError = error;
        logger.warn({ provider, model: reply.model, attempt, err: error instanceof Error ? error.message.slice(0, 160) : 'unknown' }, 'AI provider response unusable');
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('All AI providers failed');
}
