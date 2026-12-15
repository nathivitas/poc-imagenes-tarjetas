// Simula el portal PowerApps: llama al Backend Canales por HTTP.
//   npm run publish -- <productId> <archivo.png> [--name "Nombre"] [--channels persona,empresas]
//   npm run publish -- <productId> --demo           genera y publica una foto nueva al azar
//   npm run publish -- <productId> --retire | --reactivate
//   npm run publish -- --audit [productId]
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { SAMPLE_CARDS, renderCard, randomDesign } from './cards.js';

const { values: o, positionals: [productId, file] } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' }, channels: { type: 'string' },
    demo: { type: 'boolean' }, retire: { type: 'boolean' }, reactivate: { type: 'boolean' }, audit: { type: 'boolean' },
    user: { type: 'string', default: 'ana.funcional@banco.test' },
    roles: { type: 'string', default: 'CardImages.Publish' },
    url: { type: 'string', default: process.env.BACKEND_URL ?? `http://localhost:${process.env.PORT ?? 3000}` },
  },
});

const headers = process.env.ACCESS_TOKEN
  ? { authorization: `Bearer ${process.env.ACCESS_TOKEN}` }
  : { 'x-dev-user': o.user, 'x-dev-roles': o.roles };

async function call(method, path, body) {
  const t0 = performance.now();
  const res = await fetch(`${o.url}/api${path}`, {
    method, body,
    headers: body && !(body instanceof FormData) ? { ...headers, 'content-type': 'application/json' } : headers,
  });
  const json = await res.json();
  console.log(`${method} ${path} → ${res.status} (${Math.round(performance.now() - t0)} ms)`);
  console.log(JSON.stringify(json, null, 2));
  if (!res.ok) process.exitCode = 1;
}

if (o.audit) {
  await call('GET', `/audit${productId ? `?productId=${productId}` : ''}`);
} else if (!productId) {
  console.error('Uso: npm run publish -- <productId> (<archivo> | --demo | --retire | --reactivate)');
  process.exit(1);
} else if (o.retire || o.reactivate) {
  await call('POST', `/cards/${productId}/${o.retire ? 'retire' : 'reactivate'}`);
} else {
  let buffer;
  if (o.demo) {
    const base = SAMPLE_CARDS.find((c) => c.productId === productId) ?? { name: o.name ?? productId };
    buffer = await renderCard({ name: o.name ?? base.name, design: randomDesign() }, new Date().toLocaleTimeString('es'));
  } else if (file) {
    buffer = await readFile(file);
  } else {
    console.error('Falta el archivo o --demo'); process.exit(1);
  }
  const form = new FormData();
  form.append('image', new Blob([buffer]), file ?? 'demo.png');
  if (o.name) form.append('name', o.name);
  if (o.channels) form.append('channels', o.channels);
  await call('POST', `/cards/${productId}/image`, form);
}
