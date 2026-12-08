// Service Worker: hält die App-Dateien offline vor (die PDFs liegen in IndexedDB).
importScripts('js/version.js');
const VERSION = self.APP_VERSION;
const CACHE = 'noten-' + VERSION;
const FILES = [
  './', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/db.js', 'js/pdf.js', 'js/lines.js', 'js/stream.js', 'js/store.js', 'js/ui.js', 'js/viewer.js', 'js/stamps.js', 'js/export.js', 'js/pages.js', 'js/search.js', 'js/metro.js', 'js/flow.js', 'js/navmarks.js', 'js/cover.js', 'js/scan.js', 'js/omr.js', 'js/player.js', 'js/musicxml.js', 'js/spielfolge.js', 'js/version.js', 'js/eg.js', 'js/audio.js', 'js/pitchshift.js', 'js/pitch-worklet.js', 'js/share.js', 'js/update.js', 'js/tablet-link.js',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs', 'vendor/qr/jsQR.js',
  'hilfe/index.html', 'hilfe/hilfe.css',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('noten-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Erst Netz (damit Updates ankommen), bei fehlender Verbindung aus dem Cache.
// App-Dateien: höchstens 2,5 s auf den PC warten – unterwegs (fremdes WLAN, kein Netz) startet die App
// sonst sehr langsam. Andere Anfragen (z. B. PDF-Import) laufen ohne Zeitgrenze.
const isAppFile = (url, req) => req.mode === 'navigate' || FILES.some((f) => url.pathname.endsWith(f.replace('./', '/')));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const app = isAppFile(url, e.request);
  // App-Dateien am Server nachfragen statt den HTTP-Zwischenspeicher (GitHub: 10 Minuten) zu nehmen
  const net = fetch(app ? new Request(url.href, { cache: 'no-cache', credentials: 'same-origin' }) : e.request).then((res) => {
    if (res.ok && app) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return res;
  });
  const fromCache = () => caches.match(e.request, { ignoreSearch: true })
    .then((r) => r || (e.request.mode === 'navigate' ? caches.match('index.html') : null));
  if (!app) { e.respondWith(net.catch(() => fromCache().then((r) => r || Response.error()))); return; }
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung')), 2500));
  e.respondWith(Promise.race([net, timeout]).catch(() => fromCache().then((r) => r || net)));
});
