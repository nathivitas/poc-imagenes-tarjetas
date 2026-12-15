# PoC: imágenes centralizadas de tarjetas con actualización en vivo

Un **portal** publica la foto de una tarjeta. El **Backend Canales** la valida, la guarda en **Cloud Storage de Firebase** o en **Azure Blob Storage** (se elige con `IMAGE_STORE`) y actualiza el catálogo en **Firestore**. La **app web** y la **app Flutter** cambian la imagen en pantalla al instante, sin polling.

Los resultados, costos, comparativa y escalabilidad están en el informe [docs/resultados-poc.html](docs/resultados-poc.html), también en PDF en [docs/](docs/).

```
Portal (admin.html) ──token Entra ID──▶ Backend Canales (Node/Express)
  simula PowerApps                        ├─▶ Imágenes             cards/<id>/v<N>-<huella>.webp  (inmutable, caché 1 año)
                                          │     IMAGE_STORE=firebase (Cloud Storage) | azure (Blob)
                                          ├─▶ Firestore            catálogo + auditoría (una transacción)
                                          └─▶ Remote Config        catalog_version (señal)
App web (index.html) y app Flutter (mobile/)
  ◀── aviso en vivo por listener de Firestore ── descargan solo la versión nueva de la imagen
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

> Opcionales:
> - App Flutter (sección 7.1): instalar el SDK de Flutter siguiendo https://docs.flutter.dev/get-started/install/windows y tener Google Chrome. Verificar con `flutter doctor`.
> - Modo sin nube (sección 8): `winget install -e --id Microsoft.OpenJDK.21`

## 2. Descargar el proyecto e instalar dependencias

> **No pongas el proyecto en una carpeta sincronizada** (OneDrive, iCloud Drive, Dropbox, Google Drive). En Windows, OneDrive suele sincronizar *Documentos* y *Escritorio*; en Mac, iCloud sincroniza *Escritorio* y *Documentos*. Dos motivos:
> - **Seguridad:** `service-account.json` y `.env` se subirían a la nube personal.
> - **Fallos:** el servicio de sincronización deja archivos como marcadores vacíos y `npm`, `git` y el backend fallan o se cuelgan (ver *Problemas frecuentes*).
>
> Usa una carpeta local como `C:\dev` (Windows) o `~/dev` (Mac).

```powershell
New-Item -ItemType Directory -Force C:\dev | Out-Null
cd C:\dev
git clone https://github.com/nathivitas/poc-imagenes-tarjetas.git
cd poc-imagenes-tarjetas
npm install
```

## 3. Copiar los dos archivos que no están en el repositorio

Copia estos dos archivos a la carpeta `poc-imagenes-tarjetas` por un canal seguro (unidad compartida o USB), nunca por git ni por correo. No los guardes en una carpeta sincronizada.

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
npm run setup:cors                                # permite que las páginas web y Flutter lean las imágenes
```

Los scripts se pueden repetir sin riesgo: si los recursos ya existen, los reutilizan y no crean nada nuevo. `setup:azure` acepta `-- --subscription <id> --region eastus2 --group rg-poc-tarjetas`.

## 6. Primera vez en un proyecto nuevo: reglas y datos de prueba

Omite este paso si el proyecto ya está funcionando.

```powershell
npx firebase deploy --only firestore:rules --project <project-id>
npx firebase deploy --only storage --project <project-id>    # solo con IMAGE_STORE=firebase
npm run setup:cors    # antes de publicar imágenes: ver la nota de abajo
npm run seed          # carga 3 tarjetas de prueba
```

Para usar `IMAGE_STORE=firebase` el proyecto necesita el **plan Blaze** y Storage activado: Consola de Firebase → Storage → Comenzar → región `us-central1`, `us-east1` o `us-west1` (incluyen descarga sin costo) → modo producción.

> **CORS antes de publicar:** las imágenes se guardan en caché un año. Si un navegador descarga una imagen antes de configurar CORS, guarda una copia sin cabeceras CORS que ni la app web ni Flutter pueden mostrar, y no la vuelve a pedir. `Ctrl + Shift + R` **no basta**: las imágenes se piden después de cargar la página, así que siguen saliendo de la caché. Para arreglarlo en un navegador: abre DevTools (`F12`), haz clic derecho en el botón de recargar y elige **Vaciar caché y volver a cargar de manera forzada** (*Empty Cache and Hard Reload*). Para arreglarlo en todos los navegadores: publica una versión nueva de la tarjeta; la URL nueva no está en ninguna caché.

## 7. Ejecutar la demo

```powershell
npm start
```

Deja esa ventana abierta y abre en el navegador, lado a lado:

- **Portal**: http://localhost:3000/admin.html
- **App**: http://localhost:3000/

