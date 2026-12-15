// Migra las imágenes vigentes con nombre adivinable (cards/<id>/vN.ext) a una versión nueva
// con nombre no adivinable (cards/<id>/vN-<huella>.ext). La app recibe el cambio en vivo.
// Los archivos antiguos no se borran (son inmutables por diseño).
import { listProducts, publishImage } from '../src/catalog.js';

const actor = { id: 'migration', name: 'migración-nombres', source: 'script' };
const hashed = /-[0-9a-f]{32}\.[a-z]+$/;

for (const p of await listProducts()) {
  if (hashed.test(p.imagePath)) {
    console.log(`= ${p.productId.padEnd(22)} ya migrado  ${p.imagePath}`);
    continue;
  }
  const res = await fetch(p.imageUrl);
  if (!res.ok) throw new Error(`No se pudo leer ${p.imageUrl}: HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const r = await publishImage({ productId: p.productId, buffer, actor, force: true });
  console.log(`+ ${p.productId.padEnd(22)} ${p.imagePath}  →  ${r.product.imagePath}`);
}
process.exit(0);
