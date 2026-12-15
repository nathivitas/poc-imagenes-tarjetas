// Permite que las apps web (incluida Flutter web) lean las imágenes desde el navegador (CORS).
// Solo GET/HEAD: no da más acceso del que ya existe (las imágenes ya se leen por URL);
// solo deja que el JavaScript de una página las cargue. Idempotente; funciona en Windows.
//   npm run setup:cors [-- --origin https://canales.banco.com]   (por defecto: cualquier origen)
import { parseArgs } from 'node:util';
import { gcp, arm, run, readEnv } from './lib/platform.js';

const { values: o } = parseArgs({ options: { origin: { type: 'string', multiple: true, default: [] } } });
const origins = o.origin.length ? o.origin : ['*'];
const methods = ['GET', 'HEAD'];
const maxAge = 3600;

// Firebase Storage (bucket de Cloud Storage)
const bucket = readEnv('STORAGE_BUCKET');
if (bucket) {
  try {
    await gcp('PATCH', `https://storage.googleapis.com/storage/v1/b/${bucket}?fields=cors`, {
      cors: [{ origin: origins, method: methods, responseHeader: ['Content-Type', 'Cache-Control'], maxAgeSeconds: maxAge }],
    });
    console.log(`✔ CORS en Firebase Storage (${bucket}): ${origins.join(', ')}`);
  } catch (err) {
    console.log(`– Firebase Storage: ${err.status === 404 ? 'el bucket no existe (¿Storage activado?)' : err.message}`);
  }
}

// Azure Blob Storage (propiedades del servicio de blobs)
const account = readEnv('AZURE_STORAGE_ACCOUNT');
if (account) {
  const sub = run('az', ['account', 'show', '-o', 'json'], { json: true }).id;
  const group = 'rg-poc-tarjetas';
  await arm('PUT', `/subscriptions/${sub}/resourceGroups/${group}/providers/Microsoft.Storage/storageAccounts/${account}/blobServices/default?api-version=2023-05-01`, {
    properties: {
      cors: { corsRules: [{ allowedOrigins: origins, allowedMethods: methods, allowedHeaders: ['*'], exposedHeaders: ['*'], maxAgeInSeconds: maxAge }] },
    },
  });
  console.log(`✔ CORS en Azure Blob (${account}): ${origins.join(', ')}`);
}