En el portal:

1. **Iniciar sesión con Microsoft**. Si el navegador bloquea la ventana emergente, permite *pop-ups* para `localhost:3000`.
2. En *Producto* escribe `tarjeta-oro`, luego **Generar diseño de prueba** y **Publicar**. Cada clic genera un diseño distinto: paletas con nombre (Oro, Platino, Rubí, Océano…) o armonías de color al azar, con fondo liso, ondas, círculos, franjas, puntos, brillo o figuras geométricas. Junto a la vista previa se muestra la paleta y el estilo, y no se repiten los de los últimos diseños.
3. En la app, la tarjeta parpadea y cambia de imagen sin recargar. El registro de la derecha muestra la latencia.
4. **Retirar** o **Reactivar** una tarjeta del catálogo: desaparece o reaparece en vivo.

Para detener el backend: `Ctrl + C`.

### 7.1 App Flutter (opcional)

La misma app en Flutter: hoy corre en Chrome y el mismo código sirve para iOS y Android. Con el backend corriendo, en **otra** ventana de PowerShell:

```powershell
npm run mobile:config          # genera mobile/config.json desde .env (fuera de git)
cd mobile
flutter pub get
flutter run -d web-server --web-port 5050 --dart-define-from-file=config.json
```

Cuando aparece `Flutter run key commands`, abre http://localhost:5050 en el navegador (sirve cualquiera, no solo Chrome). Publica desde el portal y la tarjeta cambia en vivo, igual que en la app web. Para detenerla: `q` en esa ventana de PowerShell.

> Usa `-d web-server` y no `-d chrome`: con `-d chrome`, Flutter abre su propia ventana de Chrome y se detiene en cuanto esa ventana se cierra. Con `-d web-server` la app sigue servida aunque cierres pestañas o ventanas; basta con volver a abrir la URL. Después de cambiar código, pulsa `r` en PowerShell y recarga la pestaña.

Para servirla sin el modo de desarrollo (más rápida):

```powershell
flutter build web --release --dart-define-from-file=config.json
python -m http.server 5050 --bind 127.0.0.1 -d build/web
```

> Usa siempre `localhost`: la clave de App Check acepta `localhost` con cualquier puerto.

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

## 9. Publicar en Azure Container Apps

Despliega el backend (con la app web y el portal) dos veces, con imágenes en almacenes distintos y **catálogos separados**, para comparar lado a lado:

| Container App | Imágenes | Catálogo en Firestore | Color |
|---|---|---|---|
| `poc-tarjetas-firebase` | Cloud Storage for Firebase | `cardProducts` | naranja, etiqueta **FIREBASE** |
| `poc-tarjetas-azure` | Azure Blob Storage | `azure_cardProducts` | azul, etiqueta **AZURE** |

El portal y la app muestran la franja, la etiqueta y el catálogo de su despliegue, y el título de la pestaña empieza con `[AZURE]` o `[FIREBASE]`. Lo que se publica en un portal solo aparece en la app del mismo despliegue.

**Requisitos:** los pasos 4 y 5 hechos (`az login` y `npx firebase login`), `service-account.json` en la carpeta y `setup:azure` ejecutado. No hace falta Docker: la imagen se compila en Azure.

**Primera vez** (las reglas de Firestore permiten leer los dos catálogos):

```powershell
npx firebase deploy --only firestore:rules --project <project-id>
npm run setup:cors
$env:IMAGE_STORE="azure"; $env:CATALOG_PREFIX="azure_"; npm run seed; Remove-Item Env:IMAGE_STORE, Env:CATALOG_PREFIX
```

**Desplegar** (cada comando se puede repetir; tarda unos 5 minutos la primera vez):

```powershell
npm run deploy:aca -- --name poc-tarjetas-firebase --set IMAGE_STORE=firebase
npm run deploy:aca -- --name poc-tarjetas-azure --set IMAGE_STORE=azure --set CATALOG_PREFIX=azure_
```

Al terminar, cada comando muestra las URL de la app y del portal (`https://<nombre>.<región>.azurecontainerapps.io`). El script:

- crea una sola vez lo que comparten: Container Registry (`ACA_REGISTRY` en `.env`), Log Analytics, el entorno `cae-poc-tarjetas` y la identidad `id-poc-tarjetas`, con permiso para descargar la imagen y escribir en Blob Storage;
- compila la imagen en el registro (`az acr build`); `--image <imagen>` reutiliza una ya compilada;
- copia cada variable de `.env` como **variable de entorno** del Container App, aplica las de `--set` encima y guarda `service-account.json` como **secreto** (`FIREBASE_SERVICE_ACCOUNT_JSON`);
- agrega la URL al registro de Entra ID (`setup:entra -- --url`) y el dominio a App Check (`setup:appcheck -- --domain`).

