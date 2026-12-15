import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getRemoteConfig } from 'firebase-admin/remote-config';
import { config } from './config.js';

// Con emuladores no se necesitan credenciales. Contra un proyecto real se usan las
// Application Default Credentials (GOOGLE_APPLICATION_CREDENTIALS o identidad del runtime).
const app = getApps()[0] ?? initializeApp({ projectId: config.projectId, storageBucket: config.bucket });

export const db = getFirestore(app);
// Solo se inicializa si se usa Cloud Storage (IMAGE_STORE=firebase)
export const bucket = config.imageStore === 'firebase'
  ? (await import('firebase-admin/storage')).getStorage(app).bucket()
  : null;
export const remoteConfig = () => getRemoteConfig(app);
