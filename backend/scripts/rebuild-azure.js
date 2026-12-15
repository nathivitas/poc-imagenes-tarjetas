// Crea desde cero todo lo de Azure de la PoC, en orden (requiere `az login` y `npx firebase login`).
// Funciona en Windows: las variables de cada paso se pasan desde Node, sin sintaxis de la consola.
//   npm run rebuild:azure [-- --group rg-poc-tarjetas --region eastus2]
// Pasos (cada uno es idempotente; si uno falla, se puede volver a ejecutar todo):
//   1. setup:azure      grupo, cuenta de almacenamiento privada, contenedor y rol para tu usuario
//   2. setup:cors       CORS en los dos almacenes
//   3. deploy:aca       poc-tarjetas-firebase  (imágenes en Firebase, catálogo cardProducts)
//   4. deploy:aca       poc-tarjetas-azure     (imágenes en Azure,    catálogo azure_cardProducts)
//   5. seed --force     vuelve a subir las imágenes del catálogo de Azure al almacén nuevo
//   6. verificación     las dos apps responden y el enlace directo a una imagen de Azure se rechaza
// Requisitos: .env y service-account.json en la carpeta del proyecto (no están en el repositorio).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { arm, run, sleep, readEnv } from './lib/platform.js';

const { values: o } = parseArgs({
  options: {
    group: { type: 'string', default: 'rg-poc-tarjetas' },
    region: { type: 'string', default: 'eastus2' },
  },
});
for (const f of ['.env', readEnv('GOOGLE_APPLICATION_CREDENTIALS') || './service-account.json']) {
  if (!existsSync(f)) throw new Error(`Falta ${f} en la carpeta del proyecto (ver README, paso 3).`);
}

const started = Date.now();
function step(title, script, args = []) {
  console.log(`\n━━ ${title} ━━`);
  const r = spawnSync(process.execPath, [`backend/scripts/${script}`, ...args], { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\n✘ Falló: ${title}. Corrige y vuelve a ejecutar npm run rebuild:azure (los pasos ya hechos se reutilizan).`);
    process.exit(r.status ?? 1);
  }
}

const groupArgs = ['--group', o.group];
step('1/6 Almacenamiento de imágenes en Azure', 'setup-azure.js', [...groupArgs, '--region', o.region]);
step('2/6 CORS en los almacenes', 'setup-cors.js');
step('3/6 Container App con imágenes en Firebase', 'deploy-aca.js',
  [...groupArgs, '--region', o.region, '--name', 'poc-tarjetas-firebase', '--set', 'IMAGE_STORE=firebase', '--set', 'CATALOG_PREFIX=']);
step('4/6 Container App con imágenes en Azure', 'deploy-aca.js',
  [...groupArgs, '--region', o.region, '--name', 'poc-tarjetas-azure', '--set', 'IMAGE_STORE=azure', '--set', 'CATALOG_PREFIX=azure_']);

// El rol de datos de tu usuario sobre la cuenta nueva tarda en propagarse: se reintenta la siembra.
console.log('\n━━ 5/6 Imágenes del catálogo de Azure ━━');
for (let i = 1; ; i++) {
  const r = spawnSync(process.execPath, ['--env-file=.env', 'backend/scripts/seed.js', '--force'], {
    stdio: 'inherit', env: { ...process.env, IMAGE_STORE: 'azure', CATALOG_PREFIX: 'azure_' },
  });
  if (r.status === 0) break;
  if (i >= 12) { console.error('✘ No se pudo sembrar el catálogo de Azure. Reintenta: npm run rebuild:azure'); process.exit(1); }
  console.log(`  el rol de almacenamiento aún se está propagando; reintento ${i}/11 en 30 s…`);
  await sleep(30000);
}

console.log('\n━━ 6/6 Verificación ━━');
const sub = run('az', ['account', 'show', '-o', 'json'], { json: true }).id;
const G = `/subscriptions/${sub}/resourceGroups/${o.group}`;
let failed = 0;
const check = (ok, text) => { console.log(`${ok ? '✔' : '✘'} ${text}`); if (!ok) failed++; };
for (const name of ['poc-tarjetas-firebase', 'poc-tarjetas-azure']) {
  const app = (await arm('GET', `${G}/providers/Microsoft.App/containerApps/${name}?api-version=2024-03-01`)).data;
  const url = `https://${app.properties.configuration.ingress.fqdn}`;
  const cfg = await fetch(`${url}/firebase-config.js`).then((r) => (r.ok ? r.text() : '')).catch(() => '');
  const store = cfg.match(/imageStore\W+(\w+)/)?.[1];
  check(cfg && store === name.split('-').pop(), `${name} responde con imágenes en ${store ?? '?'}: ${url}`);
  const noToken = await fetch(`${url}/images/url?productId=tarjeta-oro`).then((r) => r.status).catch(() => 0);
  check(noToken === 401, `${name}: pedir URL de imagen sin App Check → ${noToken} (se espera 401)`);
  if (name.endsWith('azure')) {
    // Token de prueba de Entra ID con Azure CLI (preautorizado en setup:entra), como test:e2e
    const token = run('az', ['account', 'get-access-token', '--scope', `api://${readEnv('ENTRA_CLIENT_ID')}/access_as_user`,
      '--query', 'accessToken', '-o', 'tsv']);
    const cards = await fetch(`${url}/api/cards`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()).catch(() => null);
    const p = cards?.items?.find((x) => x.imagePath && x.imageStore === 'azure');
    if (p) {
      const direct = `https://${readEnv('AZURE_STORAGE_ACCOUNT')}.blob.core.windows.net/${readEnv('AZURE_STORAGE_CONTAINER')}/${p.imagePath}`;
      const st = await fetch(direct).then((r) => r.status).catch(() => 0);
      check(st >= 400, `enlace directo a ${p.imagePath} → ${st} (se espera rechazo)`);
      const thumb = await fetch(`${url}/api/cards/${p.productId}/image`, { headers: { authorization: `Bearer ${token}` } })
        .then((r) => r.status).catch(() => 0);
      check(thumb === 200, `miniatura del portal de ${p.productId} con sesión → ${thumb}`);
    } else {
      check(false, 'el catálogo de Azure no devolvió productos');
    }
  }
}
const mins = Math.round((Date.now() - started) / 60000);
console.log(failed ? `\n✘ ${failed} verificaciones fallaron (${mins} min).` : `\n✔ Azure reconstruido y verificado en ${mins} min.`);
process.exit(failed ? 1 : 0);
