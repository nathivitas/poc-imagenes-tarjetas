import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from './firebase.js';
import { config } from './config.js';
import { imageStore } from './imageStore.js';
import { HttpError } from './errors.js';
import { publishCatalogVersion } from './remoteConfig.js';

const products = db.collection(`${config.catalogPrefix}cardProducts`);
const audit = db.collection(`${config.catalogPrefix}auditLog`);
const catalogMeta = db.doc(`${config.catalogPrefix}catalogMeta/state`);
// Vista pública del catálogo en UN documento: las apps escuchan solo este documento.
// Cuesta 1 lectura por apertura (en lugar de 1 por producto) y 1 por usuario conectado y cambio.
// Se escribe en la misma transacción que el producto: nunca queda desfasada.
export const catalogViewPath = `${config.catalogPrefix}catalogView/current`;
const catalogView = db.doc(catalogViewPath);
const PUBLIC_FIELDS = ['productId', 'name', 'channels', 'status', 'imageVersion', 'imagePath', 'imageStore',
  'imageWidth', 'imageHeight', 'updatedAt'];
const VIEW_LIMIT_BYTES = 900_000; // un documento de Firestore admite hasta 1 MiB

const PRODUCT_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export function assertProductId(productId) {
  if (!PRODUCT_ID.test(productId ?? '')) {
    throw new HttpError(400, 'invalid_product_id', 'productId: minúsculas, números y guiones (máx. 64)');
  }
}

function parseChannels(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  const channels = [...new Set(list.map((c) => String(c).trim().toLowerCase()).filter(Boolean))];
  const invalid = channels.filter((c) => !config.channels.includes(c));
  if (channels.length === 0 || invalid.length) {
    throw new HttpError(400, 'invalid_channels', `Canales válidos: ${config.channels.join(', ')}`);
  }
  return channels;
}

function parseName(raw) {
  if (raw === undefined || raw === null) return undefined;
  const name = String(raw).trim();
  if (!name || name.length > 80) throw new HttpError(400, 'invalid_name', 'name: 1 a 80 caracteres');
  return name;
}

