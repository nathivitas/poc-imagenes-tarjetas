// Registra el portal y la API en Entra ID (requiere `az login`). Idempotente.
//   npm run setup:entra [-- --port 3000]
// - App "poc-tarjetas-portal": SPA (portal) + API (Backend Canales) en un solo registro
// - Scope delegado api://<appId>/access_as_user y app role CardImages.Publish
// - Solo usuarios asignados pueden iniciar sesión; asigna el rol al usuario de az
// - Escribe AUTH_MODE=entra, ENTRA_TENANT_ID, ENTRA_AUDIENCE y ENTRA_CLIENT_ID en .env
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const NAME = 'poc-tarjetas-portal';
const ROLE = 'CardImages.Publish';
const SCOPE = 'access_as_user';
const port = process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : '3000';
const redirectUris = [`http://localhost:${port}/auth-redirect.html`];

const az = (...args) => {
  const out = execFileSync('az', [...args, '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return out.trim() ? JSON.parse(out) : null;
};
const graph = (method, path, body) =>
  az('rest', '--method', method, '--url', `https://graph.microsoft.com/v1.0${path}`,
    ...(body ? ['--headers', 'Content-Type=application/json', '--body', JSON.stringify(body)] : []));

const tenantId = az('account', 'show').tenantId;
const me = az('ad', 'signed-in-user', 'show');
console.log(`Tenant ${tenantId} · usuario ${me.userPrincipalName}`);

// 1. Registro de la aplicación
let app = graph('GET', `/applications?$filter=displayName eq '${NAME}'`).value[0];
if (!app) {
  app = graph('POST', '/applications', {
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
  graph('PATCH', `/applications/${app.id}`, { spa: { redirectUris: uris } });
  app = graph('GET', `/applications/${app.id}`);
  console.log(`✔ app existente ${app.appId}`);
}
const scopeId = app.api.oauth2PermissionScopes.find((s) => s.value === SCOPE).id;
const roleId = app.appRoles.find((r) => r.value === ROLE).id;

// El portal (cliente) pide el scope de la API (el mismo registro)
graph('PATCH', `/applications/${app.id}`, {
  identifierUris: [`api://${app.appId}`],
  requiredResourceAccess: [{ resourceAppId: app.appId, resourceAccess: [{ id: scopeId, type: 'Scope' }] }],
});
console.log(`✔ scope api://${app.appId}/${SCOPE}`);

// 2. Service principal: solo usuarios asignados pueden entrar
let sp = graph('GET', `/servicePrincipals?$filter=appId eq '${app.appId}'`).value[0];
sp ??= graph('POST', '/servicePrincipals', { appId: app.appId });
graph('PATCH', `/servicePrincipals/${sp.id}`, { appRoleAssignmentRequired: true });
console.log('✔ service principal (requiere asignación)');

// 3. Consentimiento del administrador para el scope (evita el aviso de consentimiento)
const grants = graph('GET', `/oauth2PermissionGrants?$filter=clientId eq '${sp.id}'`).value;
try {
  if (!grants.some((g) => g.resourceId === sp.id)) {
    graph('POST', '/oauth2PermissionGrants', { clientId: sp.id, consentType: 'AllPrincipals', resourceId: sp.id, scope: SCOPE });
  }
  console.log('✔ consentimiento del administrador');
} catch (err) {
  console.log('⚠ sin consentimiento del administrador: se pedirá al iniciar sesión');
}

// 4. Asignar el rol al usuario actual
const assigned = graph('GET', `/servicePrincipals/${sp.id}/appRoleAssignedTo`).value;
if (!assigned.some((a) => a.principalId === me.id && a.appRoleId === roleId)) {
  graph('POST', `/servicePrincipals/${sp.id}/appRoleAssignedTo`, { principalId: me.id, resourceId: sp.id, appRoleId: roleId });
}
console.log(`✔ rol ${ROLE} asignado a ${me.userPrincipalName}`);

// 5. .env
const vars = { AUTH_MODE: 'entra', ENTRA_TENANT_ID: tenantId, ENTRA_CLIENT_ID: app.appId, ENTRA_AUDIENCE: app.appId, ENTRA_PUBLISH_ROLE: ROLE };
let env = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
for (const [k, v] of Object.entries(vars)) {
  env = new RegExp(`^${k}=`, 'm').test(env) ? env.replace(new RegExp(`^${k}=.*$`, 'm'), `${k}=${v}`) : `${env.trimEnd()}\n${k}=${v}\n`;
}
writeFileSync('.env', env);
console.log('✔ .env → AUTH_MODE=entra');
console.log(`\nPara asignar el rol a otra persona: Entra ID → Aplicaciones empresariales → ${NAME} → Usuarios y grupos`);
