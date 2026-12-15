# PoC: imágenes centralizadas de tarjetas (Opción A, solo Firebase)

Prueba de concepto de la Opción A del documento *Imágenes centralizadas de tarjetas: comparativa Firebase vs Azure*.
El portal publica una foto, el Backend Canales la valida y la sube a Firebase, y la app web cambia la imagen en vivo, sin polling.

```
Portal (admin.html) ──HTTP──▶ Backend Canales (Node/Express, Admin SDK)
   simula PowerApps             ├─▶ Cloud Storage  cards/<id>/v<N>.png  (inmutable, Cache-Control 1 año)
                                ├─▶ Firestore      cardProducts/<id>  + auditLog + catalogMeta  (una transacción)
                                └─▶ Remote Config  catalog_version  (señal opcional)
App web (index.html) ◀── listener de Firestore (aviso en vivo) + descarga de la imagen versionada
```

## Estructura

| Ruta | Qué es |
|---|---|
| `backend/src/server.js` | API REST, sirve también las dos páginas web |
| `backend/src/catalog.js` | Validación de imagen, versionado, transacción del catálogo, auditoría |
| `backend/src/auth.js` | Identidad: `dev` (cabeceras) o `entra` (token Bearer de Entra ID con rol) |
| `backend/src/remoteConfig.js` | Publica `catalog_version` en Remote Config |
| `web/index.html` | **App web** (Canales Digitales): listener + caché persistente |
| `web/admin.html` | **Portal de publicación**: simula PowerApps |
| `firestore.rules`, `storage.rules` | Clientes solo leen; solo el backend escribe |
| `backend/scripts/` | seed, publicación por CLI, verificación de reglas, prueba E2E |

## API del Backend Canales

Todas requieren el rol `CardImages.Publish`.

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/api/cards` | Listado del catálogo (para el portal) |
| `POST` | `/api/cards/:productId/image` | `multipart/form-data`: `image`, `name`, `channels`. Crea el producto si no existe |
| `PATCH` | `/api/cards/:productId` | JSON `{ name?, channels? }` |
| `POST` | `/api/cards/:productId/retire` · `/reactivate` | Cambio de estado; nunca borra archivos |
| `GET` | `/api/audit?productId=` | Quién publicó qué y cuándo |

Validación de la imagen: formato real PNG, JPEG o WebP (no se confía en la extensión), ≤ 500 KB, ancho entre 600 y 2400 px, proporción de tarjeta ID-1 (1,586 ± 5 %). Si la foto es idéntica a la vigente, no se crea versión.

Contrato `cardProducts/<productId>`: `productId, name, status (active|retired), channels[], imageVersion, imageUrl, updatedAt` más `imagePath, imageSha256, imageWidth, imageHeight, imageBytes, updatedBy`.

## Archivos que no están en el repositorio

| Archivo | Qué es | Cómo obtenerlo |
|---|---|---|
| `.env` | Configuración del proyecto real | Copiar `.env.example`, o generarlo con `setup:real`, `setup:azure` y `setup:entra` |
| `service-account.json` | Clave del Admin SDK de Firebase (secreta) | Consola → Configuración → Cuentas de servicio → Generar nueva clave privada |
| Sesión de Azure | El backend sube a Blob con tu identidad | `az login` (con MFA) y un usuario con el rol *Storage Blob Data Contributor* en la cuenta |
| Sesión de Firebase CLI | Para desplegar reglas | `npx firebase login` |

## Con tu proyecto Firebase real

1. **Proyecto**: en la [consola](https://console.firebase.google.com), crea o elige un proyecto y pásalo al plan **Blaze**, que Cloud Storage exige. Configura una alerta de presupuesto.
2. **Activar servicios**: *Firestore Database* (modo producción, misma región que Storage) y *Storage*. Remote Config no necesita activarse.
3. **Clave del backend**: *Configuración del proyecto → Cuentas de servicio → Generar nueva clave privada*. Guárdala como `./service-account.json`; está en `.gitignore`, así que no se sube nunca.
4. En esta carpeta:
   ```bash
   npx firebase login                      # abre el navegador
   npm run setup:real -- <tu-project-id>   # registra la app web y escribe .env
   npm run deploy:rules -- --project <tu-project-id>
   npm run seed                            # 3 tarjetas de prueba
   npm start                               # sin recarga automática; npm run dev la activa
   ```
5. Abre dos ventanas lado a lado:
   - App web: http://localhost:3000/
   - Portal: http://localhost:3000/admin.html, donde publicas, retiras o cambias el rol a `Viewer` para ver el 403

Verificaciones automáticas contra el proyecto real: `npm run check:rules` y `npm run test:e2e`. Esta última mide la latencia real de publicación a aviso.

## Solo con emuladores (sin cuenta)

```bash
npm run poc:emu                                    # seed + reglas + E2E, todo automático
# o interactivo, en dos terminales:
npm run emulators   /   npm run start:emu          # UI de emuladores: http://localhost:4000
```
Remote Config no tiene emulador; en ese modo el panel queda "no configurado".

## Inicio de sesión con Entra ID (portal)

`npm run setup:entra` registra la app `poc-tarjetas-portal` en Entra ID. Un solo registro cumple dos papeles: es la SPA del portal y es la API del backend.

- **Scope** `api://<appId>/access_as_user`. **App role** `CardImages.Publish`.
- **Solo usuarios asignados** pueden iniciar sesión; el script asigna el rol al usuario de `az`.
- **`.env`**: el script deja `AUTH_MODE=entra`, `ENTRA_TENANT_ID` y `ENTRA_CLIENT_ID`/`ENTRA_AUDIENCE`.

