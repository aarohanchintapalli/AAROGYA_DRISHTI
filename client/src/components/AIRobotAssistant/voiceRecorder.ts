/**
 * Microphone recorder for server speech-to-text (automatic language detection).
 *
 * Records one utterance, ends it by itself after a pause (simple energy-based voice activity
 * detection), and returns 16 kHz mono WAV, which Gemini and Whisper both accept. The audio
 * lives only in memory and is released as soon as the recording is handed over.
 */

export interface RecordingResult {
  audio: Blob;
  durationMs: number;
  hadSpeech: boolean;
}

export interface RecorderOptions {
  /** Hard stop for one utterance. */
  maxMs?: number;
  /** Pause after speech that ends the utterance. */
  silenceMs?: number;
  /** Give up when nobody speaks for this long. */
  noSpeechMs?: number;
}

const TICK_MS = 100;
const TARGET_RATE = 16_000;

type AudioContextCtor = typeof AudioContext;
const getAudioContext = (): AudioContextCtor | undefined =>
  typeof window === 'undefined' ? undefined : (window.AudioContext || (window as any).webkitAudioContext);

/**
 * Tracks speech start and end from loudness readings (RMS, 0..1).
 * The threshold adapts to the room: it is a multiple of the quietest level seen so far.
 */
export class SpeechActivityDetector {
  private noiseFloor = Number.POSITIVE_INFINITY;
  private loudTicks = 0;
  private quietMs = 0;
  private elapsedMs = 0;
  hadSpeech = false;

  constructor(private readonly options: Required<RecorderOptions>) {}

  /** Feeds one reading; returns 'stop' when the utterance is over. */
  push(rms: number, tickMs = TICK_MS): 'continue' | 'stop' {
    this.elapsedMs += tickMs;
    this.noiseFloor = Math.min(this.noiseFloor, Math.max(rms, 0.002));
    const threshold = Math.max(0.02, this.noiseFloor * 3.5);
    const loud = rms > threshold;

    if (loud) {
      this.loudTicks += 1;
      this.quietMs = 0;
      if (this.loudTicks >= 2) this.hadSpeech = true; // ~200 ms of sound, not a click
    } else {
      this.loudTicks = 0;
      this.quietMs += tickMs;
    }

    if (this.elapsedMs >= this.options.maxMs) return 'stop';
    if (this.hadSpeech && this.quietMs >= this.options.silenceMs) return 'stop';
    if (!this.hadSpeech && this.elapsedMs >= this.options.noSpeechMs) return 'stop';
    return 'continue';
  }
}

/** Encodes mono float samples (-1..1) as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeText = (offset: number, text: string) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeText(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

/** Decodes the recorder's compressed audio and resamples it to 16 kHz mono WAV. Returns the original on failure. */
async function toWav16k(recorded: Blob): Promise<Blob> {
  const Ctor = getAudioContext();
  if (!Ctor || typeof OfflineAudioContext === 'undefined') return recorded;
  let context: AudioContext | null = null;
  try {
    context = new Ctor();
    const decoded = await context.decodeAudioData(await recorded.arrayBuffer());
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * TARGET_RATE)), TARGET_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return new Blob([encodeWav(rendered.getChannelData(0), TARGET_RATE)], { type: 'audio/wav' });
  } catch {
    return recorded;
  } finally {
    context?.close().catch(() => undefined);
  }
}

export class VoiceRecorder {
  static isSupported(): boolean {
    return typeof navigator !== 'undefined'
      && Boolean(navigator.mediaDevices?.getUserMedia)
      && typeof MediaRecorder !== 'undefined'
      && Boolean(getAudioContext());
  }

  /** Resolves with the recording when it ends, or null when it was cancelled. */
  readonly finished: Promise<RecordingResult | null>;
  private resolve!: (result: RecordingResult | null) => void;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private context: AudioContext | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private cancelled = false;
  private detector: SpeechActivityDetector;

  constructor(options: RecorderOptions = {}) {
    this.detector = new SpeechActivityDetector({ maxMs: options.maxMs ?? 30_000, silenceMs: options.silenceMs ?? 1_400, noSpeechMs: options.noSpeechMs ?? 7_000 });
    this.finished = new Promise((resolve) => { this.resolve = resolve; });
  }

  /** Opens the microphone and starts recording. Rejects when permission is refused or no microphone exists. */
  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (this.cancelled) { this.release(); return; }

    this.recorder = new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (event) => { if (event.data.size) this.chunks.push(event.data); };
    this.recorder.onstop = () => { void this.complete(); };
    this.recorder.start(250);
    this.startedAt = Date.now();

    const Ctor = getAudioContext()!;
    this.context = new Ctor();
    const analyser = this.context.createAnalyser();
    analyser.fftSize = 2048;
    this.context.createMediaStreamSource(this.stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    // setInterval rather than requestAnimationFrame: it keeps running when the tab is in the background.
    this.ticker = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
      if (this.detector.push(Math.sqrt(sum / samples.length)) === 'stop') this.stop();
    }, TICK_MS);
  }

  /** Ends the utterance now and hands over what was recorded. */
  stop(): void {
    if (this.ticker) { clearInterval(this.ticker); this.ticker = null; }
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    else if (!this.recorder) { this.release(); this.resolve(null); }
  }

  /** Discards the recording. */
  cancel(): void {
    this.cancelled = true;
    this.chunks = [];
    this.stop();
  }

  private async complete(): Promise<void> {
    const durationMs = Date.now() - this.startedAt;
    const mimeType = this.recorder?.mimeType || this.chunks[0]?.type || 'audio/webm';
    const chunks = this.chunks;
    this.chunks = [];
    this.release();
    if (this.cancelled || !chunks.length) { this.resolve(null); return; }
    const hadSpeech = this.detector.hadSpeech;
    const audio = hadSpeech ? await toWav16k(new Blob(chunks, { type: mimeType })) : new Blob([], { type: 'audio/wav' });
    this.resolve({ audio, durationMs, hadSpeech });
  }

  private release(): void {
    if (this.ticker) { clearInterval(this.ticker); this.ticker = null; }
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.context?.close().catch(() => undefined);
    this.context = null;
  }
}
