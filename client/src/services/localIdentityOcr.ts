import { createWorker } from 'tesseract.js';
import workerUrl from 'tesseract.js/dist/worker.min.js?url';
import jsQR from 'jsqr';
import { parseAadhaarQrPayload } from './aadhaarQr';
import { parseIdentityOcrText } from './identityTextParser';
import { ExtractedIdentityFields, IdentityDocumentKind } from './identityOcrTypes';

export type { ExtractedIdentityFields, IdentityDocumentKind } from './identityOcrTypes';

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The image could not be decoded.'));
    image.src = source;
  });
}

/** Renders the image so its longest side is at most `maxSide` pixels (never upscaled beyond 2x). */
function renderBounded(image: HTMLImageElement, maxSide: number, enhance: boolean): ImageData {
  const scale = Math.min(2, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  return renderImage(image, scale, enhance);
}

function renderImage(image: HTMLImageElement, scale: number, enhance: boolean): ImageData {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Image processing is unavailable in this browser.');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
  if (enhance) {
    const pixels = imageData.data;
    for (let index = 0; index < pixels.length; index += 4) {
      const gray = 0.299 * pixels[index] + 0.587 * pixels[index + 1] + 0.114 * pixels[index + 2];
      const contrast = Math.max(0, Math.min(255, (gray - 128) * 1.65 + 128));
      pixels[index] = contrast;
      pixels[index + 1] = contrast;
      pixels[index + 2] = contrast;
    }
  }
  return imageData;
}

// Android WebView can expose BarcodeDetector but crash the whole process when
// binding its Play Services provider. Use the bundled jsQR for both APK paths.
function browserQrDetector() {
  if (globalThis.location?.origin === 'https://appassets.androidplatform.net') return undefined;
  return (globalThis as any).BarcodeDetector;
}
async function scanQrNative(image: HTMLImageElement | HTMLCanvasElement): Promise<ExtractedIdentityFields | undefined> {
  const Detector = browserQrDetector();
  if (!Detector) return undefined;
  try {
    const formats: string[] | undefined = await Detector.getSupportedFormats?.();
    if (formats && !formats.includes('qr_code')) return undefined;
    const codes: Array<{ rawValue?: string }> = await new Detector({ formats: ['qr_code'] }).detect(image);
    for (const code of codes) {
      const fields = code.rawValue ? parseAadhaarQrPayload(code.rawValue) : undefined;
      if (fields) return fields;
    }
  } catch { /* fall back to jsQR */ }
  return undefined;
}

/**
 * jsQR fallback at a few bounded sizes. The old code tried 8 passes up to 2x full resolution
 * (about 48 megapixels for a phone photo); this caps every pass at 2,200 px on the longest side.
 */
function scanQrJs(image: HTMLImageElement): ExtractedIdentityFields | undefined {
  const attempts: Array<[number, boolean]> = [[1600, false], [2200, false], [1100, false], [1600, true]];
  for (const [maxSide, enhance] of attempts) {
    const imageData = renderBounded(image, maxSide, enhance);
    const decoded = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: enhance ? 'attemptBoth' : 'dontInvert' });
    if (!decoded?.data) continue;
    const fields = parseAadhaarQrPayload(decoded.data);
    if (fields) return fields;
  }
  return undefined;
}

async function scanQr(image: HTMLImageElement): Promise<ExtractedIdentityFields | undefined> {
  return (await scanQrNative(image)) || scanQrJs(image);
}

/*
 * Live camera QR reading. The camera component passes the cropped card area of the current frame here a couple of
 * times a second; when an Aadhaar QR decodes it captures that frame at once and remembers the decoded fields for that
 * image, so "Read card details" returns without scanning again. All in browser memory only (Invariant 5).
 */
const liveQrResults = new Map<string, ExtractedIdentityFields>();

export async function scanCardQrFrame(canvas: HTMLCanvasElement): Promise<ExtractedIdentityFields | undefined> {
  const native = await scanQrNative(canvas);
  if (native || browserQrDetector()) return native;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return undefined;
  const data = context.getImageData(0, 0, canvas.width, canvas.height);
  const decoded = jsQR(data.data, data.width, data.height, { inversionAttempts: 'dontInvert' });
  return decoded?.data ? parseAadhaarQrPayload(decoded.data) : undefined;
}

export function rememberCardQr(image: string, fields: ExtractedIdentityFields): void {
  liveQrResults.set(image, fields);
  while (liveQrResults.size > 4) liveQrResults.delete(liveQrResults.keys().next().value as string);
}

