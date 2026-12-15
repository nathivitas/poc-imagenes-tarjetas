import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from './config.js';
import { HttpError } from './errors.js';

let jwks;
function entraKeys() {
  jwks ??= createRemoteJWKSet(
    new URL(`https://login.microsoftonline.com/${config.entra.tenantId}/discovery/v2.0/keys`),
  );
  return jwks;
}

/** Devuelve { id, name, roles } o lanza 401. */
async function identify(req) {
  if (config.authMode === 'dev') {
    if (process.env.NODE_ENV === 'production') {
      throw new HttpError(500, 'misconfigured', 'AUTH_MODE=dev no está permitido en producción');
    }
    const id = req.get('x-dev-user');
    if (!id) throw new HttpError(401, 'unauthenticated', 'Falta la cabecera x-dev-user (modo dev)');
    const roles = (req.get('x-dev-roles') ?? '').split(',').map((r) => r.trim()).filter(Boolean);
    return { id, name: id, roles, source: 'dev' };
  }

  const { tenantId, audience } = config.entra;
  if (!tenantId || !audience) {
    throw new HttpError(500, 'misconfigured', 'Faltan ENTRA_TENANT_ID o ENTRA_AUDIENCE');
  }
  const header = req.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new HttpError(401, 'unauthenticated', 'Falta el token Bearer de Entra ID');

  try {
    const { payload } = await jwtVerify(token, entraKeys(), {
      // tokens v2 llevan el client id; v1, el Application ID URI
      audience: [audience, `api://${audience}`],
      // tokens v2.0 y v1.0 del mismo tenant
      issuer: [
        `https://login.microsoftonline.com/${tenantId}/v2.0`,
        `https://sts.windows.net/${tenantId}/`,
      ],
    });
    return {
      id: payload.oid ?? payload.sub,
      name: payload.preferred_username ?? payload.upn ?? payload.name ?? payload.azp ?? payload.appid,
      roles: Array.isArray(payload.roles) ? payload.roles : [],
      source: 'entra',
    };
  } catch (err) {
    throw new HttpError(401, 'invalid_token', `Token inválido: ${err.code ?? err.message}`);
  }
}

/** Middleware: exige un usuario autenticado con el rol de publicador. */
export function requirePublisher() {
  return async (req, _res, next) => {
    try {
      const user = await identify(req);
      if (!user.roles.includes(config.entra.publishRole)) {
        throw new HttpError(403, 'forbidden', `Se requiere el rol ${config.entra.publishRole}`);
      }
      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  };
}
