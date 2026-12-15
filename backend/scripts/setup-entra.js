// Registra el portal y la API en Entra ID (requiere `az login`). Idempotente; funciona en Windows.
//   npm run setup:entra [-- --port 3000] [-- --url https://mi-app.azurecontainerapps.io]
//   npm run setup:entra -- --local     escribe en .env.local: `npm run local` usa tu tenant con los emuladores
// - App "poc-tarjetas-portal": SPA (portal) + API (Backend Canales) en un solo registro
// - Scope delegado api://<appId>/access_as_user y app role CardImages.Publish
// - Solo usuarios asignados pueden iniciar sesión; asigna el rol al usuario de az
// - Escribe AUTH_MODE=entra, ENTRA_TENANT_ID, ENTRA_AUDIENCE y ENTRA_CLIENT_ID en .env
import { randomUUID } from 'node:crypto';
import { graph, whoAmI, updateEnv } from './lib/platform.js';

const NAME = 'poc-tarjetas-portal';
const ROLE = 'CardImages.Publish';
const SCOPE = 'access_as_user';
const port = process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : '3000';
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
// --url agrega la URL publicada (p. ej. Azure Container Apps); las de localhost se conservan
const base = arg('--url')?.replace(/\/+$/, '') ?? `http://localhost:${port}`;
const redirectUris = [`${base}/auth-redirect.html`];

const AZURE_CLI_APP_ID = '04b07795-8ddb-461a-bbee-02f9e1bf7b46';
const q = (s) => encodeURIComponent(s);

const { tenantId } = await whoAmI();
const me = await graph('GET', '/me?$select=id,userPrincipalName');
console.log(`Tenant ${tenantId} · usuario ${me.userPrincipalName}`);

// 1. Registro de la aplicación
let app = (await graph('GET', `/applications?$filter=${q(`displayName eq '${NAME}'`)}`)).value[0];
if (!app) {
  app = await graph('POST', '/applications', {
    displayName: NAME,
    signInAudience: 'AzureADMyOrg',
    spa: { redirectUris },
    api: {
      requestedAccessTokenVersion: 2,
      oauth2PermissionScopes: [{
        id: randomUUID(), value: SCOPE, type: 'User', isEnabled: true,
        adminConsentDisplayName: 'Publicar imágenes de tarjetas',
        adminConsentDescription: 'Permite al portal llamar al Backend Canales en nombre del usuario.',
        userConsentDisplayName: 'Publicar imágenes de tarjetas',
        userConsentDescription: 'Permite al portal llamar al Backend Canales en tu nombre.',
      }],
    },
    appRoles: [{
      id: randomUUID(), value: ROLE, isEnabled: true, allowedMemberTypes: ['User'],
      displayName: 'Publicador de imágenes de tarjetas',
      description: 'Puede publicar, retirar y reactivar imágenes de tarjetas.',
    }],
  });
  console.log(`✔ app registrada ${app.appId}`);
} else {
  const uris = [...new Set([...(app.spa?.redirectUris ?? []), ...redirectUris])];
  await graph('PATCH', `/applications/${app.id}`, { spa: { redirectUris: uris } });
  app = await graph('GET', `/applications/${app.id}`);
  console.log(`✔ app existente ${app.appId}`);
}
const scopeId = app.api.oauth2PermissionScopes.find((s) => s.value === SCOPE).id;
const roleId = app.appRoles.find((r) => r.value === ROLE).id;

// El portal (cliente) pide el scope de la API (el mismo registro).
// Azure CLI queda preautorizado para obtener tokens de prueba sin navegador (quitar en producción).
await graph('PATCH', `/applications/${app.id}`, {
  identifierUris: [`api://${app.appId}`],
  requiredResourceAccess: [{ resourceAppId: app.appId, resourceAccess: [{ id: scopeId, type: 'Scope' }] }],
  api: {
    requestedAccessTokenVersion: 2,
    oauth2PermissionScopes: app.api.oauth2PermissionScopes,
    preAuthorizedApplications: [{ appId: AZURE_CLI_APP_ID, delegatedPermissionIds: [scopeId] }],
  },
});
console.log(`✔ scope api://${app.appId}/${SCOPE}`);

// 2. Service principal: solo usuarios asignados pueden entrar
let sp = (await graph('GET', `/servicePrincipals?$filter=${q(`appId eq '${app.appId}'`)}`)).value[0];
// El service principal puede tardar en ser visible tras crear la app
for (let i = 0; !sp && i < 10; i++) {
  try { sp = await graph('POST', '/servicePrincipals', { appId: app.appId }); } catch { await new Promise((r) => setTimeout(r, 3000)); }
}
await graph('PATCH', `/servicePrincipals/${sp.id}`, { appRoleAssignmentRequired: true });
console.log('✔ service principal (requiere asignación)');

// 3. Consentimiento del administrador para el scope (evita el aviso de consentimiento)
const grants = (await graph('GET', `/oauth2PermissionGrants?$filter=${q(`clientId eq '${sp.id}'`)}`)).value;
try {
  if (!grants.some((g) => g.resourceId === sp.id)) {
    await graph('POST', '/oauth2PermissionGrants', { clientId: sp.id, consentType: 'AllPrincipals', resourceId: sp.id, scope: SCOPE });
  }
  console.log('✔ consentimiento del administrador');
} catch (err) {
  console.log('⚠ sin consentimiento del administrador: se pedirá al iniciar sesión');
}

// 4. Asignar el rol al usuario actual
const assigned = (await graph('GET', `/servicePrincipals/${sp.id}/appRoleAssignedTo`)).value;
if (!assigned.some((a) => a.principalId === me.id && a.appRoleId === roleId)) {
  await graph('POST', `/servicePrincipals/${sp.id}/appRoleAssignedTo`, { principalId: me.id, resourceId: sp.id, appRoleId: roleId });
}
console.log(`✔ rol ${ROLE} asignado a ${me.userPrincipalName}`);

// 5. .env
const envFile = process.argv.includes('--local') ? '.env.local' : '.env';
updateEnv({ AUTH_MODE: 'entra', ENTRA_TENANT_ID: tenantId, ENTRA_CLIENT_ID: app.appId, ENTRA_AUDIENCE: app.appId, ENTRA_PUBLISH_ROLE: ROLE }, envFile);
console.log(`✔ ${envFile} → AUTH_MODE=entra`);
if (envFile === '.env.local') console.log('  `npm run local` pedirá iniciar sesión con Microsoft en el portal (borra .env.local para volver a la identidad simulada)');
console.log(`\nPara asignar el rol a otra persona: Entra ID → Aplicaciones empresariales → ${NAME} → Usuarios y grupos`);
