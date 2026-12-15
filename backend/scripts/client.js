// SDK cliente de Firebase (el mismo que usan las apps). Con *_EMULATOR_HOST va a los emuladores;
// sin ellos usa el proyecto real con la config web de .env.
import { initializeApp } from 'firebase/app';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getStorage, connectStorageEmulator } from 'firebase/storage';

export function clientSdk() {
  const e = process.env;
  const app = initializeApp({
    apiKey: e.FIREBASE_WEB_API_KEY ?? 'demo-key',
    appId: e.FIREBASE_WEB_APP_ID,
    projectId: e.FIREBASE_PROJECT_ID ?? 'demo-tarjetas',
    storageBucket: e.STORAGE_BUCKET,
  }, `client-${Date.now()}`);
  const db = getFirestore(app);
  const storage = getStorage(app);
  if (e.FIRESTORE_EMULATOR_HOST) {
    const [h, p] = e.FIRESTORE_EMULATOR_HOST.split(':');
    connectFirestoreEmulator(db, h, Number(p));
  }
  if (e.FIREBASE_STORAGE_EMULATOR_HOST) {
    const [h, p] = e.FIREBASE_STORAGE_EMULATOR_HOST.split(':');
    connectStorageEmulator(storage, h, Number(p));
  }
  return { app, db, storage };
}
