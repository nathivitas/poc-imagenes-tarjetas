// Crea el almacenamiento de imágenes en Azure (requiere `az login`). Idempotente; funciona en Windows.
//   npm run setup:azure [-- --region eastus2 --group rg-poc-tarjetas --subscription <id>]
// - cuenta StorageV2, TLS 1.2, sin claves compartidas (solo Entra ID)
// - privado: sin acceso anónimo; las apps leen con SAS de delegación de usuario que firma el backend
// - contenedor "card-images" sin acceso público
// - rol Storage Blob Data Contributor para tu usuario (lo usa el backend en local)
// - escribe IMAGE_STORE, AZURE_STORAGE_ACCOUNT y AZURE_STORAGE_CONTAINER en .env
import { randomUUID, randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { run, arm, whoAmI, sleep, readEnv, updateEnv } from './lib/platform.js';

const { values: o } = parseArgs({
  options: {
    region: { type: 'string', default: 'eastus2' },
    group: { type: 'string', default: 'rg-poc-tarjetas' },
    subscription: { type: 'string' },
    container: { type: 'string', default: 'card-images' },
  },
});
const BLOB_CONTRIBUTOR = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'; // Storage Blob Data Contributor
const tags = { proyecto: 'poc-tarjetas' };

const sub = o.subscription ?? run('az', ['account', 'show', '-o', 'json'], { json: true }).id;
const me = await whoAmI();
console.log(`Suscripción ${sub} · usuario ${me.upn}`);
const S = `/subscriptions/${sub}`;

// Proveedor de recursos
const prov = (await arm('GET', `${S}/providers/Microsoft.Storage?api-version=2021-04-01`)).data;
if (prov.registrationState !== 'Registered') {
  await arm('POST', `${S}/providers/Microsoft.Storage/register?api-version=2021-04-01`);
  while ((await arm('GET', `${S}/providers/Microsoft.Storage?api-version=2021-04-01`)).data.registrationState !== 'Registered') await sleep(5000);
}

// Grupo de recursos
await arm('PUT', `${S}/resourcegroups/${o.group}?api-version=2021-04-01`, { location: o.region, tags });
console.log(`✔ grupo de recursos ${o.group} (${o.region})`);

// Cuenta de almacenamiento (reutiliza la de .env si existe)
let account = readEnv('AZURE_STORAGE_ACCOUNT');
const acctPath = (n) => `${S}/resourceGroups/${o.group}/providers/Microsoft.Storage/storageAccounts/${n}`;
let exists = false;
if (account) {
  try { await arm('GET', `${acctPath(account)}?api-version=2023-05-01`); exists = true; } catch (e) { if (e.status !== 404) throw e; }
}
if (!exists) {
  if (!account) {
    do {
      account = `sttarjetas${randomBytes(4).toString('hex')}`;
    } while (!(await arm('POST', `${S}/providers/Microsoft.Storage/checkNameAvailability?api-version=2023-05-01`,
      { name: account, type: 'Microsoft.Storage/storageAccounts' })).data.nameAvailable);
  }
  await arm('PUT', `${acctPath(account)}?api-version=2023-05-01`, {
    location: o.region, sku: { name: 'Standard_LRS' }, kind: 'StorageV2', tags,
    properties: {
      accessTier: 'Hot', minimumTlsVersion: 'TLS1_2', supportsHttpsTrafficOnly: true,
      allowBlobPublicAccess: false, allowSharedKeyAccess: false,
    },
  });
  process.stdout.write('  creando la cuenta');
  while ((await arm('GET', `${acctPath(account)}?api-version=2023-05-01`).catch(() => ({ data: {} }))).data.properties?.provisioningState !== 'Succeeded') {
    process.stdout.write('.');
    await sleep(5000);
  }
  console.log();
}
console.log(`✔ cuenta de almacenamiento ${account}`);

// Rol de datos para el usuario actual
const scope = acctPath(account);
try {
  await arm('PUT', `${scope}/providers/Microsoft.Authorization/roleAssignments/${randomUUID()}?api-version=2022-04-01`, {
    properties: { roleDefinitionId: `${S}/providers/Microsoft.Authorization/roleDefinitions/${BLOB_CONTRIBUTOR}`, principalId: me.objectId, principalType: 'User' },
  });
} catch (e) {
  if (e.code !== 'RoleAssignmentExists') throw e;
}
console.log('✔ rol Storage Blob Data Contributor para tu usuario');

// Contenedor (plano de administración: no depende de la propagación del rol)
// Privado también en cuentas creadas antes (que permitían lectura anónima)
await arm('PATCH', `${scope}?api-version=2023-05-01`, { properties: { allowBlobPublicAccess: false } });
await arm('PUT', `${scope}/blobServices/default/containers/${o.container}?api-version=2023-05-01`, { properties: { publicAccess: 'None' } });
console.log(`✔ contenedor ${o.container} privado (las apps usan URL firmadas que caducan)`);

// IMAGE_STORE solo la primera vez: volver a ejecutar el script no cambia el almacén elegido
updateEnv({ ...(readEnv('IMAGE_STORE') ? {} : { IMAGE_STORE: 'azure' }), AZURE_STORAGE_ACCOUNT: account, AZURE_STORAGE_CONTAINER: o.container });
console.log(`✔ .env actualizado → https://${account}.blob.core.windows.net/${o.container}`);
console.log('  (el rol puede tardar unos minutos en aplicarse la primera vez)');
