// Portal de publicación (simula PowerApps).
//   AUTH_MODE=dev   → identidad simulada en cabeceras x-dev-user / x-dev-roles
//   AUTH_MODE=entra → inicio de sesión con Entra ID (MSAL) y token Bearer hacia el backend
import { authMode, entra } from '/firebase-config.js';
import { cardSvg, randomDesign, WIDTH, HEIGHT } from '/card-design.js';

const $ = (id) => document.getElementById(id);
document.body.classList.add(`mode-${authMode}`);

// ---------- Entra ID (MSAL) ----------
let pca = null;
let account = null;
const tokenRequest = () => ({ scopes: [entra.scope], account });

async function initEntra() {
  await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/msal-browser.min.js';
    s.onload = resolve; s.onerror = () => reject(new Error('No se pudo cargar MSAL'));
    document.head.append(s);
  });
  pca = new msal.PublicClientApplication({
    auth: {
      clientId: entra.clientId,
      authority: `https://login.microsoftonline.com/${entra.tenantId}`,
      redirectUri: `${location.origin}/auth-redirect.html`,
    },
    cache: { cacheLocation: 'sessionStorage' },
  });
  await pca.initialize();
  account = pca.getAllAccounts()[0] ?? null;
  showIdentity();
}

function showIdentity() {
  const roles = account?.idTokenClaims?.roles ?? [];
  $('who').innerHTML = account
    ? `<b>${esc(account.name ?? account.username)}</b> · ${roles.length ? esc(roles.join(', ')) : 'sin roles'}`
    : 'sin sesión';
  $('signin').hidden = Boolean(account);
  $('signout').hidden = !account;
}

$('signin').addEventListener('click', async () => {
  try {
    const r = await pca.loginPopup({ scopes: [entra.scope], prompt: 'select_account' });
    account = r.account;
    pca.setActiveAccount(account);
    showIdentity();
    loadCatalog();
  } catch (err) {
    show({ ok: false, status: 401, json: { error: { code: err.errorCode ?? 'login_failed', message: err.message } } }, 0);
  }
});
$('signout').addEventListener('click', async () => {
  await pca.clearCache({ account }); // cierra la sesión del portal (no la de Microsoft)
  account = null;
  showIdentity();
  loadCatalog();
});

async function bearer() {
  if (!account) return null;
  try {
    return (await pca.acquireTokenSilent(tokenRequest())).accessToken;
  } catch (err) {
    if (err instanceof msal.InteractionRequiredAuthError) return (await pca.acquireTokenPopup(tokenRequest())).accessToken;
    throw err;
  }
}

async function headers() {
  if (authMode === 'entra') {
    const token = await bearer();
    return token ? { authorization: `Bearer ${token}` } : {};
  }
  return { 'x-dev-user': $('user').value.trim(), 'x-dev-roles': $('role').value };
}

