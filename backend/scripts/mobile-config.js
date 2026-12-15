// Genera mobile/config.json (fuera de git) con la config pública de Firebase tomada de .env.
// La app Flutter la recibe con:  flutter run --dart-define-from-file=config.json
import { writeFileSync } from 'node:fs';
import { readEnv } from './lib/platform.js';

const keys = [
  'FIREBASE_PROJECT_ID', 'STORAGE_BUCKET', 'FIREBASE_WEB_API_KEY', 'FIREBASE_WEB_APP_ID',
  'FIREBASE_AUTH_DOMAIN', 'FIREBASE_MESSAGING_SENDER_ID', 'APP_CHECK_SITE_KEY',
];
const cfg = Object.fromEntries(keys.map((k) => [k, readEnv(k)]));
// Android con App Check (npm run setup:appcheck:android): id de la app de Android y token de depuración
for (const k of ['FIREBASE_ANDROID_APP_ID', 'APP_CHECK_ANDROID_DEBUG_TOKEN']) if (readEnv(k)) cfg[k] = readEnv(k);
// Backend que entrega las URL firmadas y catálogo que escucha la app
//   npm run mobile:config -- --backend https://poc-tarjetas-azure….azurecontainerapps.io --prefix azure_
const arg = (n) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
cfg.BACKEND_URL = (arg('--backend') ?? `http://localhost:${readEnv('PORT') || 3000}`).replace(/\/+$/, '');
// Qué escucha la app (CATALOG_MODE): un documento con el catálogo o la colección de productos
const prefix = arg('--prefix') ?? readEnv('CATALOG_PREFIX');
cfg.CATALOG_MODE = arg('--mode') ?? (readEnv('CATALOG_MODE') || 'document');
cfg.CATALOG_DOC = `${prefix}catalogView/current`;
cfg.CATALOG_COLLECTION = `${prefix}cardProducts`;
const missing = keys.filter((k) => !cfg[k] && k !== 'APP_CHECK_SITE_KEY');
if (missing.length) throw new Error(`Faltan en .env: ${missing.join(', ')}`);
writeFileSync('mobile/config.json', `${JSON.stringify(cfg, null, 2)}\n`);
console.log('✔ mobile/config.json generado desde .env');
