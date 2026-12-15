// Prepara .env para un proyecto Firebase REAL usando la sesión de `npx firebase login`.
//   npm run setup:real -- <projectId>
// - obtiene (o crea) la app web registrada y su config pública
// - escribe .env (la config de emuladores queda en .env.emulators)
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { run } from './lib/platform.js';

const projectId = process.argv[2];
if (!projectId) {
  console.error('Uso: npm run setup:real -- <projectId>\n\nTus proyectos:');
  console.log(run('npx', ['firebase', 'projects:list']));
  process.exit(1);
}

const fb = (...args) => {
  const out = run('npx', ['firebase', ...args, '--project', projectId, '--json']);
  const json = JSON.parse(out.slice(out.indexOf('{')));
  if (json.status !== 'success') throw new Error(json.error ?? out);
  return json.result;
};

let apps = fb('apps:list', 'WEB');
let app = apps.find((a) => a.displayName === 'poc-tarjetas-web') ?? apps[0];
if (!app) {
  console.log('Registrando la app web "poc-tarjetas-web"…');
  app = fb('apps:create', 'WEB', 'poc-tarjetas-web');
}
const sdk = fb('apps:sdkconfig', 'WEB', app.appId);
const cfg = sdk.sdkConfig ?? sdk;
console.log(`App web: ${app.displayName ?? app.appId}`);

const keyFile = ['service-account.json'].find(existsSync);
const old = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
const keep = (k, d) => old.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] ?? d;

writeFileSync('.env', `# Proyecto Firebase REAL (generado por setup:real). Emuladores: .env.emulators
FIREBASE_PROJECT_ID=${projectId}
STORAGE_BUCKET=${cfg.storageBucket || `${projectId}.firebasestorage.app`}

# Credenciales del backend (Admin SDK): clave de cuenta de servicio, fuera de git
GOOGLE_APPLICATION_CREDENTIALS=${keep('GOOGLE_APPLICATION_CREDENTIALS', './service-account.json')}

# Config pública del SDK web (no es secreta)
FIREBASE_WEB_API_KEY=${cfg.apiKey}
FIREBASE_WEB_APP_ID=${cfg.appId}
FIREBASE_AUTH_DOMAIN=${cfg.authDomain}
FIREBASE_MESSAGING_SENDER_ID=${cfg.messagingSenderId}
APP_CHECK_SITE_KEY=${keep('APP_CHECK_SITE_KEY', '')}

PORT=${keep('PORT', '3000')}
AUTH_MODE=${keep('AUTH_MODE', 'dev')}
ENTRA_TENANT_ID=${keep('ENTRA_TENANT_ID', '')}
ENTRA_AUDIENCE=${keep('ENTRA_AUDIENCE', '')}
ENTRA_CLIENT_ID=${keep('ENTRA_CLIENT_ID', '')}
ENTRA_PUBLISH_ROLE=${keep('ENTRA_PUBLISH_ROLE', 'CardImages.Publish')}

# Imágenes: firebase (Cloud Storage, requiere Blaze) | azure (Blob Storage)
IMAGE_STORE=${keep('IMAGE_STORE', 'azure')}
AZURE_STORAGE_ACCOUNT=${keep('AZURE_STORAGE_ACCOUNT', '')}
AZURE_STORAGE_CONTAINER=${keep('AZURE_STORAGE_CONTAINER', 'card-images')}
IMAGE_PUBLIC_BASE_URL=${keep('IMAGE_PUBLIC_BASE_URL', '')}

MAX_IMAGE_BYTES=512000
MIN_IMAGE_WIDTH=600
MAX_IMAGE_WIDTH=2400
CARD_ASPECT_RATIO=1.586
CARD_ASPECT_TOLERANCE=0.05

# Señal de versión del catálogo en Remote Config (tiempo real)
REMOTE_CONFIG_ENABLED=${keep('REMOTE_CONFIG_ENABLED', 'true')}
`);
console.log('✔ .env escrito');
if (!keyFile) {
  console.log(`\nFalta la clave del backend: Consola → Configuración del proyecto → Cuentas de servicio →
"Generar nueva clave privada" y guárdala como ./service-account.json`);
}
