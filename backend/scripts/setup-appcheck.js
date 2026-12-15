// Activa Firebase App Check para la app web con reCAPTCHA Enterprise. Idempotente; funciona en Windows.
//   npm run setup:appcheck [-- --domain mi-dominio.com --enforce]
// - habilita las APIs de reCAPTCHA Enterprise y App Check
// - crea (o reutiliza) la clave "poc-tarjetas-web" para localhost (+ --domain)
// - registra la clave en App Check para la app web de FIREBASE_WEB_APP_ID
// - Firestore queda en MONITOREO (no bloquea) salvo que se pase --enforce
// - escribe APP_CHECK_SITE_KEY en .env
import { parseArgs } from 'node:util';
import { gcp, sleep, readEnv, updateEnv } from './lib/platform.js';

const { values: o } = parseArgs({
  options: { domain: { type: 'string', multiple: true, default: [] }, enforce: { type: 'boolean', default: false } },
});
const project = readEnv('FIREBASE_PROJECT_ID');
const appId = readEnv('FIREBASE_WEB_APP_ID');
if (!project || !appId) throw new Error('Faltan FIREBASE_PROJECT_ID o FIREBASE_WEB_APP_ID en .env (npm run setup:real)');
const KEY_NAME = 'poc-tarjetas-web';
const domains = ['localhost', ...o.domain];

// 1. APIs
const apis = ['recaptchaenterprise.googleapis.com', 'firebaseappcheck.googleapis.com'];
let op = await gcp('POST', `https://serviceusage.googleapis.com/v1/projects/${project}/services:batchEnable`, { serviceIds: apis });
while (!op.done) { await sleep(3000); op = await gcp('GET', `https://serviceusage.googleapis.com/v1/${op.name}`); }
console.log(`✔ APIs habilitadas: ${apis.join(', ')}`);

// 2. Clave de reCAPTCHA Enterprise (tipo puntuación, invisible para el usuario)
const RC = `https://recaptchaenterprise.googleapis.com/v1/projects/${project}/keys`;
let key;
for (let i = 0; ; i++) {
  try {
    key = (await gcp('GET', RC)).keys?.find((k) => k.displayName === KEY_NAME);
    break;
  } catch (err) {
    if (i >= 10 || err.status !== 403) throw err; // la API recién habilitada tarda en propagarse
    await sleep(6000);
  }
}
if (!key) {
  key = await gcp('POST', RC, { displayName: KEY_NAME, webSettings: { integrationType: 'SCORE', allowedDomains: domains, allowAllDomains: false } });
  console.log('✔ clave reCAPTCHA Enterprise creada');
} else {
  const merged = [...new Set([...(key.webSettings.allowedDomains ?? []), ...domains])];
  key = await gcp('PATCH', `https://recaptchaenterprise.googleapis.com/v1/${key.name}?updateMask=webSettings.allowedDomains`,
    { webSettings: { ...key.webSettings, allowedDomains: merged } });
  console.log('✔ clave reCAPTCHA Enterprise existente');
}
const siteKey = key.name.split('/').pop();
console.log(`  dominios: ${key.webSettings.allowedDomains.join(', ')}`);

// 3. Registrar la clave en App Check para la app web
const AC = `https://firebaseappcheck.googleapis.com/v1/projects/${project}`;
await gcp('PATCH', `${AC}/apps/${appId}/recaptchaEnterpriseConfig?updateMask=siteKey`, { siteKey });
console.log('✔ App Check registrado para la app web (proveedor reCAPTCHA Enterprise)');

// 4. Modo de aplicación en Firestore
const mode = o.enforce ? 'ENFORCED' : 'UNENFORCED';
await gcp('PATCH', `${AC}/services/firestore.googleapis.com?updateMask=enforcementMode`, { enforcementMode: mode });
console.log(`✔ Firestore: ${o.enforce ? 'APLICACIÓN (rechaza solicitudes sin App Check)' : 'MONITOREO (solo mide; no bloquea)'}`);

updateEnv({ APP_CHECK_SITE_KEY: siteKey });
console.log('✔ .env → APP_CHECK_SITE_KEY');
console.log(`\nMétricas: https://console.firebase.google.com/project/${project}/appcheck/products`);
