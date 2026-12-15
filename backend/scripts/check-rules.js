// Escenario 6 de la PoC: un cliente no puede escribir; solo lee el catálogo.
import { doc, getDoc, setDoc, updateDoc, getDocs, collection } from 'firebase/firestore';
import { ref, uploadBytes, getBytes } from 'firebase/storage';
import { clientSdk } from './client.js';

const { db, storage } = clientSdk();
let failures = 0;

async function expect(label, fn, shouldSucceed) {
  try {
    await fn();
    console.log(`${shouldSucceed ? '✔' : '✘'} ${label}: permitido`);
    if (!shouldSucceed) failures++;
  } catch (err) {
    const denied = /permission|unauthorized|403/i.test(`${err.code} ${err.message}`);
    console.log(`${!shouldSucceed && denied ? '✔' : '✘'} ${label}: rechazado (${err.code})`);
    if (shouldSucceed || !denied) failures++;
  }
}

const PREFIX = process.env.CATALOG_PREFIX ?? '';
const CATALOG = `${PREFIX}cardProducts`;
const VIEW = `${PREFIX}catalogView/current`;
await expect('leer el catálogo (documento único)', () => getDoc(doc(db, VIEW)), true);
await expect('leer los productos uno por uno (CATALOG_MODE=collection)', () => getDocs(collection(db, CATALOG)), true);
await expect('escribir el documento del catálogo', () => setDoc(doc(db, VIEW), { products: {} }), false);
// La ruta de la imagen se toma del catálogo: los nombres no son adivinables
const { imagePath } = (await getDoc(doc(db, VIEW))).get('products')['tarjeta-oro'];
await expect('crear producto desde el cliente', () => setDoc(doc(db, CATALOG, 'hack'), { name: 'x' }), false);
await expect('cambiar imageUrl desde el cliente', () => updateDoc(doc(db, CATALOG, 'tarjeta-oro'), { imageUrl: 'https://evil' }), false);
await expect('leer auditLog desde el cliente', () => getDocs(collection(db, 'auditLog')), false);
await expect('leer catalogMeta desde el cliente', () => getDoc(doc(db, 'catalogMeta', 'state')), false);

if ((process.env.IMAGE_STORE ?? 'firebase') === 'firebase') {
  // Almacén privado: conocer la ruta no basta; la app usa URL firmadas del backend
  await expect('leer una imagen sin URL firmada', () => getBytes(ref(storage, imagePath)), false);
  await expect('subir imagen desde el cliente', () => uploadBytes(ref(storage, 'cards/tarjeta-oro/v99.png'), new Uint8Array([1, 2, 3])), false);
  await expect('subir archivo fuera de cards/', () => uploadBytes(ref(storage, 'otro/x.txt'), new Uint8Array([1])), false);
} else {
  // Azure Blob privado: sin identidad ni SAS no se lee, lista ni escribe
  const base = `https://${process.env.AZURE_STORAGE_ACCOUNT}.blob.core.windows.net/${process.env.AZURE_STORAGE_CONTAINER ?? 'card-images'}`;
  const http = async (label, url, init, shouldSucceed) => expect(label, async () => {
    const r = await fetch(url, init);
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { code: `http-${r.status} permission` });
  }, shouldSucceed);
  await http('leer una imagen sin SAS (Azure, anónimo)', `${base}/${imagePath}`, {}, false);
  await http('listar el contenedor (Azure, anónimo)', `${base}?restype=container&comp=list`, {}, false);
  await http('subir imagen (Azure, anónimo)', `${base}/cards/tarjeta-oro/v99.png`,
    { method: 'PUT', headers: { 'x-ms-blob-type': 'BlockBlob' }, body: 'x' }, false);
}

console.log(failures ? `\n${failures} verificación(es) fallaron` : '\nReglas OK');
process.exit(failures ? 1 : 0);
