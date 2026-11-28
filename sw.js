/* 골프 스윙 체크 — 앱 셸 캐시. 앱을 고치면 CACHE 버전과 index.html의 ?v= 를 함께 올립니다. */
const CACHE = 'gsc-v1';
const SHELL = [
  './',
  './index.html',
  './styles.css?v=1',
  './app.js?v=1',
  './analysis.js',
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
    // 모델은 크기가 커서 설치를 막지 않도록 따로 담습니다.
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

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 페이지 이동: 네트워크 우선, 오프라인이면 캐시된 앱 셸
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const c = await caches.open(CACHE);
        c.put('./index.html', fresh.clone());
        return fresh;
      } catch {
        return (await caches.match('./index.html')) || (await caches.match('./')) || Response.error();
      }
    })());
    return;
  }

  // 같은 출처 정적 파일: 캐시 우선 + 백그라운드 갱신
  if (url.origin === location.origin) {
    e.respondWith((async () => {
      const cached = await caches.match(req, { ignoreSearch: req.destination === 'script' || req.destination === 'style' });
      if (cached) {
        fetch(req).then(r => { if (r && r.ok) caches.open(CACHE).then(c => c.put(req, r)); }).catch(() => {});
        return cached;
      }
      try {
        const r = await fetch(req);
        if (r && r.ok) { const c = await caches.open(CACHE); c.put(req, r.clone()); }
        return r;
      } catch {
        return Response.error();
      }
    })());
    return;
  }

  // CDN(MediaPipe wasm/js): 네트워크 우선, 실패 시 캐시
  e.respondWith((async () => {
    try {
      const r = await fetch(req);
      if (r && (r.ok || r.type === 'opaque')) {
        const c = await caches.open(CACHE);
        c.put(req, r.clone());
      }
      return r;
    } catch {
      const cached = await caches.match(req);
      return cached || Response.error();
    }
  })());
});