/** Valida formato real (no la extensión), peso, ancho y proporción de tarjeta. */
export async function inspectImage(buffer) {
  const { image } = config;
  if (buffer.length > image.maxBytes) {
    throw new HttpError(413, 'image_too_large', `La imagen pesa ${buffer.length} B; máximo ${image.maxBytes} B`);
  }
  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch {
    throw new HttpError(415, 'unsupported_image', 'El archivo no es una imagen legible');
  }
  if (!image.formats.includes(meta.format)) {
    throw new HttpError(415, 'unsupported_image', `Formato ${meta.format}; se aceptan ${image.formats.join(', ')}`);
  }
  if (meta.pages > 1) throw new HttpError(415, 'unsupported_image', 'No se aceptan imágenes animadas');
  if (meta.width < image.minWidth || meta.width > image.maxWidth) {
    throw new HttpError(422, 'invalid_dimensions', `Ancho ${meta.width}px; debe estar entre ${image.minWidth} y ${image.maxWidth}`);
  }
  const ratio = meta.width / meta.height;
  if (Math.abs(ratio / image.aspectRatio - 1) > image.aspectTolerance) {
    throw new HttpError(422, 'invalid_aspect_ratio', `Proporción ${ratio.toFixed(3)}; se espera ~${image.aspectRatio} (tarjeta ID-1)`);
  }
  return {
    format: meta.format,
    ext: meta.format === 'jpeg' ? 'jpg' : meta.format,
    width: meta.width,
    height: meta.height,
    bytes: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}

function auditEntry(tx, entry) {
  tx.create(audit.doc(), { ...entry, at: FieldValue.serverTimestamp() });
}

const publicFields = (data) => Object.fromEntries(PUBLIC_FIELDS.filter((k) => data[k] !== undefined).map((k) => [k, data[k]]));

/**
 * Escribe el producto en la vista (dentro de la transacción). Si la vista falta o quedó desfasada
 * (versión distinta a catalogMeta), la reconstruye completa con todos los productos.
 * Todas las lecturas de la transacción deben ocurrir antes de las escrituras: por eso se llama
 * con la vista ya leída y, si hace falta reconstruir, con la lista de productos ya leída.
 */
function writeView(tx, { viewSnap, metaSnap, allProducts, productId, fields, version }) {
  const header = { version, updatedAt: FieldValue.serverTimestamp() };
  if (allProducts) {
    const products = Object.fromEntries(allProducts.map((d) => [d.id, publicFields(d.data())]));
    products[productId] = { ...(products[productId] ?? {}), ...fields };
    tx.set(catalogView, { ...header, products });
  } else {
    tx.set(catalogView, { ...header, products: { [productId]: fields } }, { merge: true });
  }
}

/** ¿La vista debe reconstruirse? (no existe o su versión no coincide con la del catálogo) */
const viewStale = (viewSnap, metaSnap) =>
  !viewSnap.exists || viewSnap.get('version') !== (metaSnap.exists ? metaSnap.get('version') : 0);

/** Reconstruye la vista desde los productos si falta o está desfasada. Idempotente; se llama al arrancar. */
// ---------- Catálogo como archivo (escenarios A2 y B: Remote Config avisa la versión) ----------
// Con Remote Config activo, cada versión del catálogo se guarda además como un archivo inmutable
// catalog/v<N>.json en el almacén (privado). La app en CATALOG_MODE=remoteconfig no usa Firestore:
// Remote Config le avisa N y pide el archivo al backend (GET /catalog?v=N, con App Check).
// El archivo se escribe ANTES de publicar la señal: cuando la app la recibe, ya existe.
const catalogFilePath = (v) => `catalog/v${v}.json`;
const catalogFiles = new Map(); // versión → texto JSON (inmutable)

function catalogJson(viewSnap) {
  const products = Object.fromEntries(Object.entries(viewSnap.get('products') ?? {}).map(([id, p]) =>
    [id, { ...p, updatedAt: p.updatedAt?.toDate?.().toISOString() ?? null }]));
  return JSON.stringify({ version: viewSnap.get('version'), generatedAt: new Date().toISOString(), products });
}

async function writeCatalogFile(version) {
  if (!config.remoteConfigEnabled) return;
  try {
    const viewSnap = await catalogView.get();
    // Si otra publicación ya avanzó la vista, su propio archivo cubre esa versión
    if (viewSnap.get('version') !== version) return;
    const text = catalogJson(viewSnap);
    await imageStore.save(catalogFilePath(version), Buffer.from(text), {
      contentType: 'application/json', cacheControl: config.image.cacheControl, metadata: { catalogVersion: String(version) },
    }).catch((err) => { if (err.status !== 409) throw err; });
    catalogFiles.set(version, text);
  } catch (err) {
    // El catálogo en Firestore ya está confirmado; GET /catalog lo regenera si falta
    console.error('[catalogo] no se pudo guardar el archivo', version, err.message);
  }
}

/** Texto del archivo de catálogo de la versión pedida (o de la vigente). Lo crea si falta y es la vigente. */
export async function getCatalogFile(requested) {
  const current = (await catalogView.get());
  const version = requested || current.get('version');
  if (catalogFiles.has(version)) return { version, text: catalogFiles.get(version) };
  try {
    const { buffer } = await imageStore.download(catalogFilePath(version));
    const text = buffer.toString('utf8');
    catalogFiles.set(version, text);
    return { version, text };
  } catch {
    if (version !== current.get('version')) throw new HttpError(404, 'not_found', `No existe la versión ${version} del catálogo`);
    await writeCatalogFile(version);
    if (!catalogFiles.has(version)) catalogFiles.set(version, catalogJson(current));
    return { version, text: catalogFiles.get(version) };
  }
}

export async function ensureCatalogView() {
  // Versiones anteriores guardaban la URL directa de la imagen en el catálogo público: se borra
  const legacy = await products.where('imageUrl', '!=', null).get();
  if (!legacy.empty) {
    const batch = db.batch();
    for (const d of legacy.docs) batch.update(d.ref, { imageUrl: FieldValue.delete() });
    await batch.commit();
    console.log(`→ catálogo: URL directa borrada de ${legacy.size} productos`);
  }
  return db.runTransaction(async (tx) => {
    const [viewSnap, metaSnap] = await Promise.all([tx.get(catalogView), tx.get(catalogMeta)]);
    if (!viewStale(viewSnap, metaSnap)) return { rebuilt: false, products: Object.keys(viewSnap.get('products') ?? {}).length };
    const all = await tx.get(products);
    const map = Object.fromEntries(all.docs.map((d) => [d.id, publicFields(d.data())]));
    tx.set(catalogView, { version: metaSnap.exists ? metaSnap.get('version') : 0, updatedAt: FieldValue.serverTimestamp(), products: map });
    const bytes = Buffer.byteLength(JSON.stringify(map));
    if (bytes > VIEW_LIMIT_BYTES) console.warn(`[catalogo] la vista ocupa ${bytes} bytes: cerca del límite de 1 MiB`);
    return { rebuilt: true, products: all.size, bytes };
  });
}

function bumpCatalog(tx, metaSnap) {
  const next = (metaSnap.exists ? metaSnap.get('version') : 0) + 1;
  tx.set(catalogMeta, { version: next, updatedAt: FieldValue.serverTimestamp() });
  return next;
}

async function signal(catalogVersion) {
  try {
    return await publishCatalogVersion(catalogVersion);
  } catch (err) {
    // El catálogo en Firestore ya quedó confirmado; Remote Config es solo la señal.
    console.error('[remote-config] no se pudo publicar la versión', catalogVersion, err.message);
    return { error: err.message };
  }
}

/**
 * Publica una imagen nueva para un producto (lo crea si no existe).
 * 1. valida la imagen  2. la sube con nombre versionado e inmutable
 * 3. en una transacción: actualiza el catálogo, sube la versión global y registra la auditoría
 */
export async function publishImage({ productId, buffer, name, channels, actor, force = false }) {
  assertProductId(productId);
  const nameIn = parseName(name);
  const channelsIn = parseChannels(channels);
  const img = await inspectImage(buffer);

  const ref = products.doc(productId);
  const current = await ref.get();
  if (!current.exists && (!nameIn || !channelsIn)) {
    throw new HttpError(400, 'missing_fields', 'Producto nuevo: name y channels son obligatorios');
  }
  // Misma foto que la vigente → no se crea versión (las fotos casi no cambian)
  const same = (k, v) => v === undefined || JSON.stringify(current.get(k)) === JSON.stringify(v);
  if (!force && current.exists && current.get('imageSha256') === img.sha256 && same('name', nameIn) && same('channels', channelsIn)) {
    return { unchanged: true, product: serialize(current) };
  }

  const version = (current.exists ? current.get('imageVersion') : 0) + 1;
  // Nombre no adivinable: la huella (128 bits del SHA-256) impide deducir la URL de una versión
  // que aún no se ha compartido, p. ej. el arte de una tarjeta antes de su lanzamiento.
  const imagePath = `cards/${productId}/v${version}-${img.sha256.slice(0, 32)}.${img.ext}`;

  // Nombre versionado; el store nunca sobrescribe un archivo existente
  await imageStore.save(imagePath, buffer, {
    contentType: `image/${img.format}`,
    cacheControl: config.image.cacheControl,
    metadata: { productId, imageVersion: String(version), sha256: img.sha256, publishedBy: String(actor.name) },
  });

  const catalogVersion = await db.runTransaction(async (tx) => {
    const [snap, metaSnap, viewSnap] = await Promise.all([tx.get(ref), tx.get(catalogMeta), tx.get(catalogView)]);
    const allProducts = viewStale(viewSnap, metaSnap) ? (await tx.get(products)).docs : null;
    const seen = snap.exists ? snap.get('imageVersion') : 0;
    if (seen !== version - 1) {
      throw new HttpError(409, 'version_conflict', 'El producto cambió durante la publicación; reintenta');
    }
    const data = {
      productId,
      imageVersion: version,
      // Sin URL en el catálogo: el almacén es privado y la app pide una URL firmada con App Check.
      // Borra la URL directa que guardaban versiones anteriores.
      imageUrl: FieldValue.delete(),
      imageStore: imageStore.provider,
      imagePath,
      imageSha256: img.sha256,
      imageWidth: img.width,
      imageHeight: img.height,
      imageBytes: img.bytes,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.name,
    };
    if (!snap.exists) data.status = 'active';
    if (nameIn) data.name = nameIn;
    if (channelsIn) data.channels = channelsIn;
    tx.set(ref, data, { merge: true });
    const cv = bumpCatalog(tx, metaSnap);
    writeView(tx, { viewSnap, metaSnap, allProducts, productId, version: cv,
      fields: publicFields({ ...(snap.exists ? snap.data() : {}), ...data }) });
    auditEntry(tx, {
      action: snap.exists ? 'publish_image' : 'create_product',
      productId,
      imageVersion: version,
      imagePath,
      sha256: img.sha256,
      bytes: img.bytes,
      catalogVersion: cv,
      actor,
    });
    return cv;
  });

  await writeCatalogFile(catalogVersion);
  const rc = await signal(catalogVersion);
  return { product: serialize(await ref.get()), catalogVersion, remoteConfig: rc };
}

/** Cambia nombre/canales/estado sin tocar la imagen. Retirar = status "retired", no se borra nada. */
export async function updateProduct({ productId, name, channels, status, actor }) {
  assertProductId(productId);
  const changes = {};
  const n = parseName(name);
  const c = parseChannels(channels);
  if (n) changes.name = n;
  if (c) changes.channels = c;
  if (status !== undefined) {
    if (!['active', 'retired'].includes(status)) throw new HttpError(400, 'invalid_status', 'status: active | retired');
    changes.status = status;
  }
  if (!Object.keys(changes).length) throw new HttpError(400, 'no_changes', 'Nada que actualizar');

  const ref = products.doc(productId);
  const catalogVersion = await db.runTransaction(async (tx) => {
    const [snap, metaSnap, viewSnap] = await Promise.all([tx.get(ref), tx.get(catalogMeta), tx.get(catalogView)]);
    if (!snap.exists) throw new HttpError(404, 'not_found', `No existe el producto ${productId}`);
    const allProducts = viewStale(viewSnap, metaSnap) ? (await tx.get(products)).docs : null;
    const diff = Object.fromEntries(
      Object.entries(changes).filter(([k, v]) => JSON.stringify(snap.get(k)) !== JSON.stringify(v)),
    );
    if (!Object.keys(diff).length) return null;
    const stamp = FieldValue.serverTimestamp();
    tx.update(ref, { ...diff, updatedAt: stamp, updatedBy: actor.name });
    const cv = bumpCatalog(tx, metaSnap);
    writeView(tx, { viewSnap, metaSnap, allProducts, productId, version: cv,
      fields: publicFields({ ...snap.data(), ...diff, updatedAt: stamp }) });
    const action = diff.status === 'retired' ? 'retire_product' : diff.status === 'active' ? 'reactivate_product' : 'update_product';
    auditEntry(tx, { action, productId, changes: diff, catalogVersion: cv, actor });
    return cv;
  });

  if (catalogVersion) await writeCatalogFile(catalogVersion);
  const rc = catalogVersion ? await signal(catalogVersion) : undefined;
  return { product: serialize(await ref.get()), catalogVersion, unchanged: catalogVersion === null, remoteConfig: rc };
}

export async function listProducts() {
  const snap = await products.orderBy('productId').get();
  return snap.docs.map(serialize);
}

export async function getProduct(productId) {
  assertProductId(productId);
  const snap = await products.doc(productId).get();
  return snap.exists ? serialize(snap) : null;
}

export async function listAudit({ productId, limit = 50 }) {
  let q = audit.orderBy('at', 'desc').limit(Math.min(Number(limit) || 50, 200));
  if (productId) {
    assertProductId(productId);
    q = audit.where('productId', '==', productId).limit(Math.min(Number(limit) || 50, 200));
  }
  const snap = await q.get();
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data(), at: d.get('at')?.toDate().toISOString() }));
  return rows.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
}

function serialize(snap) {
  const { imageUrl, ...d } = snap.data(); // la URL directa de versiones anteriores nunca sale del backend
  return { ...d, updatedAt: d.updatedAt?.toDate?.().toISOString() ?? null };
}
