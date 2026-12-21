import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { normaliseSpeechLanguage, resolveTranscriptLanguage } from '../src/modules/assistant/speechToText.js';
import { encodeWav, SpeechActivityDetector } from '../../client/src/components/AIRobotAssistant/voiceRecorder.js';

const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
const fail = (status: number) => ({ ok: false, status, text: async () => 'unavailable' });
const geminiJson = (payload: unknown) => ok({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] });

/** Replaces fetch with one handler per provider host and records the calls. */
function stubProviders(handlers: { gemini?: () => any; cloudflare?: () => any }) {
  const calls: Array<{ provider: string; url: string; headers: any; body: any }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
    const host = new URL(String(url)).hostname;
    const provider = host === 'generativelanguage.googleapis.com' ? 'gemini' : host === 'api.cloudflare.com' ? 'cloudflare' : host;
    calls.push({ provider, url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return (handlers as any)[provider]!();
  }));
  return calls;
}

const wav = Buffer.from(encodeWav(new Float32Array(1600).fill(0.1), 16000));
const transcribe = (app: ReturnType<typeof createApp>, fields: { language?: string; type?: string; audio?: Buffer | null } = {}) => {
  const req = request(app).post('/api/v1/assistant/transcribe');
  if (fields.language) req.field('language', fields.language);
  if (fields.audio !== null) req.attach('audio', fields.audio ?? wav, { filename: 'speech.wav', contentType: fields.type ?? 'audio/wav' });
  return req;
};

beforeEach(() => {
  for (const name of ['AI_PROVIDER_ORDER', 'GEMINI_API_KEY', 'XAI_API_KEY', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_STT_MODEL']) vi.stubEnv(name, '');
  vi.stubEnv('GEMINI_MODEL', 'gemini-test');
  vi.stubEnv('GEMINI_FALLBACK_MODELS', '');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Spoken-language resolution', () => {
  it('lets the written script decide, then the provider label, then Latin = English, then the hint', () => {
    expect(resolveTranscriptLanguage('నాకు నోటిలో పుండు ఉంది', 'en')).toBe('te');
    expect(resolveTranscriptLanguage('मेरे मुँह में छाला है', null)).toBe('hi');
    expect(resolveTranscriptLanguage('mouth ulcer two weeks', 'hi')).toBe('hi');
    expect(resolveTranscriptLanguage('I have a mouth ulcer', null)).toBe('en');
    expect(resolveTranscriptLanguage('', null, 'te')).toBe('te');
  });

  it('maps provider language labels to app languages', () => {
    expect(normaliseSpeechLanguage('Telugu')).toBe('te');
    expect(normaliseSpeechLanguage('te-IN')).toBe('te');
    expect(normaliseSpeechLanguage('HI')).toBe('hi');
    expect(normaliseSpeechLanguage('fr')).toBeNull();
    expect(normaliseSpeechLanguage(undefined)).toBeNull();
  });
});

describe('Voice transcription API', () => {
  const app = createApp();

  it('reports whether automatic language detection is available', async () => {
    let res = await request(app).get('/api/v1/assistant/voice-capabilities');
    expect(res.status).toBe(200);
    expect(res.body.data.transcription).toBe(false);

    vi.stubEnv('GEMINI_API_KEY', 'gem-key');
    res = await request(app).get('/api/v1/assistant/voice-capabilities');
    expect(res.body.data.transcription).toBe(true);
    expect(res.body.data.languages).toEqual(expect.arrayContaining(['te', 'hi', 'en']));
  });

  it('rejects a request without audio, a non-audio file and an unknown language hint', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'gem-key');
    const fetchSpy = stubProviders({});

    const noAudio = await transcribe(app, { audio: null, language: 'te' });
    expect(noAudio.status).toBe(400);
    expect(noAudio.body.error.code).toBe('AUDIO_REQUIRED');

    const text = await transcribe(app, { type: 'text/plain', audio: Buffer.from('hello') });
    expect(text.status).toBe(415);
    expect(text.body.error.code).toBe('UNSUPPORTED_AUDIO');

    const badHint = await transcribe(app, { language: 'fr' });
    expect(badHint.status).toBe(400);
    expect(badHint.body.error.code).toBe('VALIDATION_ERROR');

    expect(fetchSpy).toHaveLength(0);
  });

  it('returns 503 when no speech provider is configured', async () => {
    const res = await transcribe(app, { language: 'en' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('STT_UNAVAILABLE');
  });

  it('transcribes Telugu with Gemini even when the app is set to English', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'gem-key');
    const calls = stubProviders({ gemini: () => geminiJson({ text: 'నాకు రెండు వారాలుగా నోటిలో పుండు ఉంది', language: 'te' }) });

    const res = await transcribe(app, { language: 'en' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ text: 'నాకు రెండు వారాలుగా నోటిలో పుండు ఉంది', language: 'te', provider: 'gemini' });

    expect(calls).toHaveLength(1);
    const audioPart = calls[0].body.contents[0].parts.find((part: any) => part.inlineData);
    expect(audioPart.inlineData.mimeType).toBe('audio/wav');
    expect(Buffer.from(audioPart.inlineData.data, 'base64').equals(wav)).toBe(true);
    expect(calls[0].url).not.toContain('gem-key');
    expect(calls[0].headers['x-goog-api-key']).toBe('gem-key');
  });

  it('falls back to Cloudflare Whisper without forcing a language when Gemini fails', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'gem-key');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acc');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-token');
    const calls = stubProviders({
      gemini: () => fail(503),
      cloudflare: () => ok({ success: true, result: { text: 'मेरे मुँह में छाला है', transcription_info: { language: 'hi' } } }),
    });

    const res = await transcribe(app, { language: 'te' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ text: 'मेरे मुँह में छाला है', language: 'hi', provider: 'cloudflare' });

    const whisper = calls.find((call) => call.provider === 'cloudflare')!;
    expect(whisper.url).toContain('/accounts/acc/ai/run/@cf/openai/whisper-large-v3-turbo');
    expect(whisper.body.language).toBeUndefined();
    expect(whisper.body.task).toBe('transcribe');
    expect(whisper.headers.Authorization).toBe('Bearer cf-token');
  });

  it('answers 502 when every provider fails, without echoing provider details', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'gem-key');
    stubProviders({ gemini: () => fail(500) });
    const res = await transcribe(app, { language: 'en' });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('STT_FAILED');
    expect(JSON.stringify(res.body)).not.toContain('unavailable');
  });
});

