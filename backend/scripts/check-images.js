// Verifica que ninguna imagen se pueda ver ni encontrar por fuera de la app. Contra el proyecto real.
//   npm run check:images                                   almacén de IMAGE_STORE y catálogo de CATALOG_PREFIX
//   npm run check:images -- --url https://<app>             además, el backend desplegado (o http://localhost:3000)
// Para el despliegue de Azure: IMAGE_STORE=azure y CATALOG_PREFIX=azure_ (en Windows: $env:IMAGE_STORE="azure").
// Comprueba:
//   1. almacén: el enlace directo, el listado, una firma alterada, una firma de otra imagen,
//      una caducidad alargada a mano y una URL caducada se rechazan; una URL firmada vigente funciona
//   2. catálogo público de Firestore (documento único y colección): sin ninguna URL
//   3. backend: /images/url sin App Check o con un token falso → 401; el portal (listado y miniaturas)
//      sin sesión → 401; la ruta del emulador no existe; ninguna página ni script nombra el almacén
// Tarda ~25 s (espera a que caduque una URL de 5 s).
import { parseArgs } from 'node:util';
import { doc, getDoc, collection, getDocs } from 'firebase/firestore';
import { clientSdk } from './client.js';
import { imageStore } from '../src/imageStore.js';
import { listProducts, getCatalogFile } from '../src/catalog.js';

const { values: o } = parseArgs({ options: { url: { type: 'string' } } });
let failures = 0;
const check = (ok, label, extra = '') => {
  console.log(`${ok ? '✔' : '✘'} ${label}${extra ? `  ${extra}` : ''}`);
  if (!ok) failures++;
};
const status = (url, init) => fetch(url, { redirect: 'manual', ...init }).then((r) => r.status).catch((e) => `error ${e.cause?.code ?? e.message}`);
const rejected = async (label, url, init) => { const s = await status(url, init); check(s !== 200, label, `HTTP ${s}`); };
const STORE_HOSTS = /blob\.core\.windows\.net|storage\.googleapis\.com|firebasestorage\.googleapis\.com|X-Goog-Signature|[?&]sig=/;

const store = imageStore.provider;
const prefix = process.env.CATALOG_PREFIX ?? '';
const p = (await listProducts()).find((x) => x.status === 'active' && x.imagePath && (x.imageStore ?? 'firebase') === store);
if (!p) throw new Error(`No hay productos activos con imágenes en ${store} en el catálogo "${prefix}cardProducts"`);
console.log(`Almacén ${store} · catálogo ${prefix}cardProducts · ${p.productId} v${p.imageVersion}\n`);

// ---------- 1. Almacén ----------
console.log('— Almacén');
const direct = imageStore.publicUrl(p.imagePath);
await rejected('enlace directo a la imagen', direct);
if (store === 'firebase') {
  const b = process.env.STORAGE_BUCKET;
  await rejected('enlace público de Cloud Storage', `https://storage.googleapis.com/${b}/${p.imagePath}`);
  await rejected('listado del bucket', `https://storage.googleapis.com/storage/v1/b/${b}/o`);
} else {
  await rejected('listado del contenedor', `https://${process.env.AZURE_STORAGE_ACCOUNT}.blob.core.windows.net/${process.env.AZURE_STORAGE_CONTAINER}?restype=container&comp=list`);
}
const good = await imageStore.signedUrl(p.imagePath, 600);
if (!good) {
  console.log('  (emulador: no hay URL firmadas; se omiten las pruebas de firma)');
} else {
  check(await status(good) === 200, 'URL firmada vigente descarga (control)');
  const sigKey = store === 'firebase' ? 'X-Goog-Signature' : 'sig';
  const altered = new URL(good);
  const sig = altered.searchParams.get(sigKey);
  altered.searchParams.set(sigKey, (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1));
  await rejected('firma alterada', altered.toString());
  const other = new URL(good);
  other.pathname = other.pathname.replace(/v\d+-[0-9a-f]{32}/, 'v1-00000000000000000000000000000000');
  await rejected('la firma de una imagen no abre otra', other.toString());
  const longer = new URL(good);
  if (store === 'firebase') longer.searchParams.set('X-Goog-Expires', '604800');
  else longer.searchParams.set('se', new Date(Date.now() + 30 * 86400_000).toISOString().replace(/\.\d+Z$/, 'Z'));
  await rejected('caducidad alargada a mano', longer.toString());
  const short = await imageStore.signedUrl(p.imagePath, 5);
  await new Promise((r) => setTimeout(r, 20_000));
  await rejected('URL firmada usada después de caducar', short);
}

// ---------- 2. Catálogo público ----------
console.log('\n— Catálogo público (lo que cualquiera puede leer de Firestore)');
const { db } = clientSdk();
const view = await getDoc(doc(db, `${prefix}catalogView/current`));
check(view.exists() && !/https?:\/\//.test(JSON.stringify(view.data())), 'documento único sin URL', `${Object.keys(view.get('products') ?? {}).length} productos`);
const docs = (await getDocs(collection(db, `${prefix}cardProducts`))).docs.map((d) => d.data());
const withUrl = docs.filter((d) => /https?:\/\//.test(JSON.stringify(d)));
const file = await getCatalogFile(0);
check(!/https?:\/\//.test(file.text), 'archivo de catálogo (modo remoteconfig) sin URL', `v${file.version}`);
check(withUrl.length === 0, 'colección sin URL', withUrl.length ? `${withUrl.length} con URL de una versión anterior: se limpian al republicar` : `${docs.length} productos`);

// ---------- 3. Backend ----------
if (o.url) {
  const base = o.url.replace(/\/+$/, '');
  console.log(`\n— Backend ${base}`);
  const q = `/images/url?productId=${encodeURIComponent(p.productId)}`;
  check(await status(`${base}${q}`) === 401, 'pedir URL de imagen sin App Check → 401');
  check(await status(`${base}${q}`, { headers: { 'X-Firebase-AppCheck': 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.ZmFrZQ' } }) === 401, 'pedir URL con un token de App Check falso → 401');
  check(await status(`${base}/catalog`) === 401, 'pedir el archivo de catálogo sin App Check → 401');
  check(await status(`${base}/api/cards`) === 401, 'listado del portal sin sesión → 401');
  check(await status(`${base}/api/cards/${p.productId}/image`) === 401, 'miniatura del portal sin sesión → 401');
  const emu = await status(`${base}/emulator-images/${p.imagePath}`);
  check(emu === 404 || base.includes('localhost'), 'la ruta de imágenes del emulador no existe', `HTTP ${emu}`);
  for (const page of ['/', '/admin.html', '/app.js', '/admin.js', '/firebase-config.js', '/sw.js']) {
    const text = await fetch(`${base}${page}`).then((r) => r.text()).catch(() => '');
    check(text && !STORE_HOSTS.test(text), `${page} no nombra el almacén ni trae firmas`);
  }
}

console.log(failures ? `\n✘ ${failures} verificaciones fallaron` : '\n✔ Ninguna imagen se puede ver ni encontrar por fuera de la app');
process.exit(failures ? 1 : 0);
