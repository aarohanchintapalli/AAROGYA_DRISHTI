import { androidDevice, nativeTensor } from './deviceInference';
import * as ort from 'onnxruntime-web';
import { translations } from '../i18n';

interface GateConfig {
  mean: number[];
  std: number[];
  positiveCount: number;
  minScore: number;
  minMargin: number;
  vectors: number[][];
  tieBreak: { minScore: number; minMargin: number; minSimilarity: number; centroid: number[] };
}

async function loadGate() {
  const response = await fetch('/models/mouth-gate-v2.json');
  if (!response.ok) throw new Error('Mouth verification data unavailable');
  const config: GateConfig = await response.json();
  const model = androidDevice ? null : await ort.InferenceSession.create('/models/mouth-clip-v1.onnx', { executionProviders: ['wasm'] });
  return { config, model };
}

let gate: ReturnType<typeof loadGate> | undefined;

// Mirror ai_service/mouth_gate.py using the same vision model and prompt vectors.
export async function verifyOfflineMouth(canvas: HTMLCanvasElement): Promise<number[]> {
  const lang = document.documentElement.lang;
  const copy = translations[lang === 'te' || lang === 'hi' ? lang : 'en'].portal.screening;
  const input = document.createElement('canvas');
  input.width = input.height = 224;
  const ctx = input.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, 224, 224);
  const pixels = ctx.getImageData(0, 0, 224, 224).data;
  const { config, model } = await (gate ??= loadGate().catch(() => {
    gate = undefined;
    throw new Error(copy.checkUnavailable);
  }));
  const area = 224 * 224;
  const tensor = new Float32Array(3 * area);
  for (let ch = 0; ch < 3; ch++) {
    for (let i = 0; i < area; i++) {
      tensor[ch * area + i] = (pixels[4 * i + ch] / 255 - config.mean[ch]) / config.std[ch];
    }
  }
  const embedding = model
    ? (await model.run({ pixel_values: new ort.Tensor('float32', tensor, [1, 3, 224, 224]) })).image_embeds.data as Float32Array
    : await nativeTensor('mouth',tensor);
  const norm = Math.hypot(...embedding);
  const scores = config.vectors.map(row => row.reduce((sum, value, i) => sum + value * embedding[i], 0) / norm);
  const best = Math.max(...scores.slice(0, config.positiveCount));
  const other = Math.max(...scores.slice(config.positiveCount));
  const tie = config.tieBreak;
  const similarity = tie.centroid.reduce((sum, value, i) => sum + value * embedding[i], 0) / norm;
  const direct = best >= config.minScore && best - other >= config.minMargin;
  const close = best >= tie.minScore && best - other >= tie.minMargin && similarity >= tie.minSimilarity;
  if (!Number.isFinite(best) || !Number.isFinite(other) || !(direct || close)) {
    throw new Error(copy.mouthRequired);
  }
  return Array.from(embedding, value => value / norm);
}
