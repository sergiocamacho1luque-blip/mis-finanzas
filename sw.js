/* Mis finanzas — service worker: la app abre sin internet. */
const VERSION = 'v16-2026-12-02';
const CACHE = 'mis-finanzas-' + VERSION;
const SHELL = ['./', './index.html', './store.js', './manifest.json', './icon-192.png', './icon-512.png', './icon-maskable.png', './icon-180.png', './split.html', './viajes.html', './ui.css', './numeros.js', './politica-privacidad.html'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('mis-finanzas-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('message', (e) => { if (e.data === 'skip') self.skipWaiting(); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.hostname.endsWith('supabase.co')) return; // datos: siempre a la red
  if (u.origin === location.origin) {
    // la app: primero lo guardado (abre sin internet); se actualiza con una versión nueva del service worker
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request).then((res) => { if (res.ok) { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); } return res; }).catch(() => caches.match('./index.html'))));
    return;
  }
  if (/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
    e.respondWith(caches.open('mis-finanzas-fonts').then((c) => c.match(e.request).then((r) => r || fetch(e.request).then((res) => { c.put(e.request, res.clone()); return res; }).catch(() => r))));
  }
});
