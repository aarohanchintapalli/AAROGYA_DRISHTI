import { androidDevice } from './deviceInference';
const configuredApiBase = import.meta.env.VITE_API_BASE_URL?.trim();

export const API_BASE_URL = (
  configuredApiBase ||
  (import.meta.env.PROD ? 'http://localhost:5000' : '')
).replace(/\/$/, '');

/** Route relative API calls to the local backend in a production build (dev uses the Vite proxy). */
export function installApiBaseUrl(): void {
  if (!API_BASE_URL) return;

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const requestUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(requestUrl, window.location.origin);
    if (url.origin !== window.location.origin || (url.pathname !== '/api' && !url.pathname.startsWith('/api/'))) {
      return originalFetch(input, init);
    }

    // Cover portal, assisted screening and queued uploads before any network request.
    if (androidDevice && /^\/api\/(v1\/)?ai\/analyze(-dental)?\/?$/.test(url.pathname) && init?.body instanceof FormData) {
      try {
        const file = init.body.get('image');
        if (!(file instanceof Blob)) throw new Error('Missing image');
        const { checkUploadPhoto } = await import('./aiEngineService');
        await checkUploadPhoto(file);
      } catch {
        return new Response(JSON.stringify({success:false,error:{code:'MOUTH_PHOTO_REQUIRED',message:'Choose a clear close-up inside the mouth.'}}),
          {status:422,headers:{'Content-Type':'application/json'}});
      }
    }
    const target = `${API_BASE_URL}${url.pathname}${url.search}${url.hash}`;
    const request = input instanceof Request ? new Request(target, input) : target;
    return originalFetch(request, { ...init, credentials: init?.credentials ?? 'same-origin' });
  };
}