export function forgetCardQr(): void {
  liveQrResults.clear();
}

function inspectImage(image: HTMLImageElement): string | undefined {
  const imageData = renderImage(image, Math.min(1, 800 / Math.max(image.naturalWidth, image.naturalHeight)), false);
  const { data, width, height } = imageData;
  if (width < 200 || height < 120) return 'Please retake: place the Aadhaar card flat, fill the frame, good light.';

  const step = Math.max(1, Math.floor(Math.min(width, height) / 300));
  let brightnessTotal = 0;
  let glareCount = 0;
  let pixelCount = 0;
  let edgeTotal = 0;
  let edgeSquaredTotal = 0;
  let edgeCount = 0;
  let contentLeft = width;
  let contentTop = height;
  let contentRight = 0;
  let contentBottom = 0;
  const cornerIndexes = [0, (width - 1) * 4, ((height - 1) * width) * 4, ((height * width) - 1) * 4];
  const background = cornerIndexes.reduce((sum, index) => sum + (0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2]), 0) / cornerIndexes.length;

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const index = (y * width + x) * 4;
      const gray = 0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2];
      brightnessTotal += gray;
      pixelCount += 1;
      if (gray > 248 && Math.max(data[index], data[index + 1], data[index + 2]) - Math.min(data[index], data[index + 1], data[index + 2]) < 22) glareCount += 1;
      if (Math.abs(gray - background) > 24) {
        contentLeft = Math.min(contentLeft, x);
        contentTop = Math.min(contentTop, y);
        contentRight = Math.max(contentRight, x);
        contentBottom = Math.max(contentBottom, y);
      }
      if (x + step < width && y + step < height) {
        const rightIndex = (y * width + x + step) * 4;
        const belowIndex = ((y + step) * width + x) * 4;
        const right = 0.299 * data[rightIndex] + 0.587 * data[rightIndex + 1] + 0.114 * data[rightIndex + 2];
        const below = 0.299 * data[belowIndex] + 0.587 * data[belowIndex + 1] + 0.114 * data[belowIndex + 2];
        const edge = Math.abs(gray - right) + Math.abs(gray - below);
        edgeTotal += edge;
        edgeSquaredTotal += edge * edge;
        edgeCount += 1;
      }
    }
  }

  const brightness = brightnessTotal / pixelCount;
  const glareRatio = glareCount / pixelCount;
  const meanEdge = edgeTotal / Math.max(1, edgeCount);
  const blurVariance = edgeSquaredTotal / Math.max(1, edgeCount) - meanEdge * meanEdge;
  const contentArea = Math.max(0, contentRight - contentLeft) * Math.max(0, contentBottom - contentTop);
  const frameRatio = contentArea / (width * height);

  if (brightness < 42 || glareRatio > 0.34 || blurVariance < 12 || frameRatio < 0.18) {
    return 'Please retake: place the Aadhaar card flat, fill the frame, good light.';
  }
  return undefined;
}

