// Crea los 3 productos de prueba con su imagen v1, usando el mismo servicio que el backend.
import { mkdir, writeFile } from 'node:fs/promises';
import { SAMPLE_CARDS, renderCard } from './cards.js';
import { publishImage } from '../src/catalog.js';

const actor = { id: 'seed', name: 'seed-script', source: 'script' };
const outDir = new URL('../sample-images/', import.meta.url);
await mkdir(outDir, { recursive: true });

for (const card of SAMPLE_CARDS) {
  const buffer = await renderCard(card, 'v1');
  await writeFile(new URL(`${card.productId}.png`, outDir), buffer);
  const r = await publishImage({ ...card, buffer, actor });
  const p = r.product;
  console.log(`${r.unchanged ? '=' : '+'} ${p.productId.padEnd(22)} v${p.imageVersion}  ${(buffer.length / 1024).toFixed(1)} KB  [${p.channels}]`);
}
process.exit(0);
