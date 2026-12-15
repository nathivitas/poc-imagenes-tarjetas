// Cliente web de la PoC: listener de Firestore (aviso en vivo) + caché persistente del catálogo.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  connectFirestoreEmulator, collection, doc, onSnapshot,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig, useEmulators, emulators, appCheckSiteKey, catalogCollection, catalogDoc, remoteConfigParam } from '/firebase-config.js';
import { catalogMode, URL_NAME } from '/catalog-mode.js';

const app = initializeApp(firebaseConfig);

// Service worker: guarda la página y el SDK para abrir sin conexión desde cero (ver sw.js).
// No guarda imágenes ni URL firmadas: las imágenes viven en card-images-v1, sin URL.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('service worker:', err.message));
}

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
const stats = { events: 0, downloads: 0 };
let channel = localStorage.getItem('poc.channel') ?? 'persona';
$('channel').value = channel;
$('channel').addEventListener('change', (e) => {
  channel = e.target.value;
  localStorage.setItem('poc.channel', channel);
  render();
});

// Selector de escenario: recarga la página con ?modo=… (documento único, Remote Config o colección)
$('mode').value = catalogMode;
$('mode').addEventListener('change', (e) => {
  const url = new URL(location.href);
  url.searchParams.set('modo', URL_NAME[e.target.value]);
  location.assign(url);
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
      // .ph: tarjeta genérica (solo CSS) para cuando no hay ninguna imagen del producto y no se puede bajar
      el.innerHTML = '<div class="pic"><img alt="" draggable="false"><div class="ph"><b></b><i></i><span>Imagen no disponible</span></div><span class="note"></span></div><div class="meta"><span class="name"></span><span class="ver"></span></div>';
      el.querySelector('img').addEventListener('contextmenu', (e) => e.preventDefault());
      grid.append(el);
    }
    el.querySelector('.name').textContent = p.name;
    el.querySelector('.ph b').textContent = p.name;
    el.querySelector('.ver').textContent = `v${p.imageVersion}`;
    const img = el.querySelector('img');
    img.alt = p.name;
    // Solo se cambia la imagen si la versión es nueva PARA ESTE ELEMENTO. La versión se guarda en el
    // propio <img>: una tarjeta que se quita (retiro o cambio de canal) y vuelve es un elemento nuevo,
    // sin imagen, y la carga otra vez (desde la caché local, sin descargar).
    if (img.dataset.v !== String(p.imageVersion)) {
      img.dataset.v = String(p.imageVersion);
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
  if (catalogFromServer) pruneImageCache(); // ya se puede borrar la versión anterior de este producto
  stats.downloads++;
  $('s-downloads').textContent = stats.downloads;
  return blob;
}

// Borra de la caché las versiones que ya no están en el catálogo (solo con un catálogo recién
// llegado del servidor: uno viejo de la caché podría no conocer la versión nueva y borrarla).
let pruneTimer = null;
let catalogFromServer = false; // con un catálogo de la caché no se borra nada: podría estar atrasado
function pruneImageCache() {
  clearTimeout(pruneTimer);
  pruneTimer = setTimeout(async () => {
    const cache = await imageCache;
    if (!cache) return;
    const keep = new Set([...products.values()].filter((p) => p.imagePath).map((p) => `/__card-images/${p.imagePath}`));
    const keys = await cache.keys();
    const present = new Set(keys.map((req) => new URL(req.url).pathname));
    // Si la versión vigente de un producto todavía no está guardada (backend caído), se conservan
    // sus versiones anteriores: son lo que se muestra mientras tanto, también al recargar.
    const waiting = [...keep].filter((k) => !present.has(k)).map((k) => k.slice(0, k.lastIndexOf('/') + 1));
    let removed = 0;
    for (const req of keys) {
      const path = new URL(req.url).pathname;
      if (keep.has(path) || waiting.some((w) => path.startsWith(w))) continue;
      if (await cache.delete(req)) removed++;
    }
    if (removed) log(`caché de imágenes: ${removed} ${removed === 1 ? 'versión vieja borrada' : 'versiones viejas borradas'} · quedan ${keep.size}`);
  }, 2000);
}

// Si la versión nueva no se puede descargar (sin conexión o backend caído), la tarjeta sigue
// mostrando la imagen anterior, marcada, y se reintenta sola a los 5, 15, 30 y 60 s (luego cada 60 s)
// y enseguida al volver la conexión.
const RETRY_S = [5, 15, 30, 60];
async function showImage(img, p) {
  const card = img.closest('.card');
  clearTimeout(img._retry);
  try {
    const blob = await imageBlob(p);
    if (img.dataset.v !== String(p.imageVersion)) return; // llegó una versión más nueva
    const previous = img.src;
    img.src = URL.createObjectURL(blob);
    if (previous.startsWith('blob:')) URL.revokeObjectURL(previous);
    if (card?.classList.contains('stale')) log(`${p.productId} v${p.imageVersion}: imagen cargada al reintentar`);
    card?.classList.remove('stale', 'noimg');
    delete img.dataset.tries;
  } catch (err) {
    if (img.dataset.v !== String(p.imageVersion) || !img.isConnected) return;
    const tries = Number(img.dataset.tries ?? 0);
    const wait = RETRY_S[Math.min(tries, RETRY_S.length - 1)];
    img.dataset.tries = String(tries + 1);
    card?.classList.add('stale');
    const note = card?.querySelector('.note');
    if (!img.src) { // recién abierta: se busca una versión anterior guardada del mismo producto
      const old = await previousCachedBlob(p).catch(() => null);
      if (old && !img.src && img.dataset.v === String(p.imageVersion)) img.src = URL.createObjectURL(old);
    }
    if (note) note.textContent = img.src ? 'imagen anterior · reintentando' : 'reintentando';
    card?.classList.toggle('noimg', !img.src);
    log(`no se pudo cargar ${p.productId} v${p.imageVersion}: ${err.message} · reintento en ${wait} s`);
    img._retry = setTimeout(() => {
      const now = products.get(p.productId);
      if (img.isConnected && now && img.dataset.v === String(now.imageVersion)) showImage(img, now);
    }, wait * 1000);
  }
}
async function previousCachedBlob(p) {
  const cache = await imageCache;
  if (!cache || !p.imagePath) return null;
  const current = `/__card-images/${p.imagePath}`;
  const prefix = current.slice(0, current.lastIndexOf('/') + 1);
  const version = (path) => Number(path.slice(prefix.length).match(/^v(\d+)/)?.[1] ?? 0);
  const older = (await cache.keys()).map((req) => new URL(req.url).pathname)
    .filter((path) => path !== current && path.startsWith(prefix)).sort((a, b) => version(b) - version(a));
  return older.length ? (await cache.match(older[0])).blob() : null;
}
function retryStaleImages() {
  for (const card of document.querySelectorAll('.card.stale')) {
    const img = card.querySelector('img');
    const p = products.get(card.dataset.id);
    if (p && img.dataset.v === String(p.imageVersion)) showImage(img, p);
  }
}
window.addEventListener('online', () => setTimeout(retryStaleImages, 1000));

// ---------- listener del catálogo (el "push") ----------
// CATALOG_MODE del backend decide qué se escucha:
//   document   → un solo documento con todo el catálogo: 1 lectura por apertura y 1 por cambio
//   collection → la colección de productos: 1 lectura por producto al abrir y 1 por producto cambiado
// En los dos casos se arma el catálogo completo y se compara con lo que había para saber qué cambió.
let first = true;
const same = (a, b) => a.status === b.status && a.imageVersion === b.imageVersion && a.name === b.name
  && JSON.stringify(a.channels) === JSON.stringify(b.channels);

function onCatalog(next, metadata) {
  const conn = $('conn');
  conn.textContent = metadata.fromCache ? 'desde caché / sin conexión' : catalogMode === 'remoteconfig' ? 'en vivo (Remote Config)' : 'en vivo';
  conn.className = `pill ${metadata.fromCache ? 'cache' : 'live'}`;
  if (!next) { // caché vacía en la primera apertura: se espera al servidor
    if (!products.size && metadata.fromCache && !navigator.onLine) $('grid').innerHTML = '<p class="empty">Sin conexión: todavía no hay tarjetas guardadas en este equipo. Aparecen solas cuando vuelva la conexión.</p>';
    return;
  }

  const now = Date.now();
  const changed = new Set();
  for (const id of products.keys()) if (!(id in next)) { products.delete(id); changed.add(id); }
  for (const [id, p] of Object.entries(next)) {
    const prev = products.get(id);
    if (prev && same(prev, p)) continue;
    products.set(id, p);
    changed.add(id);
    if (first) continue;

    stats.events++;
    // updatedAt: Timestamp de Firestore o texto ISO (archivo de catálogo de Remote Config)
    const at = p.updatedAt?.toMillis?.() ?? (p.updatedAt ? Date.parse(p.updatedAt) : null);
    const lag = at ? now - at : null;
    if (lag !== null) $('s-latency').textContent = `${lag} ms`;
    let what = 'cambió';
    if (!prev) what = 'nuevo producto';
    else if (prev.status !== p.status) what = p.status === 'retired' ? 'retirado' : 'reactivado';
    else if (prev.imageVersion !== p.imageVersion) what = `imagen v${prev.imageVersion} → v${p.imageVersion}`;
    log(`${id}: ${what}${lag !== null ? ` · ${lag} ms` : ''}`);
  }
  catalogFromServer = !metadata.fromCache;
  if (!metadata.fromCache) pruneImageCache();
  if (!changed.size && !first) return;
  if (first) {
    const how = catalogMode === 'collection' ? `colección ${catalogCollection}`
      : catalogMode === 'remoteconfig' ? 'archivo de catálogo (Remote Config, sin Firestore)' : `1 documento (${catalogDoc})`;
    log(`catálogo inicial: ${products.size} productos · ${how} · ${metadata.fromCache ? 'caché' : 'servidor'}`);
  }
  first = false;
  render(changed);
}

const onError = (err) => {
  $('conn').textContent = `error: ${err.code}`;
  log(`error del listener: ${err.message}`);
};
if (catalogMode === 'remoteconfig') {
  // Escenarios A2 y B: no se abre ningún listener de Firestore (0 lecturas). Ver Remote Config abajo.
  log('modo remoteconfig: Firestore no se usa; Remote Config avisa la versión del catálogo');
} else if (catalogMode === 'collection') {
  onSnapshot(collection(db, catalogCollection), { includeMetadataChanges: true }, (snap) => {
    const next = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
    onCatalog(snap.empty && snap.metadata.fromCache ? null : next, snap.metadata);
  }, onError);
} else {
  onSnapshot(doc(db, catalogDoc), { includeMetadataChanges: true }, (snap) => {
    onCatalog(snap.exists() ? snap.get('products') ?? {} : null, snap.metadata);
  }, onError);
}

// ---------- Remote Config en tiempo real (no existe en los emuladores) ----------
// document/collection: solo muestra la señal catalog_version.
// remoteconfig (escenarios A2 y B): la señal ES el aviso. Al cambiar N, la app pide catalog/vN.json
// al backend (con App Check) y lo aplica. Sin Firestore. El último catálogo se guarda para abrir sin conexión.
const RC_MODE = catalogMode === 'remoteconfig';
const LAST = `catalog-file:${remoteConfigParam}`;
let loadedVersion = 0;

// version: número de Remote Config, o 'latest' (la vigente según el backend) cuando no hay señal
async function loadCatalogFile(version, why) {
  if (!version || (version !== 'latest' && version <= loadedVersion)) return;
  const t0 = performance.now();
  try {
    const token = await appCheckToken().catch(() => null);
    const res = await fetch(version === 'latest' ? '/catalog' : `/catalog?v=${version}`, { headers: token ? { 'X-Firebase-AppCheck': token } : {} });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const file = await res.json();
    if (file.version <= loadedVersion) return;
    loadedVersion = file.version;
    localStorage.setItem(LAST, JSON.stringify(file));
    log(`catálogo v${file.version} descargado (${why}) · ${Math.round(performance.now() - t0)} ms`);
    onCatalog(file.products, { fromCache: false });
  } catch (err) {
    log(`no se pudo bajar el catálogo v${version}: ${err.message}`);
  }
}

if (RC_MODE) {
  // Abrir sin conexión: se muestra el último catálogo guardado mientras llega la versión vigente
  const last = JSON.parse(localStorage.getItem(LAST) ?? 'null');
  if (last) onCatalog(last.products, { fromCache: true });
}

if (useEmulators && RC_MODE) {
  // Los emuladores no tienen Remote Config: se carga la versión vigente una vez (sin aviso en vivo)
  await loadCatalogFile('latest', 'emulador, sin Remote Config');
}
// El SDK de Remote Config guarda en el navegador una espera de reconexión del aviso en vivo que crece con
// cada corte (1, 2, 4, 8… minutos) y sobrevive a las recargas: tras ocultar la ventana o abrir sin
// conexión, el aviso en vivo puede tardar minutos en volver, sin ningún error visible. En modo
// remoteconfig se borra esa espera al abrir y al volver la conexión o la ventana, para que la prueba
// muestre Remote Config en su mejor caso (el comportamiento por defecto del SDK es el otro).
async function clearRealtimeBackoff() {
  if (!(await indexedDB.databases?.())?.some((d) => d.name === 'firebase_remote_config')) return null;
  const db = await new Promise((ok, ko) => { const r = indexedDB.open('firebase_remote_config'); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
  try {
    if (!db.objectStoreNames.contains('app_namespace_store')) return null;
    const store = db.transaction('app_namespace_store', 'readwrite').objectStore('app_namespace_store');
    const rows = await new Promise((ok) => { const r = store.getAll(); r.onsuccess = () => ok(r.result ?? []); r.onerror = () => ok([]); });
    const backoff = rows.filter((row) => String(row.compositeKey).endsWith(',realtime_backoff_metadata'));
    for (const row of backoff) store.delete(row.compositeKey);
    const v = backoff[0]?.value;
    return v ? { failed: v.numFailedStreams ?? 0, waitMs: Math.max(0, new Date(v.backoffEndTimeMillis).getTime() - Date.now()) } : null;
  } finally {
    db.close();
  }
}
const reportBackoff = (b, when) => {
  if (b && (b.failed || b.waitMs)) log(`Remote Config: espera de reconexión del SDK borrada ${when} (${b.failed} cortes, faltaban ${Math.round(b.waitMs / 1000)} s)`);
};

if (!useEmulators) {
  try {
    if (RC_MODE) reportBackoff(await clearRealtimeBackoff().catch(() => null), 'al abrir');
    const { getRemoteConfig, fetchAndActivate, getValue, onConfigUpdate, activate } =
      await import('https://www.gstatic.com/firebasejs/13.5.1/firebase-remote-config.js');
    const rc = getRemoteConfig(app);
    // remoteconfig: siempre se consulta al abrir (en producción conviene un intervalo y confiar en el tiempo real)
    rc.settings.minimumFetchIntervalMillis = RC_MODE ? 0 : 60 * 60 * 1000;
    const current = () => getValue(rc, remoteConfigParam).asNumber();
    const show = () => { $('s-rc').textContent = `${remoteConfigParam} ${getValue(rc, remoteConfigParam).asString() || '—'}`; };
    // Fetch al iniciar: cubre lo publicado mientras la página estaba cerrada. Si falla (por ejemplo,
    // la app abrió sin conexión gracias al service worker) se sigue igual: el listener y los
    // manejadores de abajo se ponen al día cuando vuelva la conexión.
    let fetched = true;
    await fetchAndActivate(rc).catch((err) => { fetched = false; log(`Remote Config: ${err.code ?? err.message}`); });
    show();
    // Sin conexión no se intenta: se queda el último catálogo guardado
    const catchUp = async (why) => {
      if (!navigator.onLine) return;
      await fetchAndActivate(rc).then(() => { fetched = true; }).catch(() => {});
      show();
      if (fetched && current() > loadedVersion) await loadCatalogFile(current(), why);
      else if (!fetched) await loadCatalogFile('latest', `${why}, sin Remote Config`);
    };
    if (RC_MODE && fetched) await loadCatalogFile(current(), 'al abrir');
    else if (RC_MODE && navigator.onLine) await loadCatalogFile('latest', 'al abrir, sin Remote Config');
    let signalAt = 0;
    let unsubscribe = () => {};
    // La señal se usa solo como «algo cambió»: si el valor que trae Remote Config todavía no es el
    // nuevo (la plantilla tarda en propagarse), se pide la versión vigente al backend, que la lee de
    // Firestore. Lo mismo ante un error del aviso en vivo.
    // Las pestañas del mismo sitio comparten el almacenamiento de Remote Config. El SDK solo avisa si la
    // versión de la plantilla es mayor que la activa guardada: si otra pestaña ya la activó, esta no se
    // entera. Por eso la pestaña que recibe la señal la reenvía a las demás.
    const tabs = 'BroadcastChannel' in self ? new BroadcastChannel(`rc-signal:${remoteConfigParam}`) : null;
    if (tabs && RC_MODE) tabs.onmessage = async ({ data }) => {
      if (!(Number(data) > loadedVersion)) return;
      const t0 = performance.now();
      stats.events++;
      $('s-events').textContent = stats.events;
      log(`Remote Config: ${remoteConfigParam} → ${data} (señal recibida por otra pestaña)`);
      await loadCatalogFile(Number(data), 'aviso reenviado por otra pestaña');
      $('s-latency').textContent = `${Math.round(performance.now() - t0)} ms (señal → catálogo)`;
    };
    const listen = () => { unsubscribe(); unsubscribe = onConfigUpdate(rc, {
      next: async (update) => {
        signalAt = performance.now();
        await activate(rc);
        show();
        log(`Remote Config: cambió ${[...update.getUpdatedKeys()].join(', ')} → ${current()}`);
        if (update.getUpdatedKeys().has(remoteConfigParam)) tabs?.postMessage(current());
        if (RC_MODE && update.getUpdatedKeys().has(remoteConfigParam)) {
          stats.events++;
          $('s-events').textContent = stats.events;
          if (current() > loadedVersion) await loadCatalogFile(current(), 'aviso en tiempo real');
          else await loadCatalogFile('latest', 'aviso en tiempo real, versión pedida al backend');
          $('s-latency').textContent = `${Math.round(performance.now() - signalAt)} ms (señal → catálogo)`;
        }
      },
      error: async (err) => {
        if (!navigator.onLine) return; // sin conexión es lo esperado; al volver la red se reconecta
        log(err.message.startsWith('Remote Config') ? err.message : `Remote Config: ${err.message}`);
        if (RC_MODE && navigator.onLine) await loadCatalogFile('latest', 'tras un error del aviso en vivo');
      },
      complete: () => {},
    }); };
    listen();
    // Borra la espera guardada por el SDK y vuelve a abrir el aviso en vivo enseguida
    const reconnect = async (when) => {
      if (!RC_MODE) return;
      reportBackoff(await clearRealtimeBackoff().catch(() => null), when);
      listen();
    };
    if (RC_MODE) {
      // Remote Config no informa si hay conexión (Firestore sí): se usa el estado del navegador
      const connState = () => {
        $('conn').textContent = navigator.onLine ? 'en vivo (Remote Config)' : 'desde caché / sin conexión';
        $('conn').className = `pill ${navigator.onLine ? 'live' : 'cache'}`;
      };
      connState();
      window.addEventListener('offline', connState);
      // Al volver la conexión se consulta enseguida. Si la app abrió sin conexión, el canal en tiempo
      // real de Remote Config queda en espera de reintentos (cada vez más espaciados, guardados por
      // el SDK) y tarda minutos en volver: mientras tanto se cubre al volver a primer plano.
      window.addEventListener('online', async () => { connState(); await reconnect('al volver la conexión'); catchUp('al volver la conexión'); });
      // El tiempo real de Remote Config puede pausarse con la pestaña o la app en segundo plano:
      // al volver, se consulta otra vez para no quedarse atrás.
      document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState !== 'visible') return;
        await reconnect('al volver a primer plano');
        await catchUp('al volver a primer plano');
      });
    }
  } catch (err) {
    $('s-rc').textContent = 'no disponible';
    log(`Remote Config: ${err.message}`);
    if (RC_MODE) await loadCatalogFile('latest', 'sin Remote Config');
  }
}
