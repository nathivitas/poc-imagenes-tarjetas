// Pone las imágenes vigentes en el almacenamiento y el esquema de nombres actuales:
// - las mueve de Azure a Firebase (o al revés) si IMAGE_STORE cambió
// - renombra las que tienen nombre adivinable (cards/<id>/vN.ext → vN-<huella>.ext)
// Cada producto migrado sube una versión; la app recibe el cambio en vivo. No borra archivos.
import { listProducts, publishImage } from '../src/catalog.js';
import { imageStore, storeFor } from '../src/imageStore.js';

const actor = { id: 'migration', name: 'migración', source: 'script' };
const hashed = /-[0-9a-f]{32}\.[a-z]+$/;
console.log(`Destino: ${imageStore.provider} (${imageStore.location})`);

for (const p of await listProducts()) {
  const sameStore = (p.imageStore ?? 'firebase') === imageStore.provider;
  if (hashed.test(p.imagePath) && sameStore) {
    console.log(`= ${p.productId.padEnd(22)} ya está en ${imageStore.provider}  ${p.imagePath}`);
    continue;
  }
  // Los almacenes son privados: se lee del almacén de origen con sus credenciales, no por URL
  const { buffer } = await (await storeFor(p.imageStore ?? 'firebase')).download(p.imagePath);
  const r = await publishImage({ productId: p.productId, buffer, actor, force: true });
  console.log(`+ ${p.productId.padEnd(22)} ${p.imageStore ?? '?'}:${p.imagePath}  →  ${imageStore.provider}:${r.product.imagePath}`);
}
process.exit(0);
