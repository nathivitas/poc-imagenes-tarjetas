// Prueba de punta a punta (escenarios 1, 2, 3 y 6 de la PoC) contra los emuladores.
// Levanta el backend, abre un listener como lo haría la app y publica por HTTP.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collection, doc as docRef, getDoc, onSnapshot } from 'firebase/firestore';
import { clientSdk } from './client.js';
import { renderCard, randomDesign } from './cards.js';
import { imageStore } from '../src/imageStore.js';

const PORT = 3999;
const BASE = `http://localhost:${PORT}`;
const PUBLISHER = { 'x-dev-user': 'ana.funcional@banco.test', 'x-dev-roles': 'CardImages.Publish' };
let failures = 0;
const check = (ok, label, extra = '') => {
  console.log(`${ok ? '✔' : '✘'} ${label}${extra ? `  ${extra}` : ''}`);
  if (!ok) failures++;
};

// --- backend ---
const server = spawn(process.execPath, [fileURLToPath(new URL('../src/server.js', import.meta.url))], {
  // El E2E usa identidades de prueba por cabecera, aunque .env tenga AUTH_MODE=entra
  // IMAGE_APPCHECK=enforce: la prueba no tiene token, así que /images/url debe rechazarla
  env: { ...process.env, PORT: String(PORT), AUTH_MODE: 'dev', IMAGE_APPCHECK: 'enforce' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => d.toString().includes('Backend Canales') && resolve());
  server.on('exit', (code) => reject(new Error(`backend terminó con código ${code}`)));
});

// --- "app": listener sobre el catálogo ---
const { db } = clientSdk();
const state = new Map();
const waiters = [];
// Como las apps: según CATALOG_MODE, un solo documento con todo el catálogo o la colección de productos.
// En los dos casos se arma el catálogo completo y se compara para saber qué cambió.
const modeArg = process.argv.includes('--mode') ? process.argv[process.argv.indexOf('--mode') + 1] : process.env.CATALOG_MODE;
const MODE = modeArg === 'collection' ? 'collection' : 'document';
console.log(`Modo del catálogo: ${MODE}`);
function onCatalog(next) {
  const now = Date.now();
  for (const [id, d] of Object.entries(next)) {
    const prev = state.get(id);
    if (prev && prev.imageVersion === d.imageVersion && prev.status === d.status && prev.name === d.name) continue;
    state.set(id, d);
    for (const w of [...waiters]) {
      if (w.match(id, d)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve({ doc: d, receivedAt: now });
      }
    }
  }
}
const unsubscribe = MODE === 'collection'
  ? onSnapshot(collection(db, 'cardProducts'), (snap) => onCatalog(Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]))))
  : onSnapshot(docRef(db, 'catalogView/current'), (snap) => snap.exists() && onCatalog(snap.get('products') ?? {}));
const waitFor = (match, ms = 10_000) =>
  new Promise((resolve, reject) => {
    const w = { match, resolve };
    waiters.push(w);
    setTimeout(() => reject(new Error('timeout esperando el aviso del listener')), ms);
  });

async function publish(productId, buffer, headers = PUBLISHER, fields = {}) {
  const form = new FormData();
  form.append('image', new Blob([buffer]), 'card.png');
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await fetch(`${BASE}/api/cards/${productId}/image`, { method: 'POST', body: form, headers });
  return { status: res.status, body: await res.json() };
}

