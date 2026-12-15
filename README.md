# PoC: imágenes centralizadas de tarjetas con actualización en vivo

Un **portal** publica la foto de una tarjeta. El **Backend Canales** la valida y la guarda en **Azure Blob Storage**, y actualiza el catálogo en **Firestore**. La **app** cambia la imagen en pantalla al instante, sin polling.

```
Portal (admin.html) ──token Entra ID──▶ Backend Canales (Node/Express)
  simula PowerApps                        ├─▶ Azure Blob Storage   cards/<id>/v<N>-<huella>.webp  (inmutable, caché 1 año)
                                          ├─▶ Firestore            catálogo + auditoría (una transacción)
                                          └─▶ Remote Config        catalog_version (señal)
App (index.html) ◀── aviso en vivo por listener de Firestore ── descarga solo la versión nueva desde Blob
```

Esta guía está escrita para **Windows 10/11 con PowerShell**. Todos los comandos se ejecutan desde la carpeta del proyecto.

---

## 1. Instalar los requisitos (una sola vez)

Abre **PowerShell** y ejecuta:

```powershell
winget install -e --id OpenJS.NodeJS.LTS      # Node.js 22 o superior
winget install -e --id Git.Git
winget install -e --id Microsoft.AzureCLI
```

**Cierra y vuelve a abrir PowerShell** para que reconozca los comandos nuevos. Luego verifica:

```powershell
node -v     # debe mostrar v22.x o superior
git --version
az version
```

Permite que PowerShell ejecute `npm` y `npx`. Es necesario una sola vez; sin esto aparece el error *"la ejecución de scripts está deshabilitada"*:

