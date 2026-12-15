// Elimina todo lo de Azure de la PoC (requiere `az login` y `npx firebase login`). Funciona en Windows.
//   npm run teardown:azure                 pide confirmación escribiendo el nombre del grupo
//   npm run teardown:azure -- --yes        sin confirmación (para automatizar)
//   npm run teardown:azure -- --group rg-poc-tarjetas --subscription <id>
// Borra el grupo de recursos completo: Container Apps, entorno, registro, identidad, Log Analytics y la
// cuenta de almacenamiento con sus imágenes. Además:
// - quita de Entra ID las URL de redirección de las apps borradas (las de localhost se conservan)
// - quita de la clave de App Check (reCAPTCHA) los dominios de las apps borradas
// - vacía AZURE_STORAGE_ACCOUNT y ACA_REGISTRY en .env, para que la reconstrucción cree nombres nuevos
// No toca Firebase (Firestore, Cloud Storage, Remote Config) ni el registro de la app en Entra ID.
// Para volver a crear todo: npm run rebuild:azure
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { run, arm, graph, gcp, sleep, readEnv, updateEnv } from './lib/platform.js';

const { values: o } = parseArgs({
  options: {
    group: { type: 'string', default: 'rg-poc-tarjetas' },
    subscription: { type: 'string' },
    yes: { type: 'boolean', default: false },
  },
});
const ENTRA_APP = 'poc-tarjetas-portal';
const RECAPTCHA_KEY = 'poc-tarjetas-web';

const sub = o.subscription ?? run('az', ['account', 'show', '-o', 'json'], { json: true }).id;
const G = `/subscriptions/${sub}/resourceGroups/${o.group}`;
const get = async (path) => {
  try { return (await arm('GET', path)).data; } catch (e) { if (e.status === 404) return null; throw e; }
};

const group = await get(`${G}?api-version=2021-04-01`);
if (!group) {
  console.log(`El grupo ${o.group} no existe en la suscripción ${sub}: no hay nada que borrar en Azure.`);
} else {
  // Inventario antes de borrar
  const resources = (await arm('GET', `${G}/resources?api-version=2021-04-01`)).data.value;
  console.log(`Suscripción ${sub} · grupo ${o.group} (${group.location})\nSe borrarán ${resources.length} recursos:`);
  for (const r of resources) console.log(`  - ${r.name}  (${r.type})`);

  if (!o.yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`\nEsto no se puede deshacer. Escribe el nombre del grupo (${o.group}) para confirmar: `);
    rl.close();
    if (answer.trim() !== o.group) {
      console.log('Cancelado: no se borró nada.');
      process.exit(1);
    }
  }

  // Dominios de las apps (el dominio del entorno cubre también apps borradas antes)
  const domains = new Set();
  const envs = (await arm('GET', `${G}/providers/Microsoft.App/managedEnvironments?api-version=2024-03-01`)).data.value;
  for (const e of envs) if (e.properties?.defaultDomain) domains.add(e.properties.defaultDomain);
  const apps = (await arm('GET', `${G}/providers/Microsoft.App/containerApps?api-version=2024-03-01`)).data.value;
  const fqdns = apps.map((a) => a.properties?.configuration?.ingress?.fqdn).filter(Boolean);
  const belongs = (host) => fqdns.includes(host) || [...domains].some((d) => host.endsWith(`.${d}`));

  // 1. Entra ID: URL de redirección
  try {
    const app = (await graph('GET', `/applications?$filter=${encodeURIComponent(`displayName eq '${ENTRA_APP}'`)}`)).value[0];
    if (app) {
      const uris = app.spa?.redirectUris ?? [];
      const keep = uris.filter((u) => !belongs(new URL(u).hostname));
      if (keep.length !== uris.length) await graph('PATCH', `/applications/${app.id}`, { spa: { redirectUris: keep } });
      console.log(`✔ Entra ID: ${uris.length - keep.length} URL de redirección quitadas (quedan ${keep.length})`);
    }
  } catch (e) {
    console.log(`! Entra ID: no se pudieron quitar las URL de redirección (${e.message}). Sigue sin riesgo.`);
  }

  // 2. App Check: dominios de la clave reCAPTCHA Enterprise
  const project = readEnv('FIREBASE_PROJECT_ID');
  if (project) {
    try {
      const key = (await gcp('GET', `https://recaptchaenterprise.googleapis.com/v1/projects/${project}/keys`)).keys
        ?.find((k) => k.displayName === RECAPTCHA_KEY);
      if (key) {
        const all = key.webSettings.allowedDomains ?? [];
        const keep = all.filter((d) => !belongs(d));
        if (keep.length !== all.length) {
          await gcp('PATCH', `https://recaptchaenterprise.googleapis.com/v1/${key.name}?updateMask=webSettings.allowedDomains`,
            { webSettings: { ...key.webSettings, allowedDomains: keep } });
        }
        console.log(`✔ App Check: ${all.length - keep.length} dominios quitados (quedan: ${keep.join(', ')})`);
      }
    } catch (e) {
      console.log(`! App Check: no se pudieron quitar los dominios (${e.message}). Sigue sin riesgo.`);
    }
  }

  // 3. Grupo de recursos completo
  await arm('DELETE', `${G}?api-version=2021-04-01`);
  process.stdout.write(`  borrando el grupo ${o.group} (tarda unos minutos)`);
  const started = Date.now();
  while (await get(`${G}?api-version=2021-04-01`)) {
    process.stdout.write('.');
    await sleep(10000);
  }
  console.log(`\n✔ grupo ${o.group} borrado en ${Math.round((Date.now() - started) / 1000)} s`);
}

// 4. .env: nombres nuevos en la próxima creación
updateEnv({ AZURE_STORAGE_ACCOUNT: '', ACA_REGISTRY: '' });
console.log('✔ .env: AZURE_STORAGE_ACCOUNT y ACA_REGISTRY vaciados');
if (readEnv('IMAGE_STORE') === 'azure') {
  console.log('! IMAGE_STORE=azure en .env: el backend local no tendrá almacén hasta reconstruir (o usa IMAGE_STORE=firebase).');
}
console.log('\nFirebase no se tocó. El catálogo azure_cardProducts queda apuntando a imágenes borradas: npm run rebuild:azure lo vuelve a sembrar.');
