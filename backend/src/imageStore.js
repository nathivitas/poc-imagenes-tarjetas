// Dónde viven los archivos de imagen. Mismo contrato para ambos proveedores:
//   save(path, buffer, { contentType, cacheControl, metadata })  → nunca sobrescribe (409 si existe)
//   info(path) → { exists, cacheControl, contentType, bytes }
//   publicUrl(path) → URL que guardan el catálogo y las apps
import { config } from './config.js';
import { HttpError } from './errors.js';

const asciiSafe = (v) => (/^[\x20-\x7e]*$/.test(String(v)) ? String(v) : encodeURIComponent(String(v)));
const conflict = () => new HttpError(409, 'version_conflict', 'Otra publicación tomó esta versión; reintenta');

async function firebaseStore() {
  const { bucket } = await import('./firebase.js');
  const base = config.storageEmulatorHost ? `http://${config.storageEmulatorHost}` : 'https://firebasestorage.googleapis.com';
  return {
    provider: 'firebase',
    location: `gs://${config.bucket}`,
    async save(path, buffer, { contentType, cacheControl, metadata }) {
      try {
        await bucket.file(path).save(buffer, {
          resumable: false,
          contentType,
          preconditionOpts: { ifGenerationMatch: 0 }, // solo si no existe
          metadata: { cacheControl, metadata },
        });
      } catch (err) {
        if (err.code === 412) throw conflict();
        throw err;
      }
    },
    async info(path) {
      const file = bucket.file(path);
      const [exists] = await file.exists();
      if (!exists) return { exists };
      const [m] = await file.getMetadata();
      return { exists, cacheControl: m.cacheControl, contentType: m.contentType, bytes: Number(m.size) };
    },
    publicUrl: (path) => `${base}/v0/b/${config.bucket}/o/${encodeURIComponent(path)}?alt=media`,
  };
}

async function azureStore() {
  const { BlobServiceClient } = await import('@azure/storage-blob');
  const { DefaultAzureCredential } = await import('@azure/identity');
  const { account, container, publicBaseUrl } = config.azure;
  if (!account) throw new Error('Falta AZURE_STORAGE_ACCOUNT');
  // Sin claves: identidad de Entra ID (az login en local; identidad administrada en Azure)
  const service = new BlobServiceClient(`https://${account}.blob.core.windows.net`, new DefaultAzureCredential());
  const cont = service.getContainerClient(container);
  const base = (publicBaseUrl || `https://${account}.blob.core.windows.net/${container}`).replace(/\/$/, '');
  return {
    provider: 'azure',
    location: `${account}/${container}`,
    async save(path, buffer, { contentType, cacheControl, metadata }) {
      try {
        await cont.getBlockBlobClient(path).uploadData(buffer, {
          blobHTTPHeaders: { blobContentType: contentType, blobCacheControl: cacheControl },
          // Los metadatos de Azure viajan como cabeceras HTTP: solo ASCII (se codifican tildes, ñ, etc.)
          metadata: Object.fromEntries(Object.entries(metadata).map(([k, v]) => [k.toLowerCase(), asciiSafe(v)])),
          conditions: { ifNoneMatch: '*' }, // solo si no existe
        });
      } catch (err) {
        if (err.statusCode === 409 || err.code === 'BlobAlreadyExists') throw conflict();
        throw err;
      }
    },
    async info(path) {
      try {
        const p = await cont.getBlobClient(path).getProperties();
        return { exists: true, cacheControl: p.cacheControl, contentType: p.contentType, bytes: p.contentLength };
      } catch (err) {
        if (err.statusCode === 404) return { exists: false };
        throw err;
      }
    },
    publicUrl: (path) => `${base}/${path.split('/').map(encodeURIComponent).join('/')}`,
  };
}

export const imageStore = await (config.imageStore === 'azure' ? azureStore() : firebaseStore());
