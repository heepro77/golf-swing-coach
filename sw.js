/* 하루 운동 루틴 — 오프라인 지원 서비스워커
 * 코드(html/js/css/json)는 네트워크 우선, 이미지·모델은 캐시 우선.
 * 앱을 고치면 CACHE 버전을 올리면 예전 캐시가 정리됩니다. */
const CACHE = 'hr-v22';
const GUIDE_ART = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'r1', 'r2', 'r3', 'r4', 'r5', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7']
  .map(id => `./assets/guides/${id}.webp`);
const SHELL = [
  './',
  './index.html',
  './styles.css?v=22',
  './app.js?v=22',
  './swing.js?v=22',
  './analysis.js?v=22',
  './guides.js?v=22',
  ...GUIDE_ART,
  './manifest.webmanifest',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/icon-180.png'
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    c.add(new Request('./model/pose_landmarker_lite.task')).catch(() => {});
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    self.clients.claim();
  })());
});

const isTextPath = p => /\.(html|js|css|json|webmanifest)$/.test(p) || p.endsWith('/');

async function networkFirst(req, isNavigate) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(req);
    if (fresh && (fresh.ok || fresh.type === 'opaque')) cache.put(req, fresh.clone());
    return fresh;
  } catch {
    const cached = await cache.match(req);
    if (cached) return cached;
    if (isNavigate) {
      return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
    }
    return Response.error();
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(req);
  if (cached) {
    fetch(req).then(r => { if (r && r.ok) cache.put(req, r); }).catch(() => {});
    return cached;
  }
  try {
    const fresh = await fetch(req);
    if (fresh && fresh.ok) cache.put(req, fresh.clone());
    return fresh;
  } catch {
    return Response.error();
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (req.mode === 'navigate') {
    e.respondWith(networkFirst(req, true));
    return;
  }
  if (url.origin === location.origin) {
    e.respondWith(isTextPath(url.pathname) ? networkFirst(req, false) : cacheFirst(req));
    return;
  }
  // CDN(MediaPipe wasm/모델 등): 네트워크 우선, 실패하면 캐시
  e.respondWith(networkFirst(req, false));
});
