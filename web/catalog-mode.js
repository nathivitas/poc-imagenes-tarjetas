// Modo del catálogo de esta página: el de CATALOG_MODE del backend, o el de la URL para probar
// escenarios lado a lado (?modo=documento | remoteconfig | coleccion). Solo cambia qué lee la app:
// el backend escribe siempre todas las formas y las protecciones son las mismas.
import { catalogMode as serverMode } from '/firebase-config.js';

const FROM_URL = { documento: 'document', document: 'document', remoteconfig: 'remoteconfig', coleccion: 'collection', collection: 'collection' };
export const URL_NAME = { document: 'documento', remoteconfig: 'remoteconfig', collection: 'coleccion' };
export const LABEL = {
  document: 'Firestore · documento único',
  remoteconfig: 'Remote Config + archivo de catálogo',
  collection: 'Firestore · colección',
};
const requested = new URLSearchParams(location.search).get('modo');
export const catalogMode = FROM_URL[requested] ?? serverMode;
export const fromUrl = Boolean(FROM_URL[requested]);
export { serverMode };
