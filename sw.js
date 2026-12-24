// 오프라인 캐시: 화면·데이터는 네트워크 우선, 자산은 캐시 우선.
// 버전은 자산 해시라 app.js/style.css가 바뀌면 캐시가 새로 만들어진다.
const CACHE = 'bias-meter-80633d89';
const CORE = ['./', './style.css?v=80633d89', './app.js?v=80633d89', './data/data.json', './manifest.webmanifest', './icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const networkFirst = e.request.mode === 'navigate' || url.pathname.endsWith('/data/data.json');
  if (networkFirst) {
    e.respondWith(fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request.mode === 'navigate' ? './' : e.request, copy));
      return res;
    }).catch(() => caches.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true })));
  } else {
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    })));
  }
});
