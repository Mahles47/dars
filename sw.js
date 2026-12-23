/* دَرس — offline shell */
const CACHE = "dars-v2";
const ASSETS = [
  "./", "./index.html", "./styles.css", "./app.js", "./engine.js", "./pack.js", "./db.js",
  "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png",
  "./pdf.min.mjs", "./pdf.worker.min.mjs",
  "./plex-arabic-400.woff2", "./plex-arabic-500.woff2",
  "./plex-arabic-600.woff2", "./plex-arabic-700.woff2",
  "./plex-latin-400.woff2", "./plex-latin-600.woff2"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  const isShell = /\/(index\.html)?$|\/(app|engine|pack|db)\.js$|\/styles\.css$|\/sw\.js$/.test(url.pathname);
  if (isShell) {
    // network first so a fix reaches him on the next load; cache is the offline fallback
    e.respondWith(
      fetch(e.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return res;
      }).catch(() => caches.match(e.request).then((hit) => hit || caches.match("./index.html")))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match("./index.html")))
  );
});