```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

> Opcional, solo para el modo sin nube (sección 8): `winget install -e --id Microsoft.OpenJDK.21`

## 2. Descargar el proyecto e instalar dependencias

```powershell
cd $HOME\Documents
git clone https://github.com/nathivitas/poc-imagenes-tarjetas.git
cd poc-imagenes-tarjetas
npm install
```

## 3. Copiar los dos archivos que no están en el repositorio

Copia estos dos archivos a la carpeta `poc-imagenes-tarjetas` por un canal seguro: unidad compartida o USB, nunca por git ni por correo.

| Archivo | Qué es | Si no lo tienes |
|---|---|---|
| `service-account.json` | Clave **secreta** del backend para escribir en Firestore | Consola de Firebase → ⚙ Configuración del proyecto → Cuentas de servicio → **Generar nueva clave privada**. Renómbrala a `service-account.json` |
| `.env` | Toda la configuración: proyecto, Azure, Entra ID | Se genera con los comandos del paso 5 |

## 4. Iniciar sesión (cada persona en su equipo)

```powershell
npx firebase login
```
Responde `n` a la pregunta de estadísticas; se abre el navegador para entrar con la cuenta de Google del proyecto.

```powershell
az login --tenant <TENANT_ID> --scope https://management.core.windows.net//.default
az login --tenant <TENANT_ID> --scope https://storage.azure.com//.default
az login --tenant <TENANT_ID> --scope https://graph.microsoft.com//.default
```
- `<TENANT_ID>` es el valor de `ENTRA_TENANT_ID` en `.env`.
- Cada comando abre el navegador y pide el segundo factor (MFA).
- El de **storage** es el que usa el backend para subir imágenes. Los otros dos solo se necesitan para los scripts de configuración del paso 5.
- Si pregunta por la suscripción, elige la que tiene el grupo de recursos `rg-poc-tarjetas`.

## 5. Generar `.env` (solo si no lo copiaste)

```powershell
Copy-Item .env.example .env
npm run setup:real -- <project-id-de-firebase>    # proyecto Firebase y app web
npm run setup:azure                               # cuenta de almacenamiento y contenedor
npm run setup:entra                               # inicio de sesión del portal con Entra ID
npm run setup:appcheck                            # App Check para la app (usa la sesión de npx firebase login)
```

Los tres scripts se pueden repetir sin riesgo: si los recursos ya existen, los reutilizan y no crean nada nuevo. `setup:azure` acepta `-- --subscription <id> --region eastus2 --group rg-poc-tarjetas`.

## 6. Primera vez en un proyecto nuevo: reglas y datos de prueba

Omite este paso si el proyecto ya está funcionando.

```powershell
npx firebase deploy --only firestore:rules --project <project-id>
npm run seed          # carga 3 tarjetas de prueba
```

## 7. Ejecutar la demo

```powershell
npm start
```

Deja esa ventana abierta y abre en el navegador, lado a lado:

- **Portal**: http://localhost:3000/admin.html
- **App**: http://localhost:3000/

En el portal:

1. **Iniciar sesión con Microsoft**. Si el navegador bloquea la ventana emergente, permite *pop-ups* para `localhost:3000`.
2. En *Producto* escribe `tarjeta-oro`, luego **Generar diseño de prueba** y **Publicar**.
3. En la app, la tarjeta parpadea y cambia de imagen sin recargar. El registro de la derecha muestra la latencia.
4. **Retirar** o **Reactivar** una tarjeta del catálogo: desaparece o reaparece en vivo.

Para detener el backend: `Ctrl + C`.

### Verificaciones automáticas

```powershell
npm run check:rules    # las apps solo leen; nadie escribe sin identidad
npm run test:e2e       # publica, retira, valida errores y mide la latencia real
```

## 8. Modo sin nube (emuladores, opcional)

Corre todo en local, sin cuentas ni costos. Requiere Java 21.

```powershell
npm run poc:emu        # seed + reglas + prueba E2E, automático
```

En modo interactivo hacen falta dos ventanas de PowerShell: `npm run emulators` en una y `npm run start:emu` en la otra. La interfaz de los emuladores queda en http://localhost:4000.

---

## Si quien ejecuta es otra persona

Cada servicio necesita que le den acceso a su cuenta:

| Servicio | Quién da el acceso | Dónde |
|---|---|---|
| Firebase | Propietario del proyecto | Consola de Firebase → ⚙ → Usuarios y permisos → Agregar miembro |
| Azure Blob | Propietario de la suscripción | Portal de Azure → cuenta `sttarjetas…` → Control de acceso (IAM) → rol **Storage Blob Data Contributor** |
| Portal (Entra ID) | Administrador del tenant | Entra ID → Aplicaciones empresariales → `poc-tarjetas-portal` → Usuarios y grupos → rol `CardImages.Publish` |

Con `service-account.json` y `.env` copiados, la otra persona solo necesita el acceso a **Azure Blob** y al **portal**. La clave cubre Firestore.

## Problemas frecuentes en Windows

| Síntoma | Solución |
|---|---|
| `npx : no se puede cargar el archivo ... la ejecución de scripts está deshabilitada` | `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned` |
| `'az' no se reconoce como un comando` | Cerrar y abrir PowerShell después de instalar la Azure CLI |
| `AADSTS50076 ... multi-factor authentication` | Repetir los `az login --tenant ... --scope ...` del paso 4 |
| Al publicar: `AuthorizationPermissionMismatch` (403 de Azure) | Falta el rol **Storage Blob Data Contributor**, o se asignó hace menos de 5 minutos |
| `EADDRINUSE :3000` | Ya hay un backend corriendo. Ciérralo o usa otro puerto: `$env:PORT=3001; npm start`. Con otro puerto, registra su URL de redirección con `npm run setup:entra -- --port 3001` |
| Windows Defender pregunta por Node.js | Permitir en **redes privadas** |
| La app dice "desde caché / sin conexión" | Revisa la conexión o el proxy corporativo: Firestore necesita salida a `firestore.googleapis.com:443` |
| El portal dice "Inicia sesión con Microsoft" después de publicar | El token venció: vuelve a iniciar sesión |
| La app muestra **App Check: sin token** | El dominio no está permitido en la clave (`npm run setup:appcheck -- --domain <dominio>`), o un bloqueador de anuncios impide cargar reCAPTCHA |
| `413 · La imagen supera el máximo de 500 KB` | Exporta la imagen en WebP o JPEG, o sube `MAX_IMAGE_BYTES` en `.env` |

---

## Referencia

### Estructura

| Ruta | Qué es |
|---|---|
| `backend/src/server.js` | API REST; sirve también el portal y la app |
| `backend/src/catalog.js` | Validación de la imagen, versionado, transacción del catálogo y auditoría |
| `backend/src/imageStore.js` | Almacenamiento: `azure` (Blob) o `firebase` (Cloud Storage, requiere plan Blaze) |
| `backend/src/auth.js` | Identidad: `entra` (token Bearer con rol) o `dev` (cabeceras simuladas) |
| `backend/src/remoteConfig.js` | Publica `catalog_version` en Remote Config |
| `web/admin.html` | Portal de publicación, con inicio de sesión MSAL |
| `web/index.html` | App cliente: listener de Firestore y caché persistente |
| `firestore.rules`, `storage.rules` | Los clientes solo leen el catálogo; solo el backend escribe |
| `backend/scripts/` | Configuración (`setup-*`), `seed`, `publish`, `check-rules`, `e2e` |

### API del Backend Canales

Todas las rutas requieren un token de Entra ID con el rol `CardImages.Publish`.

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/api/cards` | Catálogo, para el portal |
| `POST` | `/api/cards/:productId/image` | `multipart/form-data` con `image`, `name` y `channels`. Crea el producto si no existe |
| `PATCH` | `/api/cards/:productId` | JSON `{ name?, channels? }` |
| `POST` | `/api/cards/:productId/retire` · `/reactivate` | Cambia el estado; nunca borra archivos |
| `GET` | `/api/audit?productId=` | Quién publicó qué y cuándo |

Reglas de imagen:

