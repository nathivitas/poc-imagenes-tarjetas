import express from 'express';
import multer from 'multer';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { requirePublisher } from './auth.js';
import { imageStore, storeFor } from './imageStore.js';
import { publishImage, updateProduct, listProducts, getProduct, listAudit, ensureCatalogView, catalogViewPath, getCatalogFile } from './catalog.js';
import { imageUrlHandler, requireAppCheck, rateLimit } from './imageAccess.js';

const app = express();
app.disable('x-powered-by');
// Detrás del proxy de Azure Container Apps: la IP real llega en X-Forwarded-For (límite por IP)
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));

// +1 byte sobre el máximo: así multer corta antes y la validación responde 413 con detalle
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.image.maxBytes + 1, files: 1, fields: 10 },
});

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const actorOf = (req) => ({ id: req.user.id, name: req.user.name, source: req.user.source });

app.get('/healthz', (_req, res) => res.json({ ok: true, authMode: config.authMode }));

// URL firmada y temporal de la imagen vigente de un producto (la usan las apps; el almacén es privado)
// CORS: la app Flutter web corre en otro origen. Lo que protege es App Check, no el origen.
app.use('/images', (req, res, next) => {
  res.set({ 'access-control-allow-origin': '*', 'access-control-allow-headers': 'X-Firebase-AppCheck', 'access-control-max-age': '600' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.get('/images/url', rateLimit(), requireAppCheck(), wrap(imageUrlHandler));
// Catálogo como archivo para CATALOG_MODE=remoteconfig (escenarios A2 y B): la app no usa Firestore.
// Mismas protecciones que /images/url. Sin URL de imágenes adentro. Cada versión es inmutable.
app.get('/catalog', rateLimit(), requireAppCheck(), wrap(async (req, res) => {
  const { version, text } = await getCatalogFile(Number(req.query.v) || 0);
  res.set({ 'Content-Type': 'application/json; charset=utf-8', 'X-Catalog-Version': String(version),
    'Cache-Control': req.query.v ? 'private, max-age=31536000, immutable' : 'no-store' });
  res.send(text);
}));

// Solo con el emulador de Storage, que no firma URL: el backend sirve la imagen
if (config.storageEmulatorHost) {
  app.get('/emulator-images/*path', wrap(async (req, res) => {
    const { buffer, contentType, cacheControl } = await imageStore.download(req.params.path.join('/'));
    res.type(contentType).set('cache-control', cacheControl ?? 'no-store').send(buffer);
  }));
}

const api = express.Router();
// Respuestas del portal: siempre frescas (después de publicar o retirar, el listado debe cambiar ya)
api.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
api.use(requirePublisher());

// Listado para el portal (galería de PowerApps). Sin URL de imágenes: el portal pide los bytes aparte.
api.get('/cards', wrap(async (req, res) => {
  res.json({ items: await listProducts() });
}));

// Miniatura del portal: el backend entrega los bytes, solo a usuarios con el rol publicador.
// Ninguna URL del almacén (ni firmada) llega al navegador del portal.
api.get('/cards/:productId/image', wrap(async (req, res) => {
  const p = await getProduct(req.params.productId);
  if (!p?.imagePath) throw new HttpError(404, 'not_found', 'Producto sin imagen');
  const { buffer, contentType } = await (await storeFor(p.imageStore ?? 'firebase')).download(p.imagePath);
  // Con ?v= igual a la versión vigente, la miniatura de esa versión no cambia nunca: se puede guardar.
  // Sin v (o con otra), no se guarda: así una versión nueva se ve apenas se publica.
  const sameVersion = Number(req.query.v) === p.imageVersion;
  res.set({ 'Content-Type': contentType ?? 'application/octet-stream', 'Cache-Control': sameVersion ? 'private, max-age=86400, immutable' : 'no-store',
    'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff' });
  res.send(buffer);
}));

// Publicar foto (crea el producto si no existe). multipart/form-data: image, name?, channels?
api.post('/cards/:productId/image', upload.single('image'), wrap(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'missing_image', 'Falta el archivo en el campo "image"');
  const result = await publishImage({
    productId: req.params.productId,
    buffer: req.file.buffer,
    name: req.body.name,
    channels: req.body.channels,
    actor: actorOf(req),
  });
  res.status(result.unchanged ? 200 : 201).json(result);
}));

// Cambiar nombre o canales
api.patch('/cards/:productId', wrap(async (req, res) => {
  const { name, channels } = req.body ?? {};
  res.json(await updateProduct({ productId: req.params.productId, name, channels, actor: actorOf(req) }));
}));

// Retirar / reactivar: cambio de estado, nunca borrado de archivos
api.post('/cards/:productId/retire', wrap(async (req, res) => {
  res.json(await updateProduct({ productId: req.params.productId, status: 'retired', actor: actorOf(req) }));
}));
api.post('/cards/:productId/reactivate', wrap(async (req, res) => {
  res.json(await updateProduct({ productId: req.params.productId, status: 'active', actor: actorOf(req) }));
}));

// Trazabilidad: quién publicó qué y cuándo
api.get('/audit', wrap(async (req, res) => {
  res.json({ items: await listAudit({ productId: req.query.productId, limit: req.query.limit }) });
}));

app.use('/api', api);

// Config del SDK web generada desde .env (una sola fuente de verdad)
app.get('/firebase-config.js', (_req, res) => {
  res.type('application/javascript').set('cache-control', 'no-store').send(
    `export const firebaseConfig = ${JSON.stringify(config.web)};\n` +
    `export const useEmulators = ${JSON.stringify(Boolean(process.env.FIRESTORE_EMULATOR_HOST))};\n` +
    `export const emulators = { firestore: ['127.0.0.1', 8080] };\n` +
    `export const appCheckSiteKey = ${JSON.stringify(process.env.APP_CHECK_SITE_KEY ?? '')};\n` +
    `export const authMode = ${JSON.stringify(config.authMode)};\n` +
    // Qué despliegue es: almacén de imágenes y colección del catálogo que escuchan las apps
    `export const imageStore = ${JSON.stringify(config.imageStore)};\n` +
    `export const catalogCollection = ${JSON.stringify(`${config.catalogPrefix}cardProducts`)};\n` +
    // Las apps escuchan un solo documento con todo el catálogo público
    `export const catalogDoc = ${JSON.stringify(catalogViewPath)};\n` +
    `export const catalogMode = ${JSON.stringify(config.catalogMode)};\n` +
    `export const remoteConfigParam = ${JSON.stringify(`${config.catalogPrefix}catalog_version`)};\n` +
    // Datos públicos para MSAL (no son secretos)
    `export const entra = ${JSON.stringify({
      clientId: config.entra.clientId,
      tenantId: config.entra.tenantId,
      scope: config.entra.clientId ? `api://${config.entra.clientId}/access_as_user` : '',
      publishRole: config.entra.publishRole,
    })};\n`,
  );
});

// MSAL (inicio de sesión con Entra ID en el portal), servido desde node_modules
const msalLib = fileURLToPath(new URL('../../node_modules/@azure/msal-browser/lib/', import.meta.url));
app.get('/vendor/msal-browser.min.js', (_req, res) => res.sendFile(`${msalLib}msal-browser.min.js`));
app.get('/vendor/msal-redirect-bridge.min.js', (_req, res) => res.sendFile(`${msalLib}redirect-bridge/msal-redirect-bridge.min.js`));

// Cliente web de la PoC (Canales Digitales) y portal de publicación (simula PowerApps)
app.use(express.static(fileURLToPath(new URL('../../web', import.meta.url))));

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      const kb = Math.round(config.image.maxBytes / 1024);
      return res.status(413).json({ error: { code: 'image_too_large', message: `La imagen supera el máximo de ${kb} KB. Exporta en WebP o JPEG, u optimízala.` } });
    }
    return res.status(400).json({ error: { code: err.code.toLowerCase(), message: err.message } });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  }
  console.error(err);
  res.status(500).json({ error: { code: 'internal', message: 'Error interno' } });
});

// La vista de un documento debe existir antes de que las apps la escuchen (p. ej. catálogo previo a esta versión)
try {
  const v = await ensureCatalogView();
  console.log(`→ vista del catálogo ${catalogViewPath}: ${v.rebuilt ? `reconstruida (${v.products} productos)` : `al día (${v.products} productos)`}`);
} catch (err) {
  console.error(`[catalogo] no se pudo verificar la vista ${catalogViewPath}: ${err.message}`);
}

app.listen(config.port, () => {
  console.log(`Backend Canales en http://localhost:${config.port}  (auth=${config.authMode}, proyecto=${config.projectId})`);
  console.log(`→ catálogo: Firestore ${process.env.FIRESTORE_EMULATOR_HOST ? '(emulador)' : `proyecto ${config.projectId}`} · imágenes: ${imageStore.provider} ${imageStore.location}`);
  console.log(`   App web:  http://localhost:${config.port}/\n   Portal:   http://localhost:${config.port}/admin.html`);
});
