// Entrega de imágenes con el almacén privado:
// - la app pide GET /images/url?productId=…&v=… y recibe una URL firmada que caduca
// - solo para productos activos y su versión vigente (no sirve para ver arte sin publicar)
// - con App Check (la solicitud debe venir de la app real) y límite por IP
import { config } from './config.js';
import { HttpError } from './errors.js';
import { imageStore } from './imageStore.js';
import { getProduct } from './catalog.js';
import { appCheck } from './firebase.js';

// URL firmadas en memoria: se reutiliza la misma mientras le quede al menos la mitad de vida.
// Así varios usuarios reciben la misma URL y la CDN o el navegador pueden aprovecharla.
const urls = new Map();
export async function signedUrlFor(path, req) {
  const ttl = config.imageAccess.ttlSeconds * 1000;
  const now = Date.now();
  const hit = urls.get(path);
  if (hit && hit.expiresAt - now > ttl / 2) return hit;
  const signed = await imageStore.signedUrl(path, config.imageAccess.ttlSeconds);
  // Emulador: no hay firma; el propio backend sirve la imagen
  const url = signed ?? `${req.protocol}://${req.get('host')}/emulator-images/${path}`;
  const entry = { url, expiresAt: now + ttl };
  urls.set(path, entry);
  if (urls.size > 2000) urls.delete(urls.keys().next().value);
  return entry;
}

// Producto en memoria unos segundos: evita leer Firestore en cada solicitud.
// Si la app pide una versión más nueva que la guardada, se vuelve a leer.
const products = new Map();
async function activeProduct(productId, version) {
  const now = Date.now();
  const hit = products.get(productId);
  if (hit && now - hit.at < 15_000 && !(version > hit.product?.imageVersion)) return hit.product;
  const product = await getProduct(productId);
  products.set(productId, { product, at: now });
  return product;
}

/** Límite simple por IP y minuto (una réplica; con varias, mejor en Front Door / WAF). */
export function rateLimit() {
  const hits = new Map();
  let window = 0;
  return (req, _res, next) => {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== window) { hits.clear(); window = minute; }
    const n = (hits.get(req.ip) ?? 0) + 1;
    hits.set(req.ip, n);
    if (n > config.imageAccess.ratePerMinute) return next(new HttpError(429, 'too_many_requests', 'Demasiadas solicitudes; espera un minuto'));
    next();
  };
}

/** Verifica el token de App Check (cabecera X-Firebase-AppCheck) según IMAGE_APPCHECK. */
export function requireAppCheck() {
  return async (req, _res, next) => {
    const mode = config.imageAccess.appCheck;
    if (mode === 'off') return next();
    const token = req.get('x-firebase-appcheck');
    try {
      if (!token) throw new Error('sin token');
      await (await appCheck()).verifyToken(token);
      next();
    } catch (err) {
      if (mode === 'monitor') {
        console.warn(`App Check (monitor): solicitud no verificada de ${req.ip}: ${err.message}`);
        return next();
      }
      next(new HttpError(401, 'app_check_required', 'Solicitud sin App Check válido: solo la app oficial puede pedir imágenes'));
    }
  };
}

export async function imageUrlHandler(req, res) {
  const { productId } = req.query;
  if (typeof productId !== 'string' || !productId) throw new HttpError(400, 'missing_product', 'Falta productId');
  const product = await activeProduct(productId, Number(req.query.v) || 0);
  if (!product || product.status !== 'active') throw new HttpError(404, 'not_found', 'Producto no encontrado o retirado');
  const { url, expiresAt } = await signedUrlFor(product.imagePath, req);
  res.set('cache-control', 'no-store').json({
    productId, imageVersion: product.imageVersion, imagePath: product.imagePath, url, expiresAt: new Date(expiresAt).toISOString(),
  });
}