function preprocessForOcr(image: HTMLImageElement): HTMLCanvasElement {
  const analysisScale = Math.min(1, 1000 / Math.max(image.naturalWidth, image.naturalHeight));
  const analysisCanvas = document.createElement('canvas');
  analysisCanvas.width = Math.max(1, Math.round(image.naturalWidth * analysisScale));
  analysisCanvas.height = Math.max(1, Math.round(image.naturalHeight * analysisScale));
  const analysisContext = analysisCanvas.getContext('2d', { willReadFrequently: true });
  if (!analysisContext) throw new Error('Image processing is unavailable in this browser.');
  analysisContext.drawImage(image, 0, 0, analysisCanvas.width, analysisCanvas.height);
  const analysis = analysisContext.getImageData(0, 0, analysisCanvas.width, analysisCanvas.height);
  const { data, width, height } = analysis;
  const cornerIndexes = [0, (width - 1) * 4, ((height - 1) * width) * 4, (height * width - 1) * 4];
  const background = cornerIndexes.reduce((sum, index) => sum + (0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2]), 0) / cornerIndexes.length;
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  const sampleStep = Math.max(1, Math.floor(Math.min(width, height) / 400));
  for (let y = 0; y < height; y += sampleStep) {
    for (let x = 0; x < width; x += sampleStep) {
      const index = (y * width + x) * 4;
      const gray = 0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2];
      if (Math.abs(gray - background) > 20) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  }

  let crop = { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight };
  if (right > left && bottom > top && ((right - left) * (bottom - top)) / (width * height) > 0.28) {
    const padX = Math.round((right - left) * 0.04);
    const padY = Math.round((bottom - top) * 0.04);
    const x = Math.max(0, left - padX);
    const y = Math.max(0, top - padY);
    const cropRight = Math.min(width, right + padX);
    const cropBottom = Math.min(height, bottom + padY);
    crop = {
      x: Math.round(x / analysisScale),
      y: Math.round(y / analysisScale),
      width: Math.round((cropRight - x) / analysisScale),
      height: Math.round((cropBottom - y) / analysisScale),
    };
  }

  // About 1,800 px across the card is enough for Tesseract; the old 2x full-resolution image made OCR very slow.
  const ocrScale = Math.max(0.4, Math.min(2, 1800 / Math.max(1, crop.width)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(crop.width * ocrScale));
  canvas.height = Math.max(1, Math.round(crop.height * ocrScale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Image processing is unavailable in this browser.');
  context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
  const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
  const pixels = imageData.data;
  for (let index = 0; index < pixels.length; index += 4) {
    const gray = 0.299 * pixels[index] + 0.587 * pixels[index + 1] + 0.114 * pixels[index + 2];
    const contrast = Math.max(0, Math.min(255, (gray - 128) * 1.55 + 128));
    pixels[index] = contrast;
    pixels[index + 1] = contrast;
    pixels[index + 2] = contrast;
  }
  context.putImageData(imageData, 0, 0);
  return canvas;
}

function mergeFields(ocr: ExtractedIdentityFields, qr: ExtractedIdentityFields): ExtractedIdentityFields {
  const merged: ExtractedIdentityFields = { ...ocr, ...qr, fieldSources: { ...ocr.fieldSources, ...qr.fieldSources } };
  for (const key of Object.keys(ocr) as Array<keyof ExtractedIdentityFields>) {
    if (merged[key] === undefined && ocr[key] !== undefined) merged[key] = ocr[key] as never;
  }
  return merged;
}

/*
 * One Tesseract worker, created once and reused. English only: every Aadhaar card prints its labels, name and address
 * in English, and loading eng+tel+hin made each scan download and run three language models.
 * Everything runs in the browser; card images and recognised text are never sent to any server (Invariant 5).
 */
type OcrWorker = Awaited<ReturnType<typeof createWorker>>;
let workerPromise: Promise<OcrWorker> | null = null;
let progressHandler: ((percent: number) => void) | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

async function withDeadline<T>(task: Promise<T>, ms: number): Promise<T> {
  let id: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      id = setTimeout(() => reject(new Error('Card reader timed out. Please try again.')), ms);
    })]);
  } finally { clearTimeout(id); }
}

async function startReader(): Promise<OcrWorker> {
  // Android WebView intercepts page requests to appassets, but importScripts from
  // a blob worker can bypass that handler. Load only our packaged files here.
  const inApk = location.origin === 'https://appassets.androidplatform.net';
  let workerPath = workerUrl;
  let languageUrl = '';
  if (inApk) {
    const asset = async (path: string) => {
      const response = await fetch(path, { cache: 'no-store' });
      if (!response.ok) throw new Error('Card reader asset missing');
      return response.arrayBuffer();
    };
    const [core, script, english] = await withDeadline(Promise.all([
      asset('/ocr/tesseract-core-lstm.wasm.js'), asset(workerUrl), asset('/ocr/eng.traineddata.bin'),
    ]), 15000);
    // Android strips the .gz suffix at packaging time. The .bin file keeps
    // gzip bytes intact. Only this isolated worker resolves the English asset.
    languageUrl = URL.createObjectURL(new Blob([english]));
    const englishPath = new URL('/ocr/eng.traineddata.gz', location.origin).href;
    const localLoader = `
      const loadAsset = self.fetch.bind(self);
      self.fetch = (input, init) => {
        if (input === ${JSON.stringify(englishPath)}) return loadAsset(${JSON.stringify(languageUrl)});
        return Promise.reject(new Error("Unexpected OCR asset"));
      };
    `;
    workerPath = URL.createObjectURL(new Blob([localLoader, core, '\n;\n', script], { type: 'application/javascript' }));
  }
  try {
    let fail!: (error: Error) => void;
    const startupError = new Promise<never>((_, reject) => { fail = reject; });
    const starting = createWorker('eng', 1, {
      workerPath,
      ...(inApk ? { workerBlobURL: false, langPath: '/ocr', cacheMethod: 'none' as const, corePath: '/ocr/tesseract-core-lstm.wasm.js' } : {}),
      errorHandler: () => fail(new Error('Unable to start the card reader.')),
      logger: (message) => {
        if (message.status === 'recognizing text' && typeof message.progress === 'number') progressHandler?.(30 + Math.round(message.progress * 70));
      },
    });
    try { return await withDeadline(Promise.race([starting, startupError]), 30000); }
    catch (e) { void starting.then(w => w.terminate()).catch(() => undefined); throw e; }
  } finally {
    if (inApk) { URL.revokeObjectURL(workerPath); URL.revokeObjectURL(languageUrl); }
  }
}

