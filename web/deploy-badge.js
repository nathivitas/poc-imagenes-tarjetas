// Identifica el despliegue en el portal y en la app: color, etiqueta y título de la pestaña.
// Lo decide IMAGE_STORE del backend (azure | firebase), vía /firebase-config.js.
import { imageStore, catalogCollection, catalogDoc } from '/firebase-config.js';
import { catalogMode, LABEL } from '/catalog-mode.js';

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
// En la app se muestra además el escenario de lectura del catálogo (el portal no lo usa)
const isApp = Boolean(document.getElementById('grid'));
badge.querySelector('span').textContent = isApp
  ? `${store.detail} · ${LABEL[catalogMode]}`
  : `${store.detail} · catálogo ${catalogCollection}`;
if (isApp) document.title = `${document.title} · ${catalogMode === 'remoteconfig' ? 'Remote Config' : catalogMode === 'collection' ? 'colección' : 'documento'}`;
document.querySelector('header h1')?.before(badge);
