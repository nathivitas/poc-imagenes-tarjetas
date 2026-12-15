// Publica el Backend Canales (con la app web y el portal) en Azure Container Apps.
// Requiere `az login` (paso 4 del README). Idempotente; funciona en Windows. No necesita Docker local.
//   npm run deploy:aca [-- --group rg-poc-tarjetas --region eastus2 --name poc-tarjetas --min-replicas 0]
//   npm run deploy:aca -- --sync-env      vuelve a copiar .env a las variables del Container App
//   npm run deploy:aca -- --name poc-tarjetas-azure --set IMAGE_STORE=azure --set CATALOG_PREFIX=azure_
//       --set CLAVE=VALOR (repetible): cambia una variable de .env solo para este Container App
//       --image <imagen>: reutiliza una imagen ya compilada (no compila)
//
// Registro, Log Analytics, entorno e identidad son compartidos (sufijo poc-tarjetas);
// cada --name es un Container App distinto con su propia URL.
// Primera vez: crea Container Registry, Log Analytics, entorno de Container Apps, una identidad
// administrada y el Container App, con cada variable de .env como variable de entorno del contenedor
// y service-account.json como secreto (FIREBASE_SERVICE_ACCOUNT_JSON).
// Siguientes veces: compila la imagen nueva y cambia solo la imagen; las variables que hayas cambiado
// en Azure se conservan (salvo con --sync-env).
import { execSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { run, arm, sleep, readEnv, updateEnv } from './lib/platform.js';

const { values: o } = parseArgs({
  options: {
    group: { type: 'string', default: 'rg-poc-tarjetas' },
    region: { type: 'string' },
    name: { type: 'string', default: 'poc-tarjetas' },
    subscription: { type: 'string' },
    'min-replicas': { type: 'string', default: '0' },
    'sync-env': { type: 'boolean', default: false },
    set: { type: 'string', multiple: true, default: [] },
    image: { type: 'string' },
  },
});

const isWin = process.platform === 'win32';
const tags = { proyecto: 'poc-tarjetas' };
const ROLES = {
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d',
  blobContributor: 'ba92f5b4-2d11-453d-a403-e96b0029c9fe',
};
// Variables de .env que no van al contenedor
const SKIP_ENV = new Set(['PORT', 'GOOGLE_APPLICATION_CREDENTIALS', 'FIREBASE_SERVICE_ACCOUNT_JSON',
  'FIRESTORE_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST',
  // Solo para la app de Android en pruebas: el backend no los usa y el token de depuración no debe salir del equipo
  'FIREBASE_ANDROID_APP_ID', 'APP_CHECK_ANDROID_DEBUG_TOKEN']);
const SECRET = 'firebase-service-account';
const SHARED = 'poc-tarjetas'; // sufijo de los recursos compartidos
const overrides = Object.fromEntries(o.set.map((kv) => {
  const i = kv.indexOf('=');
  if (i < 1) throw new Error(`--set espera CLAVE=VALOR, no "${kv}"`);
  return [kv.slice(0, i), kv.slice(i + 1)];
}));

const sub = o.subscription ?? run('az', ['account', 'show', '-o', 'json'], { json: true }).id;
const S = `/subscriptions/${sub}`;
const G = `${S}/resourceGroups/${o.group}`;
const v = (api) => `?api-version=${api}`;

const group = (await arm('GET', `${G}${v('2021-04-01')}`).catch((e) => { if (e.status === 404) return null; throw e; }))?.data;
const region = o.region ?? group?.location ?? 'eastus2';
if (!group) await arm('PUT', `${G}${v('2021-04-01')}`, { location: region, tags });
console.log(`Suscripción ${sub} · grupo ${o.group} (${region})`);

const get = async (path, api) => {
  try { return (await arm('GET', `${path}${v(api)}`)).data; } catch (e) { if (e.status === 404) return null; throw e; }
};
async function waitReady(path, api, label) {
  process.stdout.write(`  esperando ${label}`);
  for (;;) {
    const state = (await get(path, api))?.properties?.provisioningState;
    if (/^succeeded$/i.test(state)) break;
    if (/^(failed|canceled)$/i.test(state)) throw new Error(`${label}: ${state}`);
    process.stdout.write('.');
    await sleep(5000);
  }
  console.log();
}

for (const ns of ['Microsoft.App', 'Microsoft.ContainerRegistry', 'Microsoft.OperationalInsights', 'Microsoft.ManagedIdentity']) {
  const p = `${S}/providers/${ns}`;
  if ((await arm('GET', `${p}${v('2021-04-01')}`)).data.registrationState === 'Registered') continue;
  await arm('POST', `${p}/register${v('2021-04-01')}`);
  while ((await arm('GET', `${p}${v('2021-04-01')}`)).data.registrationState !== 'Registered') await sleep(5000);
}

// ---------- Container Registry ----------
let acr = readEnv('ACA_REGISTRY');
if (!acr || !(await get(`${G}/providers/Microsoft.ContainerRegistry/registries/${acr}`, '2023-07-01'))) {
  if (!acr) {
    do acr = `acrtarjetas${randomBytes(4).toString('hex')}`;
    while (!(await arm('POST', `${S}/providers/Microsoft.ContainerRegistry/checkNameAvailability${v('2023-07-01')}`,
      { name: acr, type: 'Microsoft.ContainerRegistry/registries' })).data.nameAvailable);
  }
  await arm('PUT', `${G}/providers/Microsoft.ContainerRegistry/registries/${acr}${v('2023-07-01')}`,
    { location: region, sku: { name: 'Basic' }, tags, properties: { adminUserEnabled: false } });
  await waitReady(`${G}/providers/Microsoft.ContainerRegistry/registries/${acr}`, '2023-07-01', 'el registro');
  updateEnv({ ACA_REGISTRY: acr });
}
const acrId = `${G}/providers/Microsoft.ContainerRegistry/registries/${acr}`;
console.log(`✔ Container Registry ${acr}`);

// ---------- Identidad administrada: descarga la imagen y escribe en Blob Storage ----------
const idPath = `${G}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-${SHARED}`;
const identity = (await arm('PUT', `${idPath}${v('2023-01-31')}`, { location: region, tags })).data;
console.log(`✔ identidad administrada id-${SHARED}`);

async function grant(scope, role, label) {
  const existing = (await arm('GET', `${scope}/providers/Microsoft.Authorization/roleAssignments${v('2022-04-01')}&$filter=${encodeURIComponent(`principalId eq '${identity.properties.principalId}'`)}`)).data.value;
  if (existing.some((a) => a.properties.roleDefinitionId.endsWith(role))) return console.log(`✔ rol ${label}`);
  // Una identidad recién creada tarda en propagarse: se reintenta
  for (let i = 0; ; i++) {
    try {
      await arm('PUT', `${scope}/providers/Microsoft.Authorization/roleAssignments/${randomUUID()}${v('2022-04-01')}`, {
        properties: { roleDefinitionId: `${S}/providers/Microsoft.Authorization/roleDefinitions/${role}`,
          principalId: identity.properties.principalId, principalType: 'ServicePrincipal' },
      });
      break;
    } catch (e) {
      if (e.code === 'RoleAssignmentExists') break;
      if (e.code !== 'PrincipalNotFound' || i > 24) throw e;
      await sleep(5000);
    }
  }
  console.log(`✔ rol ${label}`);
}
await grant(acrId, ROLES.acrPull, 'AcrPull en el registro');
const storage = readEnv('AZURE_STORAGE_ACCOUNT');
if (storage) {
  const st = `${G}/providers/Microsoft.Storage/storageAccounts/${storage}`;
  if (await get(st, '2023-05-01')) await grant(st, ROLES.blobContributor, `Storage Blob Data Contributor en ${storage}`);
  else console.log(`! la cuenta ${storage} no está en ${o.group}: asigna el rol a id-${SHARED} a mano si usas IMAGE_STORE=azure`);
}

// ---------- Imagen: se compila en Azure (az acr build) ----------
const sha = (() => { try { return run('git', ['rev-parse', '--short', 'HEAD']); } catch { return 'local'; } })();
const image = o.image ?? `${acr}.azurecr.io/${SHARED}:${sha}-${Date.now().toString(36)}`;
if (!o.image) {
  console.log(`\nCompilando ${image} en Azure Container Registry…`);
  execSync(['az', 'acr', 'build', '--subscription', sub, '--registry', acr, '--image', image.split('/')[1], '.'].join(' '),
    { stdio: 'inherit', shell: isWin ? 'cmd.exe' : '/bin/sh', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
}
console.log(`✔ imagen ${image}`);

// ---------- Entorno de Container Apps (con Log Analytics) ----------
const envPath = `${G}/providers/Microsoft.App/managedEnvironments/cae-${SHARED}`;
if (!(await get(envPath, '2024-03-01'))) {
  const wsPath = `${G}/providers/Microsoft.OperationalInsights/workspaces/log-${SHARED}`;
  await arm('PUT', `${wsPath}${v('2022-10-01')}`, { location: region, tags, properties: { sku: { name: 'PerGB2018' }, retentionInDays: 30 } });
  await waitReady(wsPath, '2022-10-01', 'Log Analytics');
  const ws = await get(wsPath, '2022-10-01');
  const { primarySharedKey } = (await arm('POST', `${wsPath}/sharedKeys${v('2020-08-01')}`)).data;
  await arm('PUT', `${envPath}${v('2024-03-01')}`, {
    location: region, tags,
    properties: { appLogsConfiguration: { destination: 'log-analytics',
      logAnalyticsConfiguration: { customerId: ws.properties.customerId, sharedKey: primarySharedKey } } },
  });
  await waitReady(envPath, '2024-03-01', 'el entorno de Container Apps');
}
console.log(`✔ entorno cae-${SHARED}`);

// ---------- Variables de entorno desde .env ----------
function envFromDotenv() {
  const vars = [];
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || SKIP_ENV.has(m[1]) || m[1].startsWith('ACA_')) continue;
    const value = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    if (value !== '' && !(m[1] in overrides)) vars.push({ name: m[1], value });
  }
  for (const [name, value] of Object.entries(overrides)) if (value !== '') vars.push({ name, value });
  return vars;
}
function serviceAccountJson() {
  const file = readEnv('GOOGLE_APPLICATION_CREDENTIALS') || './service-account.json';
  if (!existsSync(file)) throw new Error(`No encuentro ${file}: hace falta para que el contenedor escriba en Firestore`);
  return JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))); // compacto, en una línea
}