function getOcrWorker(): Promise<OcrWorker> {
  if (!workerPromise) workerPromise = startReader().catch(() => {
    workerPromise = null;
    throw new Error('Card reader unavailable. Please try again or enter the details manually.');
  });
  return workerPromise;
}

/** Releases the OCR engine after a few idle minutes so it does not hold memory on low-end phones. */
function scheduleIdleRelease() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const pending = workerPromise; workerPromise = null;
    void pending?.then((worker) => worker.terminate()).catch(() => undefined);
  }, 3 * 60_000);
}

/** Starts loading the OCR engine in the background, e.g. when the scan screen opens, so the scan itself is quick. */
export function prepareIdentityOcr(): void {
  void getOcrWorker().then(scheduleIdleRelease).catch(() => undefined);
}

export async function extractIdentityFromImages(
  images: string[],
  kind: IdentityDocumentKind,
  onProgress?: (percent: number) => void,
): Promise<ExtractedIdentityFields> {
  if (!images.length || !images[0]) throw new Error('Select a card image before starting OCR.');

  const qrFields: ExtractedIdentityFields = { fieldSources: {} };
  const sources = images.filter(Boolean);
  const imageElements = await Promise.all(sources.map(loadImage));
  const qualityError = imageElements.map(inspectImage).find(Boolean);
  if (qualityError) throw new Error(qualityError);
  onProgress?.(5);

  // 1. QR first: the secure QR holds every field, so a readable QR skips OCR entirely.
  //    A QR already decoded live in the camera is reused instead of being scanned again.
  for (const [index, image] of imageElements.entries()) {
    const fields = liveQrResults.get(sources[index]) || await scanQr(image);
    if (fields) Object.assign(qrFields, mergeFields(qrFields, fields));
  }
  forgetCardQr();
  onProgress?.(20);

  const needsOcr = kind === 'abha' || !qrFields.fullName || !qrFields.gender || !qrFields.yearOfBirth || !qrFields.address || !qrFields.village || !qrFields.pincode;
  if (!needsOcr && qrFields.aadhaarNumber && qrFields.aadhaarValid) { onProgress?.(100); return qrFields; }

  // 2. OCR on the printed text, only for what the QR did not give.
  clearTimeout(idleTimer);
  progressHandler = onProgress;
  try {
    const worker = await getOcrWorker();
    onProgress?.(30);
    const texts: string[] = [];
    for (const [index, image] of imageElements.entries()) {
      progressHandler = p => onProgress?.(30 + Math.round((70 * index + p - 30) / imageElements.length));
      try {
        const result = await withDeadline(worker.recognize(preprocessForOcr(image)), 45000);
        texts.push(result.data.text);
      } catch {
        workerPromise = null;
        void worker.terminate().catch(() => undefined);
        throw new Error('Could not read the card. Try a clearer photo or enter the details manually.');
      }
    }
    const ocrFields = parseIdentityOcrText(texts.join('\n'), kind);
    const merged = mergeFields(ocrFields, qrFields);
    if (Object.keys(merged).every((key) => key === 'fieldSources' || key === 'qualityError' || merged[key as keyof ExtractedIdentityFields] === undefined)) {
      throw new Error('Aadhaar details could not be read from the QR code or text. Check the card image and retake both sides.');
    }
    onProgress?.(100);
    return merged;
  } catch (error) {
    // A usable QR result must survive a failed text pass. Missing fields stay editable.
    if (qrFields.fullName || qrFields.yearOfBirth || qrFields.address) return qrFields;
    throw error;
  } finally {
    progressHandler = undefined;
    scheduleIdleRelease();
  }
}
