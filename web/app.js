// Cliente web de la PoC: listener de Firestore (aviso en vivo) + caché persistente del catálogo.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  connectFirestoreEmulator, collection, onSnapshot,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig, useEmulators, emulators, appCheckSiteKey, catalogCollection, remoteConfigParam } from '/firebase-config.js';

const app = initializeApp(firebaseConfig);

// App Check: antes de usar Firestore, para que cada solicitud lleve el token que prueba que
// viene de esta app (reCAPTCHA Enterprise, invisible para el usuario).
const acStatus = (text, cls = '') => {
  const el = document.getElementById('s-ac');
  el.textContent = text;
  el.className = cls;
};
// Token de App Check para pedir URL de imágenes al backend (null si App Check está apagado)
let appCheckToken = async () => null;
if (appCheckSiteKey && !useEmulators) {
  const { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } =
    await import('https://www.gstatic.com/firebasejs/13.5.1/firebase-app-check.js');
  const appCheck = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey),
    isTokenAutoRefreshEnabled: true,
  });
  appCheckToken = async () => (await getToken(appCheck)).token;
  acStatus('verificando…');
  getToken(appCheck)
    .then(() => acStatus('verificado ✓', 'ok'))
    .catch((err) => acStatus(`sin token (${err.code ?? err.message})`, 'bad'));
} else {
  acStatus(useEmulators ? 'no aplica (emuladores)' : 'desactivado');
}

// En web la persistencia viene apagada: se activa aquí (catálogo disponible sin conexión)
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});
if (useEmulators) connectFirestoreEmulator(db, ...emulators.firestore);

// ---------- estado y UI ----------
const $ = (id) => document.getElementById(id);
const products = new Map(); // productId → datos del catálogo
const shownVersion = new Map(); // productId → imageVersion pintada (evita descargas repetidas)
const stats = { events: 0, downloads: 0 };
let channel = localStorage.getItem('poc.channel') ?? 'persona';
$('channel').value = channel;
$('channel').addEventListener('change', (e) => {
  channel = e.target.value;
  localStorage.setItem('poc.channel', channel);
  render();
});

function log(msg) {
  const li = document.createElement('li');
  li.innerHTML = `<time>${new Date().toLocaleTimeString('es')}</time>`;
  li.append(msg);
  $('log').prepend(li);
}

function render(changedIds = new Set()) {
  const grid = $('grid');
  const visible = [...products.values()]
    .filter((p) => p.status === 'active' && p.channels?.includes(channel))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));

  // quitar tarjetas que ya no corresponden (retiradas o de otro canal)
  for (const el of grid.querySelectorAll('.card')) {
    if (!visible.some((p) => p.productId === el.dataset.id)) el.remove();
  }
  for (const p of visible) {
    let el = grid.querySelector(`.card[data-id="${p.productId}"]`);
    if (!el) {
      el = document.createElement('article');
      el.className = 'card';
      el.dataset.id = p.productId;
      // La imagen se muestra como blob: "Copiar dirección de imagen" no revela la URL del almacén
      el.innerHTML = '<img alt="" draggable="false"><div class="meta"><span class="name"></span><span class="ver"></span></div>';
      el.querySelector('img').addEventListener('contextmenu', (e) => e.preventDefault());
      grid.append(el);
    }
    el.querySelector('.name').textContent = p.name;
    el.querySelector('.ver').textContent = `v${p.imageVersion}`;
    const img = el.querySelector('img');
    img.alt = p.name;
    // Solo se cambia la imagen si la versión es nueva
    if (shownVersion.get(p.productId) !== p.imageVersion) {
      shownVersion.set(p.productId, p.imageVersion);
      showImage(img, p);
    }
    grid.append(el); // mantiene el orden
    if (changedIds.has(p.productId)) {
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1200);
    }
  }
  if (!visible.length) grid.innerHTML = '<p class="empty">No hay tarjetas activas para este canal.</p>';
  else grid.querySelector('.empty')?.remove();
  $('s-events').textContent = stats.events;
  $('s-downloads').textContent = stats.downloads;
}

// ---------- imágenes: almacén privado, URL firmada que caduca, caché por versión ----------
// La clave de caché es la ruta versionada (contenido inmutable): cada versión se descarga una vez
// por dispositivo. No es una URL real: nunca sale del navegador.
const imageCache = 'caches' in window ? caches.open('card-images-v1') : Promise.resolve(null);