Flujo:

1. En el portal, "Iniciar sesión con Microsoft" (MSAL v5, popup; la respuesta vuelve por `auth-redirect.html`).
2. MSAL obtiene un token v2 para el scope y lo envía como `Authorization: Bearer`.
3. El backend valida firma (JWKS de Entra ID), emisor, audiencia y que el token traiga el rol. Guarda en la auditoría quién publicó (`source: entra`).

Para dar acceso a otra persona: Entra ID → Aplicaciones empresariales → `poc-tarjetas-portal` → Usuarios y grupos → asignar el rol.

Para la PoC, Azure CLI está preautorizado como cliente. Así los scripts y pruebas obtienen un token sin navegador:
```bash
export ACCESS_TOKEN=$(az account get-access-token --scope "api://<appId>/access_as_user" --query accessToken -o tsv)
npm run publish -- tarjeta-oro --demo
```
Quitarlo antes de producción: registro de la app → Exponer una API → Aplicaciones cliente autorizadas.

En producción, PowerApps usa un conector personalizado con OAuth 2.0 contra el mismo registro y envía el mismo token. Para volver a la identidad simulada, poner `AUTH_MODE=dev` en `.env`.

## Cobertura de los escenarios de la PoC

| # | Escenario | Dónde se verifica |
|---|---|---|
| 1 | Publicar con la app abierta | `test:e2e` (mide el tiempo) y las páginas en vivo |
| 2 | Paso de v1 a v2 | `test:e2e` (URL versionada, la app solo cambia la imagen si cambia `imageVersion`) |
| 3 | Retirar un producto | `test:e2e` (desaparece en vivo y el archivo sigue en Storage) |
| 4 | Publicar con la app cerrada | Manual: cerrar la pestaña, publicar y reabrir |
| 5 | Sin conexión | Manual: DevTools → Offline y recargar (persistencia de Firestore activada) |
| 6 | Escribir desde un cliente | `check:rules` |
| 7 | Sin App Check | Manual, con un proyecto real: definir `APP_CHECK_SITE_KEY` y revisar las métricas en modo monitoreo |
| 8 | La web refleja el cambio | Página `/` |
| 9 | Rama B | Fuera del alcance de este repositorio |

Pendiente: la app móvil (Android, iOS o Flutter). Usa el mismo catálogo y las mismas URLs; solo cambia el SDK.
