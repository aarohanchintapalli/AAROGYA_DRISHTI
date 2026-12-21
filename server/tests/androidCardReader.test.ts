import { afterEach, describe, expect, it, vi } from 'vitest';

const createWorker = vi.hoisted(() => vi.fn());
vi.mock('tesseract.js', () => ({ createWorker }));
vi.mock('tesseract.js/dist/worker.min.js?url', () => ({ default: '/assets/worker.min.js' }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  createWorker.mockReset();
});

describe('Card reader startup', () => {
  it('uses the bundled QR decoder even if WebView advertises a broken barcode service', async () => {
    vi.stubGlobal('location', { origin: 'https://appassets.androidplatform.net' });
    const detector = vi.fn(() => { throw new Error('unavailable native provider'); });
    vi.stubGlobal('BarcodeDetector', detector);
    const getImageData = vi.fn(() => ({ data: new Uint8ClampedArray(64 * 64 * 4), width: 64, height: 64 }));
    const frame = { width: 64, height: 64, getContext: () => ({ getImageData }) } as unknown as HTMLCanvasElement;
    const { scanCardQrFrame } = await import('../../client/src/services/localIdentityOcr.js');
    await expect(scanCardQrFrame(frame)).resolves.toBeUndefined();
    expect(detector).not.toHaveBeenCalled();
    expect(getImageData).toHaveBeenCalledOnce();
  });

  it('bundles the APK worker, language and engine without a CDN or persistent cache', async () => {
    const origin = 'https://appassets.androidplatform.net';
    vi.stubGlobal('location', { origin });
    const fetchAsset = vi.fn(async (_path: string) => new Response('fixture'));
    vi.stubGlobal('fetch', fetchAsset);
    const release = vi.spyOn(URL, 'revokeObjectURL');
    createWorker.mockResolvedValue({ terminate: vi.fn() });
    const { prepareIdentityOcr } = await import('../../client/src/services/localIdentityOcr.js');
    prepareIdentityOcr();
    prepareIdentityOcr();
    await vi.waitFor(() => expect(createWorker).toHaveBeenCalledTimes(1));
    expect(fetchAsset.mock.calls.map(call => call[0])).toEqual([
      '/ocr/tesseract-core-lstm.wasm.js', '/assets/worker.min.js', '/ocr/eng.traineddata.bin',
    ]);
    expect(createWorker).toHaveBeenCalledWith('eng', 1, expect.objectContaining({
      workerPath: expect.stringMatching(/^blob:/), workerBlobURL: false, cacheMethod: 'none', langPath: '/ocr',
    }));
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('leaves the web worker URL intact and allows a failed reader to retry', async () => {
    vi.stubGlobal('location', { origin: 'https://example.test' });
    createWorker.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({ terminate: vi.fn() });
    const { prepareIdentityOcr } = await import('../../client/src/services/localIdentityOcr.js');
    prepareIdentityOcr();
    await new Promise(resolve => setTimeout(resolve, 0));
    prepareIdentityOcr();
    expect(createWorker).toHaveBeenCalledTimes(2);
    expect(createWorker).toHaveBeenLastCalledWith('eng', 1, expect.objectContaining({ workerPath: '/assets/worker.min.js' }));
  });
});
