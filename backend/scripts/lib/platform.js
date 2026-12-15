// Utilidades multiplataforma (Windows, macOS, Linux) para los scripts de setup.
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { AzureCliCredential } from '@azure/identity';

const isWin = process.platform === 'win32';

/**
 * Ejecuta un comando de consola (az, npx…) y devuelve stdout.
 * En Windows az/npx son .cmd y requieren shell; los argumentos de estos scripts son simples (sin comillas).
 */
export function run(cmd, args = [], { json = false } = {}) {
  const line = [cmd, ...args].map((a) => (/[\s&|<>^]/.test(a) ? `"${a}"` : a)).join(' ');
  const out = execSync(line, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: isWin ? 'cmd.exe' : '/bin/sh' });
  return json ? JSON.parse(out) : out.trim();
}

// ---------- Azure: tokens de la sesión de `az login` + REST (sin depender del shell) ----------
const cred = new AzureCliCredential();
const tokens = new Map();

async function token(scope) {
  const cached = tokens.get(scope);
  if (cached && cached.expiresOnTimestamp - Date.now() > 60_000) return cached.token;
  try {
    const t = await cred.getToken(scope);
    tokens.set(scope, t);
    return t.token;
  } catch (err) {
    throw new Error(`No hay sesión de Azure válida para ${scope}. Ejecuta: az login --scope ${scope}\n${err.message}`);
  }
}

/** Claims del token de ARM: tenant (tid) y usuario (oid, upn). */
export async function whoAmI() {
  const t = await token('https://management.azure.com/.default');
  const p = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
  return { tenantId: p.tid, objectId: p.oid, upn: p.upn ?? p.unique_name ?? p.email ?? p.preferred_username };
}

async function rest(base, scope, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(scope)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = new Error(`${method} ${path} → ${res.status} ${data?.error?.code ?? ''}: ${data?.error?.message ?? text}`);
    err.status = res.status;
    err.code = data?.error?.code;
    throw err;
  }
  return { status: res.status, data, headers: res.headers };
}

export const arm = (method, path, body) => rest('https://management.azure.com', 'https://management.azure.com/.default', method, path, body);
export const graph = async (method, path, body) =>
  (await rest('https://graph.microsoft.com/v1.0', 'https://graph.microsoft.com/.default', method, path, body)).data;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- .env ----------
export function readEnv(key) {
  if (!existsSync('.env')) return '';
  return readFileSync('.env', 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim() ?? '';
}

export function updateEnv(vars, file = '.env') {
  let env = existsSync(file) ? readFileSync(file, 'utf8') : '';
  for (const [k, v] of Object.entries(vars)) {
    const re = new RegExp(`^${k}=.*$`, 'm');
    env = re.test(env) ? env.replace(re, `${k}=${v}`) : `${env.trimEnd()}\n${k}=${v}\n`;
  }
  writeFileSync(file, env);
}

// ---------- Google Cloud: token de la sesión de `npx firebase login` ----------
// Usa los módulos de firebase-tools (la misma sesión que el CLI), sin copiar credenciales.

export async function googleToken() {
  const require = createRequire(`${process.cwd()}/`);
  const auth = require('firebase-tools/lib/auth.js');
  const { CLOUD_PLATFORM } = require('firebase-tools/lib/scopes.js');
  const account = auth.getGlobalDefaultAccount();
  if (!account) throw new Error('No hay sesión de Firebase. Ejecuta: npx firebase login');
  const t = await auth.getAccessToken(account.tokens.refresh_token, [CLOUD_PLATFORM]);
  return t.access_token ?? t;
}

/** Llamada REST a una API de Google Cloud con el token de la sesión del CLI. */
export async function gcp(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${await googleToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`${method} ${url.split('?')[0]} → ${res.status}: ${data.error?.message ?? res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return data;
}