async function api(method, path, body) {
  const res = await fetch(`/api${path}`, { method, body, headers: await headers() });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

function show(r, ms) {
  const el = $('result');
  el.hidden = false;
  el.className = `result ${r.ok ? '' : 'err'}`;
  const summary = r.ok
    ? r.json.unchanged ? 'Sin cambios (misma foto que la vigente)'
      : `Publicado: ${r.json.product.productId} v${r.json.product.imageVersion} · catálogo v${r.json.catalogVersion}`
    : `${r.status} · ${r.json.error?.code}: ${r.json.error?.message}`;
  el.textContent = `${summary}  (${ms} ms)\n\n${JSON.stringify(r.json, null, 2)}`;
}

const fmt = (iso) => (iso ? new Date(iso).toLocaleString('es') : '—');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Miniaturas: el backend entrega los bytes (con el token de Entra ID) y se muestran como blob:.
// Ninguna URL del almacén llega al navegador; «Copiar dirección de imagen» solo da un blob: local.
const thumbs = new Map(); // productId@versión → object URL
async function loadThumb(img) {
  const key = `${img.dataset.thumb}@${img.dataset.v}`;
  if (!thumbs.has(key)) {
    // ?v= en la URL: cada versión es una dirección distinta, así la caché nunca muestra la anterior
    const res = await fetch(`/api/cards/${encodeURIComponent(img.dataset.thumb)}/image?v=${img.dataset.v}`, { headers: await headers() });
    if (!res.ok) return;
    thumbs.set(key, URL.createObjectURL(await res.blob()));
  }
  img.src = thumbs.get(key);
}
document.addEventListener('contextmenu', (e) => { if (e.target.closest?.('img[data-thumb]')) e.preventDefault(); });

let catalog = [];
async function loadCatalog() {
  const r = await api('GET', '/cards');
  catalog = r.ok ? r.json.items : [];
  const tbody = $('table').querySelector('tbody');
  if (!r.ok) {
    const msg = r.status === 401 && authMode === 'entra' ? 'Inicia sesión con Microsoft para ver y publicar.' : r.json.error?.message;
    tbody.innerHTML = `<tr><td colspan="7">${esc(msg)}</td></tr>`;
    $('audit').querySelector('tbody').innerHTML = '';
    return;
  }
  $('ids').innerHTML = r.json.items.map((p) => `<option value="${esc(p.productId)}">${esc(p.name)}</option>`).join('');
  tbody.innerHTML = r.json.items.map((p) => `
    <tr>
      <td><img data-thumb="${esc(p.productId)}" data-v="${p.imageVersion}" alt="" draggable="false"></td>
      <td><b>${esc(p.name)}</b><br><small>${esc(p.productId)}</small></td>
      <td>${esc(p.channels?.join(', '))}</td>
      <td>v${p.imageVersion}</td>
      <td class="st-${p.status}">${p.status}</td>
      <td>${fmt(p.updatedAt)}<br><small>${esc(p.updatedBy)}</small></td>
      <td><button class="small secondary" data-act="${p.status === 'active' ? 'retire' : 'reactivate'}" data-id="${esc(p.productId)}">
        ${p.status === 'active' ? 'Retirar' : 'Reactivar'}</button></td>
    </tr>`).join('') || '<tr><td colspan="7">Sin productos. Publica el primero.</td></tr>';
  tbody.querySelectorAll('img[data-thumb]').forEach(loadThumb);
  loadAudit();
}

async function loadAudit() {
  const r = await api('GET', '/audit?limit=20');
  if (!r.ok) return;
  $('audit').querySelector('tbody').innerHTML = r.json.items.map((a) => `
    <tr><td>${fmt(a.at)}</td><td>${esc(a.action)}</td><td>${esc(a.productId)}</td><td>${esc(a.actor?.name)}</td>
    <td><small>${a.imageVersion ? `v${a.imageVersion} · ${Math.round(a.bytes / 1024)} KB` : esc(JSON.stringify(a.changes ?? ''))}</small></td></tr>`).join('');
}

$('table').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  b.disabled = true;
  const t0 = performance.now();
  const r = await api('POST', `/cards/${b.dataset.id}/${b.dataset.act}`);
  show(r, Math.round(performance.now() - t0));
  loadCatalog();
});

// Genera una imagen de tarjeta ficticia en el navegador (1012x638 = proporción ID-1)
let generated = null;
$('gen').addEventListener('click', async () => {
  const name = $('form').name.value || $('form').productId.value || 'Tarjeta Demo';
  const design = randomDesign();
  const svg = cardSvg(design, name, new Date().toLocaleTimeString('es'));
  const pic = new Image();
  pic.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  await pic.decode();
  const c = document.createElement('canvas');
  c.width = WIDTH; c.height = HEIGHT;
  c.getContext('2d').drawImage(pic, 0, 0);
  URL.revokeObjectURL(pic.src);
  $('gen-info').textContent = `${design.palette} · ${design.style}`;
  // WebP: un PNG con degradado pesa ~700 KB; en WebP la misma tarjeta pesa ~40 KB
  generated = await new Promise((r) => c.toBlob(r, 'image/webp', 0.9));
  if (generated.type !== 'image/webp') generated = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  $('preview').src = URL.createObjectURL(generated);
  $('preview').title = `${design.palette} · ${design.style} · ${generated.type} · ${Math.round(generated.size / 1024)} KB`;
  $('form').image.value = '';
});
$('form').image.addEventListener('change', (e) => {
  generated = null;
  $('gen-info').textContent = '';
  const f = e.target.files[0];
  if (f) $('preview').src = URL.createObjectURL(f); else $('preview').removeAttribute('src');
});

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const file = f.image.files[0] ?? generated;
  if (!file) { show({ ok: false, status: 400, json: { error: { code: 'missing_image', message: 'Elige una imagen o genera un diseño' } } }, 0); return; }
  const form = new FormData();
  form.append('image', file, file.name ?? `card.${file.type.split('/')[1] ?? 'png'}`);
  if (f.name.value.trim()) form.append('name', f.name.value.trim());
  const channels = [...f.querySelectorAll('input[name=channels]:checked')].map((i) => i.value);
  if (channels.length) form.append('channels', channels.join(','));
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  const t0 = performance.now();
  const r = await api('POST', `/cards/${encodeURIComponent(f.productId.value.trim())}/image`, form);
  show(r, Math.round(performance.now() - t0));
  btn.disabled = false;
  if (r.ok) loadCatalog();
});

// Al elegir un producto existente se cargan su nombre y canales actuales
$('form').productId.addEventListener('input', (e) => {
  const p = catalog.find((x) => x.productId === e.target.value.trim());
  if (!p) return;
  $('form').name.value = p.name;
  for (const cb of $('form').querySelectorAll('input[name=channels]')) cb.checked = p.channels.includes(cb.value);
});

$('reload').addEventListener('click', loadCatalog);
$('role').addEventListener('change', loadCatalog);
if (authMode === 'entra') await initEntra();
loadCatalog();
