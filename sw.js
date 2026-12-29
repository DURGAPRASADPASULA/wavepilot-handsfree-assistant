/**
 * WavePilot Offline-First Service Worker
 * - Versioned Cache Storage for app shell & local AI models (.task, .wasm, .mjs)
 * - Cache-first for heavy static assets, WASM binaries, and .task models
 * - Stale-while-revalidate for JS/CSS shell assets
 * - Graceful offline fallback for navigations
 */
const SW_VERSION = 'wavepilot-v2.2.0';
const SHELL_CACHE = `${SW_VERSION}-shell`;
const MODEL_CACHE = `${SW_VERSION}-models`;

const APP_SHELL_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/manifest.webmanifest',
  '/assets/icons/favicon.svg',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
  '/assets/icons/icon-maskable-512.png',
  '/src/app.js',
  '/src/config/defaults.js',
  '/src/storage/db.js',
  '/src/utils/feedback.js',
  '/src/engine/actions.js',
  '/src/engine/agentEngine.js',
  '/src/engine/handTracker.js',
  '/src/engine/headTracker.js',
  '/src/engine/voiceEngine.js',
  '/src/engine/mockController.js'
];

const OPTIONAL_MODEL_ASSETS = [
  '/assets/vendor/vision_bundle.mjs',
  '/assets/models/wasm/vision_wasm_internal.js',
  '/assets/models/wasm/vision_wasm_internal.wasm',
  '/assets/models/wasm/vision_wasm_nosimd_internal.js',
  '/assets/models/wasm/vision_wasm_nosimd_internal.wasm',
  '/assets/models/hand_landmarker.task',
  '/assets/models/face_landmarker.task'
];

async function cacheAppShellFresh() {
  const shellCache = await caches.open(SHELL_CACHE);
  await shellCache.addAll(
    APP_SHELL_ASSETS.map((url) => new Request(url, { cache: 'reload' }))
  );
}

async function cacheOptionalModels() {
  const cache = await caches.open(MODEL_CACHE);
  const results = [];
  for (const url of OPTIONAL_MODEL_ASSETS) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        await cache.put(url, res.clone());
        results.push({ url, cached: true });
      } else {
        results.push({ url, cached: false, status: res.status });
      }
    } catch {
      results.push({ url, cached: false, status: 'offline' });
    }
  }
  return results;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await cacheAppShellFresh();
      // Try caching any locally downloaded models without failing install if absent
      await cacheOptionalModels();
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith('wavepilot-') && k !== SHELL_CACHE && k !== MODEL_CACHE)
          .map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

function isModelOrVendorRequest(pathname) {
  return (
    pathname.startsWith('/assets/models/') ||
    pathname.startsWith('/assets/vendor/') ||
    pathname.endsWith('.task') ||
    pathname.endsWith('.wasm') ||
    pathname.endsWith('.tflite')
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Keep runtime strictly same-origin so offline never stalls on external CDNs
  if (url.origin !== self.location.origin) return;

  // Model manifest check should reflect disk state when online, graceful fallback offline
  if (url.pathname === '/api/model-manifest') {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(JSON.stringify({ offline: true, files: [] }), {
            headers: { 'Content-Type': 'application/json' }
          })
      )
    );
    return;
  }

  // Heavy vision models, WASM binaries, vendor bundles -> Cache-First
  if (isModelOrVendorRequest(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(MODEL_CACHE);
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const networkRes = await fetch(request);
          if (networkRes.ok) {
            cache.put(request, networkRes.clone());
          }
          return networkRes;
        } catch {
          return new Response('Model asset unavailable offline', { status: 503 });
        }
      })()
    );
    return;
  }

  // HTML Navigation -> Network-first with cached shell fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        try {
          const networkRes = await fetch(request);
          if (networkRes.ok) {
            shellCache.put('/index.html', networkRes.clone());
          }
          return networkRes;
        } catch {
          return (
            (await shellCache.match('/index.html')) ||
            (await shellCache.match('/')) ||
            new Response('Offline', { status: 503 })
          );
        }
      })()
    );
    return;
  }

  // App shell static files -> Stale-While-Revalidate
  event.respondWith(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      const cached = await shellCache.match(request);
      const networkPromise = fetch(request)
        .then((res) => {
          if (res.ok) shellCache.put(request, res.clone());
          return res;
        })
        .catch(() => null);

      if (cached) {
        return cached;
      }
      const networkRes = await networkPromise;
      return networkRes || new Response('Asset unavailable offline', { status: 503 });
    })()
  );
});

self.addEventListener('message', (event) => {
  const { type } = event.data || {};
  const port = event.ports && event.ports[0];

  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (type === 'PRECACHE_ALL') {
    event.waitUntil(
      (async () => {
        await cacheAppShellFresh();
        const modelResults = await cacheOptionalModels();
        if (port) {
          port.postMessage({
            ok: true,
            version: SW_VERSION,
            shellCount: APP_SHELL_ASSETS.length,
            models: modelResults
          });
        }
      })()
    );
    return;
  }

  if (type === 'CACHE_STATUS') {
    event.waitUntil(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        const modelCache = await caches.open(MODEL_CACHE);
        const shellKeys = await shellCache.keys();
        const modelKeys = await modelCache.keys();
        if (port) {
          port.postMessage({
            version: SW_VERSION,
            shellCount: shellKeys.length,
            modelCount: modelKeys.length,
            modelUrls: modelKeys.map((r) => new URL(r.url).pathname)
          });
        }
      })()
    );
  }
});
