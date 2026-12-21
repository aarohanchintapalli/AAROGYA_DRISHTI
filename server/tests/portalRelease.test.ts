import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const script = readFileSync(new URL('../../client/public/sw.js', import.meta.url), 'utf8');
const origin = 'https://aarogya-drishti-web.onrender.com';

function portal() {
  const listeners: Record<string, (event: unknown) => void> = {};
  const cache = {
    match: vi.fn(async () => new Response('previous')),
    put: vi.fn(async () => undefined),
  };
  const fetch = vi.fn(async () => new Response('current', { headers: { 'Content-Type': 'text/html' } }));
  runInNewContext(script, {
    self: { location: { origin }, addEventListener: (key: string, handler: (e: unknown) => void) => { listeners[key] = handler; } },
    URL, Response, fetch, caches: { open: async () => cache },
  });
  const navigate = (path: string, method = 'GET') => {
    let result: Promise<Response> | undefined;
    listeners.fetch({ request: { url: origin + path, method, mode: 'navigate' },
      respondWith: (response: Promise<Response>) => { result = response; } });
    return result;
  };
  return { navigate, cache, fetch };
}

describe('portal release updates', () => {
  it('uses new HTML online and keeps a public offline copy', async () => {
    const { navigate, cache } = portal();
    expect(await (await navigate('/'))?.text()).toBe('current');
    expect(cache.put).toHaveBeenCalledWith('/index.html', expect.any(Response));
    expect(cache.match).not.toHaveBeenCalled();
  });
  it('falls back on disconnect and gateway failure', async () => {
    const { navigate, fetch, cache } = portal();
    fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response('', { status: 502 }));
    for (const path of ['/', '/index.html']) expect(await (await navigate(path))?.text()).toBe('previous');
    expect(cache.put).not.toHaveBeenCalled();
  });
  it('does not persist query links, authorization calls or alert grants', async () => {
    const { navigate, cache } = portal();
    await navigate('/?invite=demo');
    expect(navigate('/api/v1/notifications?androidAlerts=1')).toBeUndefined();
    expect(navigate('/api/v1/auth/login', 'POST')).toBeUndefined();
    expect(cache.put).not.toHaveBeenCalled();
  });
});
