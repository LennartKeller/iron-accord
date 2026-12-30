/* Vite supplies the exact emitted paths, including hashed modules and CSS. */
const PRECACHE = __PRECACHE__;
const SCOPE = self.registration.scope;
const PREFIX = `iron-accord:${SCOPE}:`;
const VERSION = `${PREFIX}__BUILD_ID__`;
const scoped = path => new URL(path, SCOPE).href;
const installed = new Set(PRECACHE.map(scoped));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // Keep requests bounded. A partial installation must not replace the last
    // working offline build. All other maps cache on their first visit.
    for (let i = 0; i < PRECACHE.length; i += 40) {
      await cache.addAll(PRECACHE.slice(i, i + 40).map(path => new Request(scoped(path), { cache: 'reload' })));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== VERSION) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(SCOPE) || request.headers.has('range')) return;
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    if (request.mode === 'navigate') {
      // Keep the installed HTML paired with its own bundle until activation.
      try { return await fetch(request); }
      catch { return (await cache.match(scoped('.'))) ?? Response.error(); }
    }
    // Vite sends Vary: Origin. A module requested by <script crossorigin>
    // carries Origin while the worker's own install fetch doesn't. The files
    // in the build manifest are identical for every same-origin caller.
    const cached = await cache.match(request, { ignoreVary: installed.has(request.url) });
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok && response.type === 'basic' && !response.redirected
          && !response.headers.get('content-type')?.includes('text/html')) {
        // Storage failures must not break online play.
        try { await cache.put(request, response.clone()); } catch { /* quota */ }
      }
      return response;
    } catch {
      // Consumers can handle an uncached map or sound just like any other
      // unsuccessful request, including in WebKit when the server is gone.
      return new Response('Unavailable offline', { status: 503 });
    }
  })());
});
