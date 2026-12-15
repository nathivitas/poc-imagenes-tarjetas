// Identifica el despliegue en el portal y en la app: color, etiqueta y título de la pestaña.
// Lo decide IMAGE_STORE del backend (azure | firebase), vía /firebase-config.js.
import { imageStore, catalogCollection, catalogDoc } from '/firebase-config.js';

const STORES = {
  azure: { tag: 'AZURE', detail: 'Imágenes en Azure Blob Storage' },
  firebase: { tag: 'FIREBASE', detail: 'Imágenes en Cloud Storage for Firebase' },
};
const store = STORES[imageStore] ?? { tag: imageStore.toUpperCase(), detail: imageStore };

document.body.classList.add(`store-${imageStore}`);
document.title = `[${store.tag}] ${document.title}`;

const badge = document.createElement('div');
badge.className = 'store-badge';
badge.title = `Catálogo: colección ${catalogCollection}; las apps escuchan el documento ${catalogDoc}`;
badge.innerHTML = '<b></b><span></span>';
badge.querySelector('b').textContent = store.tag;
badge.querySelector('span').textContent = `${store.detail} · catálogo ${catalogCollection}`;
document.querySelector('header h1')?.before(badge);
