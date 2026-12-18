/* tv-date service worker — versioned cache, offline fallback, asset SWR */
var CACHE = 'tvdate-__CACHE_VERSION__';
var CORE = [
  './',
  './index.html',
  './assets/styles.css',
  './assets/app.js',
  './assets/favicon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './manifest.webmanifest',
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      // best effort: one missing asset must not break install
      return Promise.all(CORE.map(function (url) {
        return fetch(url, { cache: 'reload' }).then(function (res) {
          if (res && res.ok) return cache.put(url, res);
        }).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isAsset(url) {
  return /\/(assets|img)\//.test(url.pathname) || /\.(?:css|js|png|jpe?g|webp|svg|ico|woff2?)$/i.test(url.pathname);
}

function cachePut(req, res) {
  if (res && res.ok && res.type === 'basic') {
    var copy = res.clone();
    caches.open(CACHE).then(function (c) {
      return c.put(req, copy).then(function () { return trim(c); });
    }).catch(function () {});
  }
}

// posters are content-hashed per rebuild, so without a cap the cache grows with
// every build forever. ~240 entries covers a full scroll-through of the archive.
var MAX_ENTRIES = 240;
function trim(cache) {
  return cache.keys().then(function (keys) {
    if (keys.length <= MAX_ENTRIES) return;
    return Promise.all(keys.slice(0, keys.length - MAX_ENTRIES).map(function (k) {
      return cache.delete(k);
    }));
  }).catch(function () {});
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;

  // static assets & posters: stale-while-revalidate (fast repeat visits)
  if (isAsset(url)) {
    event.respondWith(
      caches.match(req).then(function (hit) {
        var network = fetch(req).then(function (res) {
          cachePut(req, res);
          return res;
        }).catch(function () {
          return hit || caches.match(req, { ignoreSearch: true });
        });
        return hit || network;
      })
    );
    return;
  }

  // pages & data: network-first so rebuilt content is seen immediately; cache is offline fallback
  event.respondWith(
    fetch(req).then(function (res) {
      cachePut(req, res);
      return res;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') {
          return caches.match('./index.html').then(function (shell) {
            return shell || new Response(
              '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>离线 · 追剧日历</title><p style="font:16px/1.8 sans-serif;padding:24px">当前离线，请联网后再试。</p>',
              { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
            );
          });
        }
        return undefined;
      });
    })
  );
});
