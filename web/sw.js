// Service worker de la app web: guarda la "cáscara" de la app (HTML, CSS, JS y el SDK de Firebase)
// para que la app abra sin conexión desde cero. Los datos ya quedan en el navegador: el catálogo en
// IndexedDB (Firestore) o localStorage (Remote Config) y las imágenes en Cache Storage (card-images-v1).
//
// Qué NO toca, a propósito:
//   - /images/url, /catalog, /api/...  → siempre a la red (App Check, sesión, datos vivos)
//   - las URL firmadas del almacén     → nunca se guardan: caducan y no deben quedar en ninguna caché
//   - el portal (admin.html)           → no necesita funcionar sin conexión
//   - card-images-v1                   → la maneja app.js; este archivo no la crea ni la borra
const SHELL = 'app-shell-v1';
const SHELL_FILES = ['/', '/styles.css', '/app.js', '/catalog-mode.js', '/deploy-badge.js', '/firebase-config.js'];
const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';
const SDK_FILES = ['firebase-app.js', 'firebase-firestore.js', 'firebase-app-check.js', 'firebase-remote-config.js'].map((f) => SDK + f);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await cache.addAll([...SHELL_FILES, ...SDK_FILES]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('app-shell-') && name !== SHELL) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

// Primero la red (así cada despliegue se ve enseguida) y, sin conexión, lo guardado
async function networkFirst(request, key) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(request);
    if (res.ok) await cache.put(key, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(key);
    if (hit) return hit;
    throw err;
  }
}

// El SDK tiene la versión en la URL: no cambia, primero la caché
async function cacheFirst(request) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) await cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.href.startsWith(SDK)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (url.origin !== self.location.origin) return; // almacén, reCAPTCHA, Firestore: sin tocar

  // La app con cualquier ?modo= es la misma página: se guarda una sola vez, como '/'
  if (request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html')) {
    event.respondWith(networkFirst(request, '/'));
    return;
  }
  if (SHELL_FILES.includes(url.pathname) && url.pathname !== '/') {
    event.respondWith(networkFirst(request, url.pathname));
  }
});