Si vuelves a desplegar, solo cambia la imagen: **las variables que cambiaste en Azure se conservan**. Para volver a copiar `.env`, agrega `--sync-env`.

**Cambiar una variable en caliente** (crea una revisión nueva en segundos, sin compilar):

```powershell
az containerapp update -g rg-poc-tarjetas -n poc-tarjetas-azure --set-env-vars MAX_IMAGE_BYTES=800000
```

O en el portal de Azure: Container App → **Contenedores** → **Variables de entorno** → Guardar. Si cambias `IMAGE_STORE` en un despliegue, cambia también `CATALOG_PREFIX` para no mezclar catálogos.

Por defecto escala a cero cuando nadie lo usa (`--min-replicas 0`): el primer acceso después de un rato tarda unos segundos. Con `--min-replicas 1` queda siempre encendido.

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
| La app Flutter muestra un ícono de imagen rota y la app web sí ve la imagen | Falta CORS: `npm run setup:cors`. Luego, en la pestaña de Flutter, DevTools (`F12`) → clic derecho en recargar → **Vaciar caché y volver a cargar de manera forzada** |
| La app web muestra una imagen rota (solo el texto alternativo) aunque la URL abre bien | El navegador guardó esa versión antes de configurar CORS (ver nota de la sección 6). Vacía la caché como se indica ahí, o publica una versión nueva de la tarjeta |
| `npm` o `git` se cuelgan, `short read while indexing`, `SemVer is not a constructor` o archivos vacíos | El proyecto está en una carpeta sincronizada (OneDrive o iCloud) que dejó archivos como marcadores. Muévelo a `C:\dev` (sección 2) y ejecuta `npm ci` |
| Publicar con `IMAGE_STORE=firebase` responde `bucket does not exist` | Storage no está activado o falta el plan Blaze (sección 6) |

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
| `web/card-design.js` | Diseños de tarjeta de prueba (paletas y estilos); lo usan el portal y `publish --demo` |
| `web/index.html` | App cliente: listener de Firestore y caché persistente |
| `mobile/` | App Flutter (web, Android, iOS) con el mismo listener, caché y App Check |
| `docs/` | Informe de resultados de la PoC (HTML y PDF) |
| `firestore.rules`, `storage.rules` | Los clientes solo leen el catálogo; solo el backend escribe |
| `backend/scripts/` | Configuración (`setup-*`), `seed`, `publish`, `check-rules`, `e2e`, `migrate-images`, `mobile-config`, `deploy-aca` |
| `Dockerfile` | Imagen del backend para Azure Container Apps (sin `.env` ni credenciales) |
| `web/deploy-badge.js` | Franja y etiqueta del despliegue (Azure o Firebase) en el portal y la app |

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

- `IMAGE_STORE`: dónde se guardan las imágenes. `firebase` usa `STORAGE_BUCKET` (requiere plan Blaze); `azure` usa `AZURE_STORAGE_ACCOUNT` y `AZURE_STORAGE_CONTAINER`. Al cambiarlo, `npm run migrate:images` mueve las imágenes vigentes y las apps lo reciben en vivo.
- `AUTH_MODE=entra`, `ENTRA_TENANT_ID` y `ENTRA_CLIENT_ID`: inicio de sesión del portal.
- `GOOGLE_APPLICATION_CREDENTIALS=./service-account.json`: clave del backend.
- `IMAGE_PUBLIC_BASE_URL`: vacía hoy. Con Front Door, se pone su URL y no cambia el código.
- `CATALOG_PREFIX`: prefijo de las colecciones del catálogo (`azure_` en el despliegue de Azure). Vacío = `cardProducts`.
- `FIREBASE_SERVICE_ACCOUNT_JSON`: el contenido de `service-account.json`, en lugar del archivo. Es como lo recibe el Container App (como secreto).

### Seguridad de la PoC

- Cloud Storage de Firebase: `storage.rules` permite leer `cards/` y no permite escribir desde clientes; solo el backend escribe, con la cuenta de servicio.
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
- App Check protege los servicios de Firebase (Firestore). **No protege las imágenes** (las URL públicas de Storage o Azure Blob): para eso hacen falta los nombres no adivinables, o Front Door con WAF.
- La app Flutter usa el mismo App Check en web. En iOS y Android se usan App Attest y Play Integrity, que no tienen costo; en web cada verificación de reCAPTCHA se cobra (ver el informe en `docs/`).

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
| 8 | La web refleja el cambio | La demo: app web y app Flutter |
| 9 | Rama B (Front Door) | Pendiente: solo cambia `IMAGE_PUBLIC_BASE_URL` |
