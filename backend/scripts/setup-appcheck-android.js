// App Check para la app Flutter en Android, con el proveedor de depuración (emuladores y pruebas).
// Idempotente; funciona en Windows. Usa la sesión de `npx firebase login`.
//   npm run setup:appcheck:android
// - registra la app de Android (paquete com.poc.tarjetas.tarjetas_app) en el proyecto de Firebase
// - genera un token de depuración y lo registra en App Check para esa app
// - escribe FIREBASE_ANDROID_APP_ID y APP_CHECK_ANDROID_DEBUG_TOKEN en .env (fuera de git);
//   `npm run mobile:config` los copia a mobile/config.json
//
// El token de depuración deja pasar App Check a quien lo tenga: no se sube a git ni se comparte.
// Se revoca en la consola de Firebase → App Check → Apps → (app de Android) → Administrar tokens de depuración.
// En una versión de producción (release) la app usa Play Integrity, no este token.
import { randomUUID } from 'node:crypto';
import { gcp, sleep, readEnv, updateEnv } from './lib/platform.js';

const PACKAGE = 'com.poc.tarjetas.tarjetas_app';
const DISPLAY = 'Tarjetas (Android)';
const TOKEN_NAME = 'emulador y pruebas (PoC)';
const project = readEnv('FIREBASE_PROJECT_ID');
if (!project) throw new Error('Falta FIREBASE_PROJECT_ID en .env (npm run setup:real)');

// 1. App de Android en Firebase
const FB = `https://firebase.googleapis.com/v1beta1/projects/${project}`;
let app = (await gcp('GET', `${FB}/androidApps`)).apps?.find((a) => a.packageName === PACKAGE);
if (!app) {
  let op = await gcp('POST', `${FB}/androidApps`, { packageName: PACKAGE, displayName: DISPLAY });
  while (!op.done) { await sleep(2000); op = await gcp('GET', `https://firebase.googleapis.com/v1beta1/${op.name}`); }
  app = op.response;
  console.log(`✔ app de Android registrada (${PACKAGE})`);
} else {
  console.log(`✔ app de Android existente (${PACKAGE})`);
}
const appId = app.appId;

// 2. Token de depuración registrado en App Check
const AC = `https://firebaseappcheck.googleapis.com/v1/projects/${project}/apps/${appId}/debugTokens`;
let token = readEnv('APP_CHECK_ANDROID_DEBUG_TOKEN');
const existing = (await gcp('GET', AC)).debugTokens ?? [];
if (!token || !existing.some((t) => t.displayName === TOKEN_NAME)) {
  // Si el de .env no está registrado (o no hay), se crea uno nuevo y se reemplaza el viejo
  for (const t of existing.filter((t) => t.displayName === TOKEN_NAME)) await gcp('DELETE', `https://firebaseappcheck.googleapis.com/v1/${t.name}`);
  token = randomUUID().toUpperCase();
  await gcp('POST', AC, { displayName: TOKEN_NAME, token });
  console.log('✔ token de depuración creado y registrado en App Check');
} else {
  console.log('✔ token de depuración ya registrado en App Check');
}

updateEnv({ FIREBASE_ANDROID_APP_ID: appId, APP_CHECK_ANDROID_DEBUG_TOKEN: token });
console.log(`✔ .env → FIREBASE_ANDROID_APP_ID, APP_CHECK_ANDROID_DEBUG_TOKEN (${token.slice(0, 4)}…, no se muestra completo)`);
console.log('\nSiguiente: npm run mobile:config -- --backend <url> y volver a compilar la app.');
