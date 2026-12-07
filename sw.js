/* Finanzas by Rayito — service worker.
   - Con internet: siempre carga la versión más reciente de la app (red primero, con espera máxima de 3,5 s).
   - Sin internet o red muy lenta: abre con la copia guardada.
   - Al instalar una versión nueva descarga los archivos directo del servidor (sin copias viejas del navegador). */
const VERSION = 'v42-2026-12-07';
const CACHE = 'mis-finanzas-' + VERSION;
const SHELL = ['./', './index.html', './store.js', './manifest.json', './icon-192.png', './icon-512.png', './icon-maskable.png', './icon-180.png', './split.html', './viajes.html', './ui.css', './numeros.js', './politica-privacidad.html'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) =>
    fetch(new Request(u, { cache: 'reload' })).then((r) => { if (!r.ok) throw new Error('No se pudo descargar ' + u); return c.put(u, r); })
  ))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('mis-finanzas-') && k !== CACHE && k !== 'mis-finanzas-fonts').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => { if (e.data === 'skip') self.skipWaiting(); });

const isCode = (u, req) => req.mode === 'navigate' || /\.(html|js|css|json)$/.test(u.pathname) || u.pathname.endsWith('/');
function fromNetwork(req, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('lento')), ms);
    fetch(req, { cache: 'no-cache' }).then((r) => { clearTimeout(t); resolve(r); }, (err) => { clearTimeout(t); reject(err); });
  });
}
self.addEventListener('fetch', (e) => {
  const req = e.request, u = new URL(req.url);
  if (req.method !== 'GET' || u.hostname.endsWith('supabase.co')) return; // datos: siempre a la red
  if (u.origin === location.origin) {
    if (isCode(u, req)) {
      // código de la app: primero la red (lo más nuevo); si no hay red, lo guardado
      e.respondWith(fromNetwork(req, 3500).then((res) => {
        if (res && res.ok) { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(req, cp)); }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))));
      return;
    }
    // imágenes e íconos: primero lo guardado
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((r) => r || fetch(req).then((res) => { if (res.ok) { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(req, cp)); } return res; })));
    return;
  }
  if (/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
    e.respondWith(caches.open('mis-finanzas-fonts').then((c) => c.match(req).then((r) => r || fetch(req).then((res) => { c.put(req, res.clone()); return res; }).catch(() => r))));
  }
});