describe('Client voice recorder helpers', () => {
  it('encodes 16 kHz mono 16-bit PCM WAV', () => {
    const bytes = new DataView(encodeWav(new Float32Array([0, 1, -1, 0.5]), 16000));
    const text = (offset: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => bytes.getUint8(offset + i)));
    expect(text(0)).toBe('RIFF');
    expect(text(8)).toBe('WAVE');
    expect(bytes.getUint16(22, true)).toBe(1); // mono
    expect(bytes.getUint32(24, true)).toBe(16000);
    expect(bytes.getUint16(34, true)).toBe(16);
    expect(bytes.getUint32(40, true)).toBe(8); // 4 samples x 2 bytes
    expect(bytes.getInt16(46, true)).toBe(32767);
    expect(bytes.getInt16(48, true)).toBe(-32768);
  });

  it('ends an utterance after a pause that follows speech', () => {
    const detector = new SpeechActivityDetector({ maxMs: 30_000, silenceMs: 1_000, noSpeechMs: 5_000 });
    for (let i = 0; i < 5; i += 1) expect(detector.push(0.005)).toBe('continue'); // room noise
    for (let i = 0; i < 10; i += 1) expect(detector.push(0.2)).toBe('continue'); // speech
    expect(detector.hadSpeech).toBe(true);
    const results = Array.from({ length: 10 }, () => detector.push(0.005));
    expect(results.slice(0, 9).every((r) => r === 'continue')).toBe(true);
    expect(results[9]).toBe('stop');
  });

  it('gives up when nobody speaks, and ignores a single click', () => {
    const detector = new SpeechActivityDetector({ maxMs: 30_000, silenceMs: 1_000, noSpeechMs: 2_000 });
    const results: string[] = [];
    for (let i = 0; i < 20; i += 1) results.push(detector.push(i === 5 ? 0.5 : 0.005));
    expect(detector.hadSpeech).toBe(false);
    expect(results[19]).toBe('stop');
    expect(results.slice(0, 19).every((r) => r === 'continue')).toBe(true);
  });
});
