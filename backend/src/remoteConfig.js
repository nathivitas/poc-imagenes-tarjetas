import { remoteConfig } from './firebase.js';
import { config } from './config.js';

// Un parámetro por catálogo: catalog_version (Firebase) o azure_catalog_version (Azure)
export const PARAM = `${config.catalogPrefix}catalog_version`;

/**
 * Publica la versión del catálogo en Remote Config (señal en tiempo real).
 * Nunca baja el número: si otra publicación ya dejó una versión mayor, no hace nada.
 * Best-effort: el catálogo en Firestore ya está confirmado cuando se llama.
 */
export async function publishCatalogVersion(version) {
  if (!config.remoteConfigEnabled) return { skipped: true };

  for (let attempt = 1; attempt <= 3; attempt++) {
    const rc = remoteConfig();
    const template = await rc.getTemplate();
    const current = Number(template.parameters[PARAM]?.defaultValue?.value ?? 0);
    if (current >= version) return { skipped: true, current };

    template.parameters[PARAM] = {
      defaultValue: { value: String(version) },
      valueType: 'NUMBER',
      description: 'Versión del catálogo de tarjetas. La escribe solo el Backend Canales.',
    };
    try {
      await rc.publishTemplate(template); // usa el ETag del template: falla si alguien publicó antes
      return { published: version };
    } catch (err) {
      if (attempt === 3 || !/etag|version mismatch|precondition/i.test(String(err.message))) throw err;
    }
  }
}