try {
  await waitFor((id) => id === 'tarjeta-oro');
  const before = state.get('tarjeta-oro').imageVersion;

  // Escenarios 1 y 2: publicar con la app abierta; vN → vN+1
  const img = await renderCard({ name: 'Tarjeta Oro', design: randomDesign() }, 'e2e');
  const pending = waitFor((id, d) => id === 'tarjeta-oro' && d.imageVersion === before + 1);
  const t0 = Date.now();
  const r = await publish('tarjeta-oro', img);
  const { doc, receivedAt } = await pending;
  check(r.status === 201, 'publicar imagen nueva → 201', `v${before} → v${r.body.product?.imageVersion}`);
  check(new RegExp(`/v${before + 1}-[0-9a-f]{32}\\.png$`).test(doc.imagePath), 'la URL cambia con la versión (nombre inmutable y no adivinable)', doc.imagePath);
  const directUrl = imageStore.publicUrl(doc.imagePath);
  const guessed = directUrl.replace(/-[0-9a-f]{32}(?=\.png)/, '');
  const g = await fetch(guessed);
  check(!g.ok, 'adivinar la URL sin la huella no funciona', `HTTP ${g.status}`);
  console.log(`  ⏱  publicación → aviso en el listener: ${receivedAt - t0} ms (incluye validación y subida)`);
  console.log(`  ⏱  commit en Firestore → aviso: ${receivedAt - doc.updatedAt.toMillis()} ms`);

  // El documento único y la colección se escriben en la misma transacción: deben coincidir
  const [viewSnap, prodSnap] = await Promise.all([getDoc(docRef(db, 'catalogView/current')), getDoc(docRef(db, 'cardProducts', 'tarjeta-oro'))]);
  const inView = viewSnap.get('products')?.['tarjeta-oro'];
  check(inView?.imageVersion === prodSnap.get('imageVersion') && inView?.imagePath === prodSnap.get('imagePath'),
    'documento único y colección coinciden', `v${inView?.imageVersion} · ${Object.keys(viewSnap.get('products') ?? {}).length} productos en 1 documento`);

  // Almacén privado: el enlace permanente no sirve; sin App Check no se entregan URL firmadas
  const direct = await fetch(imageStore.publicUrl(doc.imagePath));
  check(!direct.ok, 'el enlace directo al almacén no abre la imagen (almacén privado)', `HTTP ${direct.status}`);
  const noAc = await fetch(`${BASE}/images/url?productId=tarjeta-oro&v=${before + 1}`);
  check(noAc.status === 401, 'pedir URL firmada sin App Check → 401', `HTTP ${noAc.status}`);
  // La URL firmada (aquí, la miniatura del portal) sí descarga la imagen
  // Modo remoteconfig: el archivo de catálogo tiene las mismas protecciones que las imágenes
  check((await fetch(`${BASE}/catalog`)).status === 401, 'archivo de catálogo sin App Check → 401');
  // El portal no recibe ninguna URL: ni directa ni firmada
  const cardsText = await (await fetch(`${BASE}/api/cards`, { headers: PUBLISHER })).text();
  check(!/imageUrl|previewUrl|https?:\/\/[^"]*cards\//.test(cardsText), 'el listado del portal no trae URL de imágenes');
  const thumb = await fetch(`${BASE}/api/cards/tarjeta-oro/image`, { headers: PUBLISHER });
  check(thumb.ok && thumb.headers.get('content-type')?.startsWith('image/'), 'miniatura del portal: bytes con sesión de publicador', `HTTP ${thumb.status}`);
  const thumbAnon = await fetch(`${BASE}/api/cards/tarjeta-oro/image`);
  check(thumbAnon.status === 401, 'miniatura del portal sin sesión → 401', `HTTP ${thumbAnon.status}`);
  // URL firmada como la que recibe la app (en el emulador no hay firma: la sirve el backend)
  const signed = (await imageStore.signedUrl(doc.imagePath, 60)) ?? `${BASE}/emulator-images/${doc.imagePath}`;
  const imgRes = await fetch(signed);
  const cc = imgRes.headers.get('cache-control') ?? '';
  check(imgRes.ok && imgRes.headers.get('content-type')?.startsWith('image/png'), 'la URL firmada descarga la imagen', `${img.length} B`);
  check(cc.includes('immutable') || cc.includes('max-age=31536000'), 'Cache-Control largo en la imagen', cc || '(el emulador no devuelve la cabecera)');
  const meta = await imageStore.info(doc.imagePath);
  check(meta.cacheControl === 'public, max-age=31536000, immutable', `Cache-Control guardado en el objeto (${imageStore.provider})`, meta.cacheControl);

  // Misma foto otra vez → no crea versión
  const dup = await publish('tarjeta-oro', img);
  check(dup.status === 200 && dup.body.unchanged, 'misma foto → sin versión nueva');

  // Validaciones
  const bad = await publish('tarjeta-oro', Buffer.from('no soy una imagen'));
  check(bad.status === 415, 'archivo que no es imagen → 415');
  const sharp = (await import('sharp')).default;
  const square = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#888' } }).png().toBuffer();
  const sq = await publish('tarjeta-oro', square);
  check(sq.status === 422, 'proporción distinta a tarjeta → 422');
  const noRole = await publish('tarjeta-oro', img, { 'x-dev-user': 'juan@banco.test', 'x-dev-roles': 'Viewer' });
  check(noRole.status === 403, 'usuario sin rol publicador → 403');
  const anon = await publish('tarjeta-oro', img, {});
  check(anon.status === 401, 'sin identidad → 401');
  const missing = await publish('tarjeta-nueva', img);
  check(missing.status === 400, 'producto nuevo sin name/channels → 400');

  // Escenario 3: retirar → desaparece en vivo, el archivo sigue en el storage
  const retired = waitFor((id, d) => id === 'tarjeta-platinum' && d.status === 'retired');
  const rr = await fetch(`${BASE}/api/cards/tarjeta-platinum/retire`, { method: 'POST', headers: PUBLISHER });
  const { doc: pd } = await retired;
  check(rr.status === 200, 'retirar producto → aviso en vivo con status=retired');
  const { exists } = await imageStore.info(pd.imagePath);
  check(exists, 'el archivo sigue en el storage después de retirar', pd.imagePath);
  const back = waitFor((id, d) => id === 'tarjeta-platinum' && d.status === 'active');
  await fetch(`${BASE}/api/cards/tarjeta-platinum/reactivate`, { method: 'POST', headers: PUBLISHER });
  await back;
  check(true, 'reactivar producto → aviso en vivo con status=active');

  // Trazabilidad
  const audit = await (await fetch(`${BASE}/api/audit?productId=tarjeta-oro`, { headers: PUBLISHER })).json();
  const last = audit.items[0];
  check(last?.actor?.name === 'ana.funcional@banco.test' && last.action === 'publish_image', 'auditoría: quién, qué y cuándo', `${last?.action} por ${last?.actor?.name} @ ${last?.at}`);
} catch (err) {
  console.error('✘', err.message);
  failures++;
} finally {
  unsubscribe();
  server.kill();
}

console.log(failures ? `\n${failures} verificación(es) fallaron` : '\nE2E OK');
process.exit(failures ? 1 : 0);
