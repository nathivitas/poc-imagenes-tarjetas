import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getRemoteConfig } from 'firebase-admin/remote-config';
import { config } from './config.js';

// Con emuladores no se necesitan credenciales. Contra un proyecto real:
// - FIREBASE_SERVICE_ACCOUNT_JSON: contenido del JSON de la cuenta de servicio (secreto en Azure Container Apps)
// - si no, Application Default Credentials (GOOGLE_APPLICATION_CREDENTIALS o identidad del runtime)
const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const app = getApps()[0] ?? initializeApp({
  projectId: config.projectId,
  storageBucket: config.bucket,
  ...(serviceAccount ? { credential: cert(JSON.parse(serviceAccount)) } : {}),
});

export const db = getFirestore(app);
// Solo se inicializa si se usa Cloud Storage (IMAGE_STORE=firebase)
export const bucket = config.imageStore === 'firebase'
  ? (await import('firebase-admin/storage')).getStorage(app).bucket()
  : null;
export const remoteConfig = () => getRemoteConfig(app);
export const appCheck = async () => (await import('firebase-admin/app-check')).getAppCheck(app);