async function imageBlob(p) {
  const key = new Request(`/__card-images/${p.imagePath}`);
  const cache = await imageCache;
  const hit = await cache?.match(key);
  if (hit) return hit.blob();

  const token = await appCheckToken().catch(() => null);
  const res = await fetch(`/images/url?productId=${encodeURIComponent(p.productId)}&v=${p.imageVersion}`,
    { headers: token ? { 'X-Firebase-AppCheck': token } : {} });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  const img = await fetch(body.url, { referrerPolicy: 'no-referrer' });
  if (!img.ok) throw new Error(`imagen HTTP ${img.status}`);
  const blob = await img.blob();
  await cache?.put(key, new Response(blob, { headers: { 'content-type': blob.type } }));
  stats.downloads++;
  $('s-downloads').textContent = stats.downloads;
  return blob;
}

async function showImage(img, p) {
  try {
    const blob = await imageBlob(p);
    if (shownVersion.get(p.productId) !== p.imageVersion) return; // llegó una versión más nueva
    const previous = img.src;
    img.src = URL.createObjectURL(blob);
    if (previous.startsWith('blob:')) URL.revokeObjectURL(previous);
  } catch (err) {
    shownVersion.delete(p.productId); // se reintenta con el próximo cambio
    log(`no se pudo cargar ${p.productId} v${p.imageVersion}: ${err.message}`);
  }
}

// ---------- listener del catálogo (el "push") ----------
let first = true;
onSnapshot(collection(db, catalogCollection), { includeMetadataChanges: true }, (snap) => {
  const conn = $('conn');
  conn.textContent = snap.metadata.fromCache ? 'desde caché / sin conexión' : 'en vivo';
  conn.className = `pill ${snap.metadata.fromCache ? 'cache' : 'live'}`;

  const changes = snap.docChanges();
  if (!changes.length) return;
  const now = Date.now();
  const changed = new Set();

  for (const ch of changes) {
    const p = ch.doc.data();
    const prev = products.get(ch.doc.id);
    if (ch.type === 'removed') products.delete(ch.doc.id);
    else products.set(ch.doc.id, p);
    changed.add(ch.doc.id);
    if (first) continue;

    stats.events++;
    const lag = p.updatedAt ? now - p.updatedAt.toMillis() : null;
    if (lag !== null) $('s-latency').textContent = `${lag} ms`;
    let what = 'cambió';
    if (!prev) what = 'nuevo producto';
    else if (prev.status !== p.status) what = p.status === 'retired' ? 'retirado' : 'reactivado';
    else if (prev.imageVersion !== p.imageVersion) what = `imagen v${prev.imageVersion} → v${p.imageVersion}`;
    log(`${p.productId}: ${what}${lag !== null ? ` · ${lag} ms` : ''}`);
  }
  if (first) log(`catálogo inicial: ${products.size} productos (${snap.metadata.fromCache ? 'caché' : 'servidor'})`);
  first = false;
  render(changed);
}, (err) => {
  $('conn').textContent = `error: ${err.code}`;
  log(`error del listener: ${err.message}`);
});

// ---------- Remote Config en tiempo real (opcional; no existe en los emuladores) ----------
if (!useEmulators) {
  try {
    const { getRemoteConfig, fetchAndActivate, getValue, onConfigUpdate, activate } =
      await import('https://www.gstatic.com/firebasejs/13.5.1/firebase-remote-config.js');
    const rc = getRemoteConfig(app);
    rc.settings.minimumFetchIntervalMillis = 60 * 60 * 1000;
    const show = () => { $('s-rc').textContent = `${remoteConfigParam} ${getValue(rc, remoteConfigParam).asString() || '—'}`; };
    await fetchAndActivate(rc); // fetch al iniciar: cubre lo publicado mientras la página estaba cerrada
    show();
    onConfigUpdate(rc, {
      next: async (update) => {
        await activate(rc);
        show();
        log(`Remote Config: cambió ${[...update.getUpdatedKeys()].join(', ')}`);
      },
      error: (err) => log(`Remote Config: ${err.message}`),
      complete: () => {},
    });
  } catch (err) {
    $('s-rc').textContent = 'no disponible';
    log(`Remote Config: ${err.message}`);
  }
}
