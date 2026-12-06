/* BioVision service worker: caches the app so it opens with NO internet after the first visit. */
const CACHE = "biovision-v9";   // change this number every time you edit ANY file

// Must cache successfully, otherwise the install fails (so you notice a missing file)
const CORE = [
  "./", "index.html", "style.css", "core.js", "storage.js", "app.js",
  "report.js", "manifest.webmanifest"
];

// Nice to have, a failure here will not block the install
const EXTRA = [
  "opencv.js", "icons/icon-192.png", "icons/icon-512.png"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(CORE).then(function () {
        return Promise.all(EXTRA.map(function (f) {
          return cache.add(f).catch(function () { /* skip if missing */ });
        }));
      });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== CACHE; })
            .map(function (k) { return caches.delete(k); })
      );
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET") return;
  if (new URL(e.request.url).origin !== location.origin) return;

  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
      // try the network in the background to keep the cache fresh
      const net = fetch(e.request).then(function (resp) {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        }
        return resp;
      }).catch(function () { return null; });

      if (hit) {                       // cache first: instant and works offline
        e.waitUntil(net);
        return hit;
      }
      return net.then(function (r) {
        if (r) return r;
        return e.request.mode === "navigate"
          ? caches.match("index.html")
          : Response.error();
      });
    })
  );
});
