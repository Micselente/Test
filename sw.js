var C = 'pgz-v2';
var FILES = ['./', 'index.html', 'css/style.css', 'js/app.js', 'js/data.js', 'manifest.webmanifest', 'fonts/inter-400.woff', 'fonts/inter-600.woff', 'icons/192.png', 'icons/512.png'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(C).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
// сначала сеть (чтобы обновления доходили), без интернета — кэш
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(function (r) {
    if (r.ok) { var copy = r.clone(); caches.open(C).then(function (c) { c.put(e.request, copy); }); }
    return r;
  }).catch(function () { return caches.match(e.request, { ignoreSearch: true }); }));
});