// ---------- Container App ----------
const appPath = `${G}/providers/Microsoft.App/containerApps/${o.name}`;
const current = await get(appPath, '2024-03-01');
if (!current || o['sync-env']) {
  const env = [
    ...envFromDotenv(),
    { name: 'PORT', value: '3000' },
    { name: 'FIREBASE_SERVICE_ACCOUNT_JSON', secretRef: SECRET },
    { name: 'AZURE_CLIENT_ID', value: identity.properties.clientId }, // DefaultAzureCredential → esta identidad
  ];
  await arm('PUT', `${appPath}${v('2024-03-01')}`, {
    location: region, tags,
    identity: { type: 'UserAssigned', userAssignedIdentities: { [idPath]: {} } },
    properties: {
      managedEnvironmentId: envPath,
      configuration: {
        activeRevisionsMode: 'Single',
        ingress: { external: true, targetPort: 3000, transport: 'auto', allowInsecure: false },
        registries: [{ server: `${acr}.azurecr.io`, identity: idPath }],
        secrets: [{ name: SECRET, value: serviceAccountJson() }],
      },
      template: {
        containers: [{ name: 'web', image, resources: { cpu: 0.5, memory: '1Gi' }, env }],
        scale: { minReplicas: Number(o['min-replicas']), maxReplicas: 2 },
      },
    },
  });
  console.log(`✔ Container App ${o.name} ${current ? 'actualizado con las variables de .env' : 'creado'} (${env.length} variables)`);
} else {
  // Solo cambia la imagen: conserva las variables y secretos configurados en Azure
  const template = current.properties.template;
  template.containers[0].image = image;
  // --set también aplica en una actualización (sin tocar las demás variables)
  const env = template.containers[0].env ?? [];
  for (const [name, value] of Object.entries(overrides)) {
    const e = env.find((x) => x.name === name);
    if (e) { e.value = value; delete e.secretRef; } else env.push({ name, value });
  }
  template.containers[0].env = env;
  await arm('PATCH', `${appPath}${v('2024-03-01')}`, { properties: { template } });
  const n = Object.keys(overrides).length;
  console.log(`✔ Container App ${o.name}: imagen nueva (${n ? `${n} variables de --set aplicadas; ` : ''}las demás variables de Azure, sin cambios)`);
}
await waitReady(appPath, '2024-03-01', 'la nueva revisión');
const fqdn = (await get(appPath, '2024-03-01')).properties.configuration.ingress.fqdn;
const url = `https://${fqdn}`;

