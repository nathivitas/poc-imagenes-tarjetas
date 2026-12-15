// Dónde viven los archivos de imagen. Mismo contrato para ambos proveedores:
//   save(path, buffer, { contentType, cacheControl, metadata })  → nunca sobrescribe (409 si existe)
//   info(path) → { exists, cacheControl, contentType, bytes }
//   publicUrl(path) → URL directa sin firma (con el almacén privado no sirve; solo para pruebas y diagnóstico)
//   signedUrl(path, ttlSeconds) → URL firmada de solo lectura que caduca (null en el emulador)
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
    // URL firmada V4 de Cloud Storage: se firma con la clave de la cuenta de servicio, sin llamadas de red.
    // No pasa por storage.rules (que bloquean la lectura pública).
    async signedUrl(path, ttlSeconds) {
      if (config.storageEmulatorHost) return null; // el emulador no firma: el backend sirve la imagen
      const [url] = await bucket.file(path).getSignedUrl({ version: 'v4', action: 'read', expires: Date.now() + ttlSeconds * 1000 });
      return url;
    },
    async download(path) {
      const [buffer] = await bucket.file(path).download();
      const [m] = await bucket.file(path).getMetadata();
      return { buffer, contentType: m.contentType, cacheControl: m.cacheControl };
    },
  };
}

async function azureStore() {
  const { BlobServiceClient, BlobSASPermissions, SASProtocol, generateBlobSASQueryParameters } = await import('@azure/storage-blob');
  const { DefaultAzureCredential } = await import('@azure/identity');
  const { account, container, publicBaseUrl } = config.azure;
  if (!account) throw new Error('Falta AZURE_STORAGE_ACCOUNT');
  // Sin claves: identidad de Entra ID (az login en local; identidad administrada en Azure)
  const service = new BlobServiceClient(`https://${account}.blob.core.windows.net`, new DefaultAzureCredential());
  const cont = service.getContainerClient(container);
  const base = (publicBaseUrl || `https://${account}.blob.core.windows.net/${container}`).replace(/\/$/, '');
  const blobUrl = (path) => `${base}/${path.split('/').map(encodeURIComponent).join('/')}`;
  // SAS de delegación de usuario: se firma con una clave que entrega Entra ID (la cuenta no tiene
  // claves compartidas). La clave dura 6 horas y se reutiliza para muchas URL.
  let delegation = null;
  async function delegationKey(minValidMs) {
    const now = Date.now();
    if (!delegation || delegation.expiresAt - now < minValidMs) {
      const expiresOn = new Date(now + 6 * 3600_000);
      delegation = { key: await service.getUserDelegationKey(new Date(now - 5 * 60_000), expiresOn), expiresAt: expiresOn.getTime() };
    }
    return delegation.key;
  }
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
    publicUrl: blobUrl,
    async signedUrl(path, ttlSeconds) {
      const now = Date.now();
      const key = await delegationKey((ttlSeconds + 300) * 1000);
      const sas = generateBlobSASQueryParameters({
        containerName: container,
        blobName: path,
        permissions: BlobSASPermissions.parse('r'), // solo lectura de este archivo
        startsOn: new Date(now - 60_000), // tolera relojes desfasados
        expiresOn: new Date(now + ttlSeconds * 1000),
        protocol: SASProtocol.Https,
      }, key, account);
      return `${blobUrl(path)}?${sas}`;
    },
    async download(path) {
      const buffer = await cont.getBlobClient(path).downloadToBuffer();
      const p = await cont.getBlobClient(path).getProperties();
      return { buffer, contentType: p.contentType, cacheControl: p.cacheControl };
    },
  };
}

export const imageStore = await (config.imageStore === 'azure' ? azureStore() : firebaseStore());

/** Almacén de un proveedor concreto (p. ej. el de origen al migrar). Reutiliza el activo si coincide. */
export async function storeFor(provider) {
  if (provider === imageStore.provider) return imageStore;
  return provider === 'azure' ? azureStore() : firebaseStore();
}