- Formato real PNG, JPEG o WebP: se revisa el contenido, no la extensión.
- Peso de hasta 500 KB.
- Ancho entre 600 y 2400 px.
- Proporción de tarjeta: 1,586 ± 5 %.
- Si la foto es idéntica a la vigente, no se crea una versión nueva.

### Contrato del catálogo (`cardProducts/<productId>`)

`productId, name, status (active|retired), channels[], imageVersion, imageUrl, updatedAt`, más `imagePath, imageSha256, imageWidth, imageHeight, imageBytes, imageStore, updatedBy`.

### Variables de `.env`

Ver `.env.example`. Las principales:

- `IMAGE_STORE=azure` y `AZURE_STORAGE_ACCOUNT`: dónde se guardan las imágenes.
- `AUTH_MODE=entra`, `ENTRA_TENANT_ID` y `ENTRA_CLIENT_ID`: inicio de sesión del portal.
- `GOOGLE_APPLICATION_CREDENTIALS=./service-account.json`: clave del backend.
- `IMAGE_PUBLIC_BASE_URL`: vacía hoy. Con Front Door, se pone su URL y no cambia el código.

### Seguridad de la PoC

- La cuenta de Azure tiene las **claves compartidas desactivadas**: solo se accede con identidad de Entra ID.
- El contenedor permite leer una imagen conociendo su URL, pero no listar el contenido ni escribir.
- **Nombres no adivinables**: cada archivo se llama `v<N>-<huella>.<ext>`, con 32 caracteres hexadecimales (128 bits) del SHA-256 de la imagen. Conocer el producto y la versión no basta para deducir la URL; `test:e2e` lo verifica. Así no se puede ver el arte de una tarjeta antes de que el catálogo la publique.
- Si hay imágenes publicadas con el esquema antiguo (`vN.ext`), `npm run migrate:images` las vuelve a publicar como una versión nueva con nombre no adivinable. El mismo comando mueve las imágenes vigentes entre Azure y Firebase cuando cambia `IMAGE_STORE`. Las apps reciben el cambio en vivo. Los archivos antiguos no se borran.
- Lectura pública por URL: es aceptable para arte de marketing. Si Seguridad exige un contenedor privado, ver la Opción B (Front Door Premium con Private Link); solo cambia `IMAGE_PUBLIC_BASE_URL`.
- Azure CLI está **preautorizado** como cliente de la API para obtener tokens de prueba sin navegador:
  ```powershell
  $env:ACCESS_TOKEN = az account get-access-token --scope "api://<ENTRA_CLIENT_ID>/access_as_user" --query accessToken -o tsv
  npm run publish -- tarjeta-oro --demo
  ```
  Antes de producción hay que quitarlo: registro de la app → Exponer una API → Aplicaciones cliente autorizadas.

### App Check

`npm run setup:appcheck` deja App Check listo para la app web:

1. Habilita las APIs de reCAPTCHA Enterprise y de App Check.
2. Crea la clave `poc-tarjetas-web` para `localhost`, de tipo puntuación e invisible para el usuario.
3. Registra la clave para la app web.
4. Escribe `APP_CHECK_SITE_KEY` en `.env`.

La app obtiene un token antes de leer Firestore y muestra el estado en el panel: **App Check · verificado ✓**.

- **Modo monitoreo** (el de la PoC): Firestore registra las solicitudes verificadas y no verificadas, pero no bloquea ninguna. Las métricas están en Consola de Firebase → App Check → APIs.
- **Modo aplicación**: `npm run setup:appcheck -- --enforce` rechaza las solicitudes sin token. Ojo: `check:rules` y `test:e2e` dejarían de funcionar contra el proyecto real, porque corren desde Node sin App Check. Para volver: ejecutar `setup:appcheck` sin `--enforce`.
- Para un dominio real: `npm run setup:appcheck -- --domain canales.banco.com`.
- App Check protege los servicios de Firebase (Firestore). **No protege las imágenes en Azure Blob**: para eso hacen falta los nombres no adivinables, o Front Door con WAF.

### Cobertura de los escenarios de la PoC

| # | Escenario | Dónde se verifica |
|---|---|---|
| 1 | Publicar con la app abierta | `test:e2e` (mide el tiempo) y la demo |
| 2 | Paso de v1 a v2 | `test:e2e`: la URL es versionada y la app solo descarga si cambia `imageVersion` |
| 3 | Retirar un producto | `test:e2e`: desaparece en vivo y el archivo sigue en el storage |
| 4 | Publicar con la app cerrada | Manual: cerrar la pestaña, publicar y reabrir |
| 5 | Sin conexión | Manual: DevTools → Network → Offline y recargar |
| 6 | Escribir desde un cliente | `check:rules` |
| 7 | Solicitud sin App Check | `check:rules` y `test:e2e` usan el SDK desde Node, sin App Check: aparecen como **no verificadas** en las métricas. La app web aparece como verificada |
| 8 | La web refleja el cambio | La demo |
| 9 | Rama B (Front Door) | Pendiente: solo cambia `IMAGE_PUBLIC_BASE_URL` |
