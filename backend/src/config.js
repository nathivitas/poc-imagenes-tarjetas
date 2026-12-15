const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  projectId: env.FIREBASE_PROJECT_ID ?? 'demo-tarjetas',
  bucket: env.STORAGE_BUCKET ?? 'demo-tarjetas.appspot.com',
  storageEmulatorHost: env.FIREBASE_STORAGE_EMULATOR_HOST || null,
  port: num(env.PORT, 3000),

  authMode: env.AUTH_MODE ?? 'dev',
  entra: {
    tenantId: env.ENTRA_TENANT_ID ?? '',
    audience: env.ENTRA_AUDIENCE ?? '',
    clientId: env.ENTRA_CLIENT_ID ?? env.ENTRA_AUDIENCE ?? '',
    publishRole: env.ENTRA_PUBLISH_ROLE ?? 'CardImages.Publish',
  },

  image: {
    maxBytes: num(env.MAX_IMAGE_BYTES, 512_000),
    minWidth: num(env.MIN_IMAGE_WIDTH, 600),
    maxWidth: num(env.MAX_IMAGE_WIDTH, 2400),
    aspectRatio: num(env.CARD_ASPECT_RATIO, 1.586),
    aspectTolerance: num(env.CARD_ASPECT_TOLERANCE, 0.05),
    formats: ['png', 'jpeg', 'webp'],
    // Nombre versionado = contenido inmutable → caché de un año en dispositivo y navegador
    cacheControl: 'public, max-age=31536000, immutable',
  },

  // Config pública del SDK web (no es secreta; la protegen las reglas y App Check)
  web: {
    apiKey: env.FIREBASE_WEB_API_KEY ?? 'demo-key',
    authDomain: env.FIREBASE_AUTH_DOMAIN ?? `${env.FIREBASE_PROJECT_ID ?? 'demo-tarjetas'}.firebaseapp.com`,
    projectId: env.FIREBASE_PROJECT_ID ?? 'demo-tarjetas',
    storageBucket: env.STORAGE_BUCKET ?? 'demo-tarjetas.appspot.com',
    messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID ?? '',
    appId: env.FIREBASE_WEB_APP_ID ?? '1:000000000000:web:demo',
  },

  // firebase = Cloud Storage for Firebase (requiere Blaze) · azure = Azure Blob Storage
  imageStore: env.IMAGE_STORE ?? 'firebase',
  // Prefijo de las colecciones de Firestore: cada despliegue (p. ej. azure_) tiene su propio catálogo
  catalogPrefix: env.CATALOG_PREFIX ?? '',
  azure: {
    account: env.AZURE_STORAGE_ACCOUNT ?? '',
    container: env.AZURE_STORAGE_CONTAINER ?? 'card-images',
    // Mañana: URL de Front Door. Hoy: vacío = https://<cuenta>.blob.core.windows.net/<contenedor>
    publicBaseUrl: env.IMAGE_PUBLIC_BASE_URL ?? '',
  },

  // Acceso a las imágenes: almacén privado + URL firmadas que caducan, entregadas solo a la app
  imageAccess: {
    ttlSeconds: num(env.SIGNED_URL_TTL_SECONDS, 600),
    // App Check en GET /images/url: enforce (rechaza sin token) | monitor (solo registra) | off
    appCheck: env.IMAGE_APPCHECK || (env.APP_CHECK_SITE_KEY ? 'enforce' : 'off'),
    // Solicitudes de URL por minuto y por IP
    ratePerMinute: num(env.IMAGE_RATE_PER_MINUTE, 120),
  },

  channels: ['persona', 'empresas'],
  remoteConfigEnabled: env.REMOTE_CONFIG_ENABLED === 'true',
  // Qué escuchan las apps:
  //   document     = un solo documento de Firestore con todo el catálogo (1 lectura por apertura)
  //   collection   = la colección de productos de Firestore (1 lectura por producto)
  //   remoteconfig = sin Firestore: Remote Config avisa la versión y la app pide catalog/v<N>.json al backend
  //                  (escenarios A2 y B; requiere REMOTE_CONFIG_ENABLED=true)
  // El backend escribe siempre todas las formas: cambiar de modo no requiere migración.
  catalogMode: ['collection', 'remoteconfig'].includes(env.CATALOG_MODE) ? env.CATALOG_MODE : 'document',
};