process.stdout.write('  esperando respuesta');
for (let i = 0; i < 36; i++) {
  const ok = await fetch(`${url}/firebase-config.js`).then((r) => r.ok).catch(() => false);
  if (ok) break;
  process.stdout.write('.');
  await sleep(5000);
}
console.log(`\n✔ ${url} responde`);

// ---------- Inicio de sesión (Entra ID) y App Check para el dominio nuevo ----------
for (const [label, script, args] of [
  ['Entra ID: URL de redirección', 'setup-entra.js', ['--url', url]],
  ['App Check: dominio permitido', 'setup-appcheck.js', ['--domain', fqdn]],
]) {
  try {
    execSync(['node', `backend/scripts/${script}`, ...args].join(' '), { stdio: 'inherit', shell: isWin ? 'cmd.exe' : '/bin/sh' });
  } catch {
    console.log(`! ${label} falló. Repite a mano: node backend/scripts/${script} ${args.join(' ')}`);
  }
}

console.log(`
Listo:
  App web: ${url}/
  Portal:  ${url}/admin.html

Cambiar una variable (crea una revisión nueva en segundos):
  az containerapp update -g ${o.group} -n ${o.name} --set-env-vars IMAGE_STORE=azure
  o en el portal de Azure: Container App ${o.name} → Contenedores → Variables de entorno`);
