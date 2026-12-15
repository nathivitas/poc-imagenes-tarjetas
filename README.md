# PoC: imágenes centralizadas de tarjetas con actualización en vivo

Un **portal** publica la foto de una tarjeta. El **Backend Canales** la valida, la guarda en **Cloud Storage de Firebase** o en **Azure Blob Storage** (se elige con `IMAGE_STORE`) y actualiza el catálogo en **Firestore**. La **app web** y la **app Flutter** cambian la imagen en pantalla al instante, sin polling.

Los dos almacenes son **privados**: el enlace directo a una imagen no funciona. La app pide al backend una **URL firmada que caduca** (10 minutos), y el backend solo la entrega si la solicitud trae un token de **App Check**. La app muestra la imagen como `blob:`, así que «Copiar dirección de imagen» no revela ninguna URL útil.

La app y las imágenes son **independientes**: las fotos no viajan dentro de la app, así que cambiar una tarjeta no requiere publicar la app. Y **no hay polling**: la app espera el aviso de Firestore.

**Decisión de arquitectura:** se adopta el escenario de esta PoC, **H1**: imágenes en Azure Blob Storage privado con URL firmadas y App Check, catálogo y aviso en vivo en Firestore, backend en Azure Container Apps. A1 (todo Firebase) queda como variante con el mismo código (`IMAGE_STORE=firebase`). El destino corporativo es **H3** (Front Door Premium con WAF y Private Link), pospuesto por costo.

El informe [docs/resultados-poc.html](docs/resultados-poc.html) (también en PDF en [docs/](docs/)) trae:
- el registro de la decisión, con sus consecuencias y los disparadores para revisarla;
- los **18 escenarios** evaluados, con diagrama, pros, contras, costo y cuándo elegir cada uno;
- las opciones de cada dimensión (almacén, protección, aviso, catálogo, hosting), una matriz de evaluación y por qué se descarta cada alternativa;
- la arquitectura, el stack, los flujos, los costos y la hoja de ruta, incluido el escenario ideal con Front Door Premium y por qué se pospone.

**Para probarlo en tu equipo sin ninguna cuenta:** `npm ci` y `npm run local` ([detalle](#probar-en-local-sin-cuentas-lo-más-rápido)).

**Para probar los escenarios** (con y sin Remote Config, en los dos despliegues), con enlaces, paso a paso, diagramas y pros y contras: [docs/guia-de-pruebas.md](docs/guia-de-pruebas.md).

```
Portal (admin.html) ──token Entra ID──▶ Backend Canales (Node/Express, Azure Container Apps)
  simula PowerApps                        ├─▶ Imágenes        cards/<id>/v<N>-<huella>.webp  (privadas, inmutables)
                                          │     IMAGE_STORE=firebase (Cloud Storage) | azure (Blob)
                                          ├─▶ Firestore       catálogo por producto + catálogo en 1 documento + auditoría (una transacción)
                                          ├─▶ Almacén         catalog/v<N>.json  (copia del catálogo sin URL, inmutable)
                                          └─▶ Remote Config   catalog_version = N (señal)
App web (index.html) y app Flutter (mobile/), según CATALOG_MODE (o ?modo= en la app web):
  document     ◀── aviso en vivo por listener de Firestore sobre 1 documento (sin polling)  ← adoptado
  remoteconfig ◀── aviso de Remote Config ──▶ GET /catalog?v=N + App Check (sin Firestore; solo web)
  collection   ◀── aviso en vivo por listener de Firestore sobre la colección (comparación)
  ──▶ GET /images/url + token App Check ──▶ URL firmada (10 min) ──▶ descarga solo la versión nueva
```

**Compatibilidad:** esta es una versión compatible con **Windows 10/11** (PowerShell; las secciones 1 a 9 de esta guía) y con **macOS** (Terminal; ver [Ejecutar en macOS](#ejecutar-en-macos)). Los scripts son los mismos en ambos sistemas. Todos los comandos se ejecutan desde la carpeta del proyecto.

Autor: **nathivitas**.

---

## Probar en local sin cuentas (lo más rápido)

Para quien clona el repositorio: corre el portal, el backend y la app en tu equipo, **sin cuentas de Firebase, Azure ni Microsoft** y sin costo. Firestore y Cloud Storage son los emuladores de Firebase, con un proyecto ficticio (`demo-tarjetas`).

**Requisitos:** Node.js 22.9 o superior, Git y Java 21 o superior (para los emuladores). Instalación en [Windows](#1-instalar-los-requisitos-una-sola-vez) (`winget install -e --id Microsoft.OpenJDK.21` para Java) o [macOS](#ejecutar-en-macos) (`brew install openjdk@21`).

```powershell
git clone https://github.com/nathivitas/poc-imagenes-tarjetas.git
cd poc-imagenes-tarjetas
npm ci
npm run local          # emuladores + 3 tarjetas de prueba + backend, en una sola terminal
```

En unos segundos aparece `Backend Canales en http://localhost:3000 (auth=dev, …)`. Abre, idealmente lado a lado:

| Qué | Enlace |
|---|---|
| Portal de publicación | <http://localhost:3000/admin.html> |
| App de usuario | <http://localhost:3000/> |
| Datos de los emuladores (Firestore, Storage) | <http://localhost:4000> |

**Inicio de sesión simulado.** En local no se inicia sesión con Microsoft. El portal muestra **Usuario** y **Rol** arriba a la derecha:
- Con el rol `CardImages.Publish` puedes publicar, retirar y reactivar. El nombre que escribas queda en la auditoría.
- Con `Viewer (sin permiso)` el backend responde **403**: es la prueba de que sin el rol no se publica.

La identidad simulada **solo funciona en local**. Los despliegues en Azure validan el token real de Entra ID y rechazan la identidad simulada con **401** (probado).

**Qué probar:**
1. En el portal, elige **tarjeta-oro**, pulsa **Generar diseño de prueba** y luego **Publicar**. La app cambia la imagen sola, sin recargar, en menos de un segundo.
2. **Retirar** y **Reactivar** Tarjeta Platinum: desaparece y vuelve en la app, con su imagen.
3. En la app, cambia el **Canal** (Persona / Empresas).
4. Cambia el rol a **Viewer** y prueba publicar: 403.
5. La prueba sin conexión está en la [guía de pruebas](docs/guia-de-pruebas.md#prueba-6--sin-conexión-y-dónde-quedan-las-imágenes); usa `http://localhost:3000` en lugar de los enlaces de Azure. La de «ninguna URL usable» solo se puede comprobar en parte: en local no hay App Check, así que `/catalog` y `/images/url` responden 200. Que respondan 401 se comprueba en los despliegues.

**Qué no hay en local:** Remote Config (no tiene emulador: con `?modo=remoteconfig` la app carga el catálogo al abrir, pero no recibe avisos en vivo), App Check, Azure Blob Storage y el inicio de sesión de Microsoft. Para verlos, usa los despliegues de la [guía de pruebas](docs/guia-de-pruebas.md#1-enlaces) o configura tus propias cuentas (secciones 1 a 9).

Para detener todo: **Ctrl+C**. Los datos se borran al detenerse y se vuelven a cargar las 3 tarjetas al iniciar. Si un puerto está ocupado (3000, 4000, 8080, 9199), cierra el programa que lo usa.

Prueba automática completa, sin abrir el navegador: `npm run poc:emu` (59 verificaciones).

### Con tu propio tenant de Entra ID (inicio de sesión real, datos locales)

Para probar el inicio de sesión de Microsoft de verdad sin crear nada más: tu tenant para el portal y los emuladores para todo lo demás.

```powershell
az login --tenant <tu-tenant-id> --scope https://graph.microsoft.com//.default
npm run setup:entra -- --local     # registra el portal en tu tenant y escribe .env.local
npm run local                      # ahora el portal pide iniciar sesión con Microsoft
```

- `setup:entra` crea en **tu** tenant la aplicación `poc-tarjetas-portal` con el rol `CardImages.Publish`, y te asigna ese rol. Solo entran los usuarios asignados.
- Hace falta poder registrar aplicaciones en el tenant. Por defecto cualquier miembro puede; si tu organización lo bloquea, pídeselo a un administrador. Con una cuenta personal de Microsoft, el tenant es el que se creó con tu suscripción de Azure (portal de Azure → **Microsoft Entra ID** → *Id. de inquilino*).
- Para dar acceso a otra persona: Entra ID → Aplicaciones empresariales → `poc-tarjetas-portal` → Usuarios y grupos → rol `CardImages.Publish`. Sin el rol, inicia sesión pero el backend responde 403.
- `.env.local` no se sube a git. Bórralo para volver a la identidad simulada.

Probado en un clon limpio: con `.env.local`, el backend acepta el token real de Entra (200) y rechaza la identidad simulada (401).

### Con tus propias cuentas de Azure y Firebase (todo real)

Las secciones 1 a 9 de este README. Los scripts de configuración crean todo en las cuentas con las que iniciaste sesión (`az login` y `npx firebase login`): no hay ningún dato de otra cuenta en el código.

| Necesitas | Para qué | Costo |
|---|---|---|
| Proyecto de Firebase | Firestore guarda el catálogo y da el aviso en vivo, también con imágenes en Azure | Plan Spark (gratis) con `IMAGE_STORE=azure`; plan **Blaze** solo para imágenes en Firebase Storage |
| Suscripción de Azure | Imágenes en Blob Storage y despliegue en Container Apps | Centavos al mes: las apps escalan a cero; `npm run teardown:azure` borra todo |
| Tenant de Entra ID | Inicio de sesión del portal | Sin costo |

En resumen: genera tu propia clave `service-account.json` ([sección 3](#3-copiar-los-dos-archivos-que-no-están-en-el-repositorio)), inicia sesión en tu tenant ([sección 4](#4-iniciar-sesión-cada-persona-en-su-equipo)), ejecuta los `setup:*` ([sección 5](#5-generar-env-solo-si-no-lo-copiaste)) y carga los datos ([sección 6](#6-primera-vez-en-un-proyecto-nuevo-reglas-y-datos-de-prueba)). Para desplegar en Azure: `npm run rebuild:azure` ([sección 9](#9-publicar-en-azure-container-apps)). App Check usa reCAPTCHA Enterprise; si Google Cloud pide enlazar una cuenta de facturación, el nivel gratuito alcanza para la PoC.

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

**Con tus propias cuentas** no copias nada: generas la clave de tu proyecto de Firebase (columna de la derecha) y el `.env` con el paso 5.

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
- `<TENANT_ID>` es el valor de `ENTRA_TENANT_ID` en `.env`. Con tus propias cuentas, es el id de tu tenant (portal de Azure → Microsoft Entra ID).
- Cada comando abre el navegador y pide el segundo factor (MFA).
- El de **storage** es el que usa el backend para subir imágenes. Los otros dos solo se necesitan para los scripts de configuración del paso 5.
- Si pregunta por la suscripción, elige la que tiene el grupo de recursos `rg-poc-tarjetas` (o la tuya, si es la primera vez).

## 5. Generar `.env` (solo si no lo copiaste)

```powershell
Copy-Item .env.example .env
npm run setup:real -- <project-id-de-firebase>    # proyecto Firebase y app web
npm run setup:azure                               # cuenta de almacenamiento y contenedor
npm run setup:entra                               # inicio de sesión del portal con Entra ID
npm run setup:appcheck                            # App Check para la app (usa la sesión de npx firebase login)
npm run setup:appcheck:android                    # opcional: App Check para la app Flutter en Android (token de depuración)
npm run setup:cors                                # permite que las páginas web y Flutter lean las imágenes
```

Los scripts se pueden repetir sin riesgo: si los recursos ya existen, los reutilizan y no crean nada nuevo. `setup:azure` acepta `-- --subscription <id> --region eastus2 --group rg-poc-tarjetas`.

## 6. Primera vez en un proyecto nuevo: reglas y datos de prueba

Omite este paso si el proyecto ya está funcionando.

```powershell
npx firebase deploy --only firestore:rules --project <project-id>
npx firebase deploy --only storage --project <project-id>    # Firebase Storage privado (storage.rules)
npm run setup:cors    # antes de publicar imágenes: ver la nota de abajo
npm run seed          # carga 3 tarjetas de prueba
```

Para usar `IMAGE_STORE=firebase` el proyecto necesita el **plan Blaze** y Storage activado: Consola de Firebase → Storage → Comenzar → región `us-central1`, `us-east1` o `us-west1` (incluyen descarga sin costo) → modo producción.

> **CORS:** las apps descargan la imagen con `fetch` desde la URL firmada, así que el almacén necesita CORS (`setup:cors`). Sin él, la app muestra la imagen rota y el registro de eventos dice "no se pudo cargar…".
>
> **Almacén privado:** `setup:azure` deja la cuenta y el contenedor sin acceso anónimo, y `storage.rules` bloquea la lectura en Firebase. Para comprobarlo: `npm run check:rules`.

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

Para comparar los escenarios, abre la app en varias pestañas con `?modo=`: http://localhost:3000/?modo=documento, http://localhost:3000/?modo=remoteconfig y http://localhost:3000/?modo=coleccion (o usa el selector **Catálogo** de la cabecera). Paso a paso en la [guía de pruebas](docs/guia-de-pruebas.md).

Para detener el backend: `Ctrl + C`.

### 7.1 App Flutter (opcional)

La misma app en Flutter: hoy corre en Chrome y el mismo código sirve para iOS y Android. Con el backend corriendo, en **otra** ventana de PowerShell:

```powershell
npm run mobile:config          # genera mobile/config.json desde .env (fuera de git)
# contra un despliegue en Azure:  npm run mobile:config -- --backend https://poc-tarjetas-azure.<...>.azurecontainerapps.io --prefix azure_
cd mobile
flutter pub get
flutter run -d web-server --web-port 5050 --dart-define-from-file=config.json
```

**Si algo se rompe** (sin internet, backend caído, primera apertura sin conexión), las apps web y Flutter muestran la versión anterior de la imagen marcada como «imagen anterior · reintentando», reintentan solas y nunca dejan una tarjeta en blanco. Cómo probarlo con el emulador de Android y DevTools, y resultados: [guía de pruebas, sección 10](docs/guia-de-pruebas.md#10-pruebas-de-falla-sin-internet-y-backend-caído).

**En Android:** la app se probó en un emulador (Android 16), de punta a punta: catálogo en vivo, imágenes guardadas en disco, apertura en modo avión, puesta al día al reconectar y borrado de versiones viejas. Preparación del equipo, comandos, capturas y resultados en la [guía de pruebas, sección 9](docs/guia-de-pruebas.md#9-prueba-de-la-app-flutter-en-android-emulador). **App Check en Android** funciona con el proveedor de depuración (`npm run setup:appcheck:android`): el emulador recibe las imágenes del backend desplegado, que exige App Check ([sección 9.8](docs/guia-de-pruebas.md#98-app-check-en-android-proveedor-de-depuración)). Para producción falta Play Integrity: configuración en Google Play y un teléfono real.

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
npm run check:images -- --url http://localhost:3000   # ninguna imagen se ve ni se encuentra por fuera de la app
```

## 8. Modo sin nube (emuladores, opcional)

Corre todo en local, sin cuentas ni costos. Requiere Java 21.

```powershell
npm run poc:emu        # seed + reglas + prueba E2E, automático
```

Para usarlo a mano: `npm run local` (una sola terminal; detalle en [Probar en local sin cuentas](#probar-en-local-sin-cuentas-lo-más-rápido)). También se puede en dos terminales: `npm run emulators` en una, y `npm run seed:emu` y `npm run start:emu` en la otra. La interfaz de los emuladores queda en http://localhost:4000.

## 9. Publicar en Azure Container Apps

Despliega el backend (con la app web y el portal) dos veces, con imágenes en almacenes distintos y **catálogos separados**, para comparar lado a lado:

| Container App | Imágenes | Catálogo en Firestore | Color |
|---|---|---|---|
| `poc-tarjetas-firebase` | Cloud Storage for Firebase | `cardProducts` | naranja, etiqueta **FIREBASE** |
| `poc-tarjetas-azure` | Azure Blob Storage | `azure_cardProducts` | azul, etiqueta **AZURE** |

El portal y la app muestran la franja, la etiqueta y el catálogo de su despliegue, y el título de la pestaña empieza con `[AZURE]` o `[FIREBASE]`. Lo que se publica en un portal solo aparece en la app del mismo despliegue.

**Requisitos:** los pasos 4 y 5 hechos (`az login` y `npx firebase login`), `service-account.json` en la carpeta y `setup:azure` ejecutado. No hace falta Docker: la imagen se compila en Azure. Los dos almacenes son privados en ambos despliegues: cada Container App firma las URL (Firebase con la cuenta de servicio, Azure con la identidad administrada).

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

### 9.1 Borrar y reconstruir todo lo de Azure

Todo lo de Azure de la PoC vive en el grupo `rg-poc-tarjetas`. Dos comandos lo borran y lo vuelven a crear; los mismos en Windows y macOS:

```powershell
npm run teardown:azure      # pide escribir el nombre del grupo para confirmar (--yes para no preguntar)
npm run rebuild:azure       # crea todo de nuevo, en orden, y lo verifica (unos 10–15 minutos)
```

`teardown:azure` muestra lo que va a borrar y luego:

- borra el grupo completo: los dos Container Apps, el entorno, el registro, la identidad, Log Analytics y la cuenta de almacenamiento **con sus imágenes**;
- quita de Entra ID las URL de redirección y de App Check los dominios de las apps borradas (los de `localhost` se conservan);
- vacía `AZURE_STORAGE_ACCOUNT` y `ACA_REGISTRY` en `.env`, para que la reconstrucción cree nombres nuevos.

No toca Firebase ni el registro de la app en Entra ID. El catálogo `azure_cardProducts` queda apuntando a imágenes borradas hasta reconstruir.

`rebuild:azure` ejecuta `setup:azure`, `setup:cors`, los dos `deploy:aca` y `seed --force` sobre el catálogo de Azure. Al final verifica que las dos apps respondan con su almacén, que pedir una URL sin App Check dé 401, que el enlace directo a una imagen de Azure se rechace y que la URL firmada descargue. Si un paso falla, se corrige y se vuelve a ejecutar: lo ya creado se reutiliza. Las URL de las apps cambian en cada reconstrucción. Requisitos: `.env`, `service-account.json`, `az login` y `npx firebase login`.

---

## Ejecutar en macOS

Los pasos son los mismos que en Windows; cambian la instalación de los requisitos y la forma de escribir algunas variables. Usa la app **Terminal** (zsh).

**1. Requisitos** (una sola vez, con [Homebrew](https://brew.sh)):

```bash
brew install node@22 git azure-cli
brew link --overwrite node@22        # si `node -v` no muestra v22 o superior
brew install --cask flutter          # opcional: app Flutter
brew install openjdk@21              # opcional: modo sin nube (emuladores)
node -v && az version && flutter --version
```

No hace falta `Set-ExecutionPolicy`: eso solo aplica a PowerShell.

**2. Proyecto en una carpeta local** (no en *Escritorio* ni *Documentos* si iCloud los sincroniza):

```bash
mkdir -p ~/dev && cd ~/dev
git clone https://github.com/nathivitas/poc-imagenes-tarjetas.git
cd poc-imagenes-tarjetas
npm install
```

Copia `service-account.json` y `.env` a la carpeta (sección 3) y protégelos: `chmod 600 service-account.json .env`.

**3. Iniciar sesión, configurar y ejecutar:** los mismos comandos de las secciones 4 a 9 (`npx firebase login`, `az login …`, `npm run setup:…`, `npm start`). Diferencias con PowerShell:

| En PowerShell (Windows) | En Terminal (macOS) |
|---|---|
| `Copy-Item .env.example .env` | `cp .env.example .env` |
| `$env:IMAGE_STORE="azure"; npm run seed` | `IMAGE_STORE=azure CATALOG_PREFIX=azure_ npm run seed` |
| `$env:PORT=3001; npm start` | `PORT=3001 npm start` |
| `$env:ACCESS_TOKEN = az account get-access-token … -o tsv` | `export ACCESS_TOKEN=$(az account get-access-token … -o tsv)` |
| `Ctrl + Shift + R` / `F12` | `Cmd + Shift + R` / `Cmd + Option + I` |

**App Flutter en macOS:** igual que la sección 7.1 (`flutter run -d web-server --web-port 5050 …`). Para iOS hace falta además Xcode (`xcode-select --install` y la app desde la App Store); `flutter doctor` dice qué falta.

**Puerto ocupado:** `lsof -i :3000` muestra qué proceso lo usa.

---

## Si quien ejecuta es otra persona

Para solo probar, no hace falta ningún acceso: [Probar en local sin cuentas](#probar-en-local-sin-cuentas-lo-más-rápido). Lo que sigue es para usar los servicios reales.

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
| La app muestra la imagen rota y el registro dice `Solicitud sin App Check válido` | El token de App Check falló: dominio no permitido en la clave (`setup:appcheck -- --domain`) o un bloqueador de anuncios impide reCAPTCHA. Para probar sin App Check: `IMAGE_APPCHECK=monitor` |
| La app muestra la imagen rota y el registro dice `imagen HTTP 403` o `Failed to fetch` | Falta CORS en el almacén (`npm run setup:cors`) o la URL firmada caducó: recarga la página |
| Publicar con `IMAGE_STORE=azure` funciona pero las URL dan `AuthorizationPermissionMismatch` | La identidad no puede pedir la clave de delegación: necesita **Storage Blob Data Contributor** en la cuenta |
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
| `web/index.html` | App cliente: listener de Firestore (un documento o la colección, según `CATALOG_MODE`) o Remote Config, y caché persistente |
| `web/sw.js` | Service worker: guarda la página y el SDK para abrir sin conexión; nunca imágenes ni URL |
| `mobile/lib/image_disk_cache*.dart` | Caché de imágenes en disco de Flutter (iOS y Android; en web, vacía). Pruebas: `cd mobile && flutter test` |
| `mobile/` | App Flutter (web, Android, iOS) con el mismo listener, caché y App Check |
| `docs/` | Informe de resultados de la PoC (HTML y PDF) |
| `firestore.rules`, `storage.rules` | Los clientes solo leen el catálogo; solo el backend escribe |
| `backend/scripts/` | Configuración (`setup-*`), `seed`, `publish`, `check-rules`, `e2e`, `migrate-images`, `mobile-config`, `deploy-aca`, `teardown-azure`, `rebuild-azure` |
| `Dockerfile` | Imagen del backend para Azure Container Apps (sin `.env` ni credenciales) |
| `web/deploy-badge.js` | Franja y etiqueta del despliegue (Azure o Firebase) en el portal y la app |

### API del Backend Canales

Las rutas `/api/...` requieren un token de Entra ID con el rol `CardImages.Publish`. Las de las apps (`/images/url` y `/catalog`) exigen App Check.

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/api/cards` | Catálogo, para el portal. Sin URL de imágenes |
| `GET` | `/api/cards/:productId/image?v=` | Bytes de la imagen vigente, para la miniatura del portal. Ninguna URL del almacén llega al navegador. Con `v` igual a la versión vigente se guarda en la caché del navegador (cada versión es una dirección distinta, así nunca se ve la anterior); sin `v`, no se guarda. El resto de `/api/...` responde con `Cache-Control: no-store` |
| `POST` | `/api/cards/:productId/image` | `multipart/form-data` con `image`, `name` y `channels`. Crea el producto si no existe |
| `PATCH` | `/api/cards/:productId` | JSON `{ name?, channels? }` |
| `POST` | `/api/cards/:productId/retire` · `/reactivate` | Cambia el estado; nunca borra archivos |
| `GET` | `/api/audit?productId=` | Quién publicó qué y cuándo |
| `GET` | `/images/url?productId=&v=` | **Para las apps** (sin Entra ID): URL firmada de la imagen vigente. Exige el token de App Check en la cabecera `X-Firebase-AppCheck` y limita las solicitudes por IP |
| `GET` | `/catalog?v=` | **Para las apps en modo `remoteconfig`** (sin Entra ID): el catálogo público versión `v` (sin `v`, la vigente), sin URL. Exige App Check y limita por IP. Con `v`, se puede guardar en caché para siempre (inmutable) |

Ninguna respuesta de la API incluye URL de imágenes: el portal pide los bytes a `/api/cards/:productId/image` y los muestra como `blob:`.

Reglas de imagen:

- Formato real PNG, JPEG o WebP: se revisa el contenido, no la extensión.
- Peso de hasta 500 KB.
- Ancho entre 600 y 2400 px.
- Proporción de tarjeta: 1,586 ± 5 %.
- Si la foto es idéntica a la vigente, no se crea una versión nueva.

### Contrato del catálogo

El backend escribe el catálogo de dos formas en Firestore, siempre en la **misma transacción**, así que nunca se desfasan. Después guarda una copia en el almacén y sube la señal de Remote Config:

| Dónde | Qué guarda | Quién lo lee |
|---|---|---|
| `cardProducts/<productId>` | Todo el producto: `productId, name, status (active\|retired), channels[], imageVersion, updatedAt`, más `imagePath, imageSha256, imageWidth, imageHeight, imageBytes, imageStore, updatedBy`. Sin URL: la URL directa que guardaban versiones anteriores se borra al arrancar el backend | El backend y el portal; las apps con `CATALOG_MODE=collection` |
| `catalogView/current` | `version`, `updatedAt` y `products`: un mapa `productId → { productId, name, channels, status, imageVersion, imagePath, imageStore, imageWidth, imageHeight, updatedAt }` | Las apps con `CATALOG_MODE=document` (por defecto) |
| `catalog/v<N>.json` en el almacén de imágenes | `{ version, updatedAt, products }`, lo mismo que `catalogView/current`, sin URL. Uno por versión, nunca se reescribe. Solo con `REMOTE_CONFIG_ENABLED=true` | Las apps con `CATALOG_MODE=remoteconfig`, a través de `GET /catalog?v=N` |

En el despliegue de Azure los nombres llevan el prefijo: `azure_cardProducts` y `azure_catalogView/current`.

### Catálogo en un solo documento (`CATALOG_MODE`)

Por defecto las apps escuchan **un solo documento** con todo el catálogo público, no la colección de productos. Es el mismo listener en vivo, sin polling; solo cambia cuántas lecturas cobra Firestore:

| | `document` (por defecto) | `remoteconfig` (escenarios A2 y B) | `collection` |
|---|---|---|---|
| Qué escucha la app | 1 documento de Firestore | Remote Config, y baja `GET /catalog?v=N` | La colección de Firestore |
| Al abrir la app | 1 lectura | 0 lecturas; 1 solicitud al backend | 1 lectura por producto (20 productos = 20) |
| Por cada cambio, por usuario conectado | 1 lectura | 1 solicitud al backend | 1 lectura por producto cambiado |
| Costo a 1.000 concurrentes | ~US$ 3 al mes | ~US$ 0–2 al mes | ~US$ 25–51 al mes |
| Latencia del aviso (medida en ACA) | ~0,1 s | 0,1–3,3 s | ~0,1 s |
| App en segundo plano | se pone al día al volver | la señal se pausa; la app vuelve a consultar al volver | se pone al día al volver |
| **Después de abrir sin conexión** | **avisa en 0,12 s al volver la red** | **el aviso en vivo tarda minutos (>4 min medido)**; un retiro urgente puede no llegar | avisa al volver la red |
| Sin conexión | caché de Firestore | último catálogo guardado (código propio) | caché de Firestore |
| Límite | 1 MiB por documento: unos 3.000 productos | Sin límite práctico | Sin límite práctico |
| Apps | web y Flutter | solo web (Flutter usa el documento) | web y Flutter |

- **Se cambia sin migrar:** el backend escribe siempre todo y las reglas permiten leer el documento y la colección. En la app web, `?modo=documento|remoteconfig|coleccion` cambia el modo solo en esa pestaña, para probar lado a lado. Basta con cambiar `CATALOG_MODE` en `.env` o como variable del Container App (`az containerapp update … --set-env-vars CATALOG_MODE=collection`) y recargar la app web. En Flutter, regenerar `config.json` (`npm run mobile:config`, o `-- --mode collection`) y volver a compilar.
- **Se mantiene solo:** si el documento falta o quedó atrás (por ejemplo, un catálogo creado antes de esta versión), el backend lo reconstruye al arrancar y en la próxima publicación.
- **Las imágenes no cambian:** el documento lleva la ruta versionada de cada imagen, no la imagen. Siguen livianas, privadas, en su almacén, y nada se empaqueta en la app.
- **Cuándo usar `collection`:** si el catálogo se acerca a unos 3.000 productos (el backend avisa cerca de 900 KB) o para comparar los dos modos. Con más productos, el documento se puede partir por canal.

Con `document`, el ahorro que justificaba usar Remote Config como catálogo (escenarios A2 y B del informe) desaparece: ver [Remote Config](#remote-config). El modo `remoteconfig` está para probar esos escenarios: [guía de pruebas](docs/guia-de-pruebas.md).

### Variables de `.env`

Ver `.env.example`. Las principales:

- `IMAGE_STORE`: dónde se guardan las imágenes. `firebase` usa `STORAGE_BUCKET` (requiere plan Blaze); `azure` usa `AZURE_STORAGE_ACCOUNT` y `AZURE_STORAGE_CONTAINER`. Al cambiarlo, `npm run migrate:images` mueve las imágenes vigentes y las apps lo reciben en vivo.
- `AUTH_MODE=entra`, `ENTRA_TENANT_ID` y `ENTRA_CLIENT_ID`: inicio de sesión del portal.
- `GOOGLE_APPLICATION_CREDENTIALS=./service-account.json`: clave del backend.
- `IMAGE_PUBLIC_BASE_URL`: vacía hoy. Con Front Door, se pone su URL y no cambia el código.
- `CATALOG_PREFIX`: prefijo de las colecciones del catálogo (`azure_` en el despliegue de Azure). Vacío = `cardProducts`.
- `CATALOG_MODE` (`document`): qué escuchan las apps. `document` = un documento con todo el catálogo (1 lectura por apertura); `remoteconfig` = Remote Config avisa la versión y la app web baja `/catalog?v=N`, sin Firestore (requiere `REMOTE_CONFIG_ENABLED=true`); `collection` = la colección (1 lectura por producto). Ver [Catálogo en un solo documento](#catálogo-en-un-solo-documento-catalog_mode).
- `FIREBASE_SERVICE_ACCOUNT_JSON`: el contenido de `service-account.json`, en lugar del archivo. Es como lo recibe el Container App (como secreto).
- `SIGNED_URL_TTL_SECONDS` (600): vida de cada URL firmada.
- `IMAGE_APPCHECK` (`enforce`): App Check en `/images/url`. `monitor` registra sin bloquear; `off` lo apaga.
- `IMAGE_RATE_PER_MINUTE` (120): URL por minuto y por IP.

### Seguridad de la PoC

- **Almacenes privados.** Cloud Storage de Firebase: `storage.rules` niega toda lectura y escritura desde clientes. Azure: cuenta sin acceso anónimo y contenedor privado. Solo el backend escribe.
- **URL firmadas que caducan.** Firebase: URL firmada V4, firmada con la cuenta de servicio. Azure: SAS de delegación de usuario, firmada con una clave que entrega Entra ID (la cuenta tiene las **claves compartidas desactivadas**). Solo lectura, de un archivo, por `SIGNED_URL_TTL_SECONDS`.
- **Solo la app oficial pide URL.** `/images/url` exige App Check, entrega solo la versión vigente de productos activos (no sirve para ver arte sin publicar) y limita por IP.
- **Sin URL en la página.** La app web muestra la imagen como `blob:` y la app Flutter la dibuja en un canvas: no hay dirección que copiar. Quien abra DevTools puede ver una URL firmada, pero caduca a los 10 minutos.
- **Sin URL en el portal.** El listado del portal no trae URL; cada miniatura llega como bytes desde el backend, con la sesión de Entra ID, y se muestra como `blob:`. Ninguna URL del almacén, ni firmada, llega al navegador del portal.
- **El service worker no guarda URL.** `web/sw.js` guarda solo la página y el SDK de Firebase para abrir sin conexión. `/images/url`, `/catalog`, `/api/…`, el portal y las URL firmadas del almacén van siempre a la red. `check:images` lo revisa.
- **Sin URL en el catálogo.** Firestore guarda solo la ruta versionada de cada imagen, que sin firma no abre nada.
- **Se verifica con un comando.** `npm run check:images -- --url <app>` prueba contra el proyecto real que ninguna imagen se pueda ver ni encontrar por fuera de la app: enlace directo, listado del almacén, firma alterada, de otra imagen, alargada o caducada, URL o catálogo sin App Check o con un token falso, portal sin sesión, URL en el catálogo (documento, colección y archivo) y nombres del almacén en las páginas (23 verificaciones con Firebase, 22 con Azure; ~25 s). Para el despliegue de Azure, con `IMAGE_STORE=azure` y `CATALOG_PREFIX=azure_`.
- **Caché intacta.** La app guarda cada versión con su ruta como clave (Cache Storage en web; disco en Flutter para iOS y Android, memoria en Flutter web) y borra las que salen del catálogo, y el backend reutiliza cada URL mientras le quede la mitad de su vida: cada versión se descarga una vez por dispositivo.
- **Nombres no adivinables**: cada archivo se llama `v<N>-<huella>.<ext>`, con 32 caracteres hexadecimales (128 bits) del SHA-256 de la imagen. Conocer el producto y la versión no basta para deducir la URL; `test:e2e` lo verifica. Así no se puede ver el arte de una tarjeta antes de que el catálogo la publique.
- Si hay imágenes publicadas con el esquema antiguo (`vN.ext`), `npm run migrate:images` las vuelve a publicar como una versión nueva con nombre no adivinable. El mismo comando mueve las imágenes vigentes entre Azure y Firebase cuando cambia `IMAGE_STORE`. Las apps reciben el cambio en vivo. Los archivos antiguos no se borran.
- **Escenario ideal (más caro): Front Door Premium con WAF y Private Link.** El almacenamiento queda sin acceso desde Internet y solo Front Door lo lee. En Front Door se ponen reglas: limitar por origen o por cabecera, frenar bots y limitar la cantidad de solicitudes. Mantiene la caché y la CDN, pero cuesta unos US$ 330 al mes de base. Con Azure Blob usa Private Link; con Firebase, Front Door va delante de un balanceador de Google Cloud con Cloud CDN y Cloud Armor (Private Link no llega a Google Cloud). Detalle en el informe, sección *Escenario ideal*.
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
- App Check protege Firestore (en modo monitoreo) y el pedido de URL de imágenes (`/images/url`, exigido con `IMAGE_APPCHECK=enforce`). Un `<img>` no puede enviar el token: por eso se exige al pedir la URL firmada y no al descargar el archivo.
- **Firebase Remote Config** es otra herramienta, no la configuración del proyecto: ver [Remote Config](#remote-config). La configuración de Firebase del proyecto está versionada en `firebase.json`, `.firebaserc`, `firestore.rules` y `storage.rules`.
- La app Flutter usa el mismo App Check en web. En iOS y Android se usan App Attest y Play Integrity, que no tienen costo; en web cada verificación de reCAPTCHA se cobra (ver el informe en `docs/`).

### Remote Config

En esta PoC, Remote Config **solo lleva un número de versión**; no mueve nada. La app se actualiza igual sin él.

1. Al publicar una imagen, el backend guarda el archivo en el almacén y actualiza el catálogo en Firestore, en una sola transacción.
2. Justo después sube el parámetro `catalog_version` de Remote Config (por ejemplo, de 41 a 42). Nunca lo baja. El despliegue de Azure usa su propio parámetro, `azure_catalog_version` ([backend/src/remoteConfig.js](backend/src/remoteConfig.js)).
3. Antes de subir el número guarda `catalog/v42.json` en el almacén: una copia del catálogo sin URL, que nunca se reescribe.
4. La app web escucha Remote Config en tiempo real. Qué hace con el número depende del modo:
   - `document` y `collection` (por defecto): solo lo muestra en el recuadro «Remote Config». **Lo que actualiza la app es el listener de Firestore.**
   - `remoteconfig`: el número **es** el aviso. La app pide `GET /catalog?v=42` (con App Check) y aplica el catálogo. No abre Firestore. Al volver de segundo plano vuelve a consultar, y guarda el último catálogo para abrir sin conexión.
5. La app Flutter no lee Remote Config: usa el documento único.

**Por qué está:** es la señal de los escenarios sin Firestore en la app (A2 con imágenes en Firebase, B con imágenes en Azure, sin Front Door). Con `?modo=remoteconfig` esos escenarios se prueban completos, en los dos despliegues: [guía de pruebas](docs/guia-de-pruebas.md).

**¿Conviene usar Remote Config para ahorrar?** No. Medido en Azure Container Apps, la señal llegó en 0,1–3,3 s (Firestore, ~0,1 s) y se pausa en pestañas en segundo plano. Además: con `CATALOG_MODE=document` Firestore cobra 1 lectura por apertura (~US$ 3 al mes a 1.000 concurrentes), sin las desventajas de Remote Config (se pausa en segundo plano, descarga el catálogo completo, sin caché sin conexión ni auditoría).

**Comparación directa con lo que hay hoy** (backend en la Mac contra Firebase real; en Container Apps la señal midió 0,1–3,3 s):

| | Firestore, documento único (hoy) | Remote Config + archivo |
|---|---|---|
| El aviso llega a la app | ~0,1 s | 0,4–3,5 s |
| Publicación en el backend | ~1,5 s | ~3,3 s |
| Lecturas de Firestore por la app | 1 por apertura | 0 |
| Costo a 1.000 concurrentes | ~US$ 3 al mes | ~US$ 0–2 al mes (solicitudes al backend) |
| Sin conexión | caché de Firestore incluida | solo el último catálogo, guardado por código propio |
| Retirar una tarjeta con urgencia | instantáneo | segundos, y más si la app está en segundo plano |
| Si la app abrió sin conexión y vuelve la red | avisa en **0,12 s** | el aviso en vivo **no volvió en 4 minutos** (el SDK espera cada vez más entre reintentos); solo se pone al día al reconectar, al volver a la pestaña o al reabrir |

> **⚠️ Punto débil de Remote Config: abrir sin conexión.** Si la app abre sin conexión, Firebase deja el aviso en vivo de Remote Config esperando entre reintentos cada vez más largos (y guarda esa espera entre aperturas). Al volver la red, el aviso en vivo **tardó más de 4 minutos** en volver en nuestra prueba; volver a suscribirse no lo acelera (probado y descartado). La app se pone al día al reconectar, al volver a la pestaña o al reabrir, **pero entre medio un retiro urgente de una tarjeta puede no llegar**. Con Firestore el cambio llegó en **0,12 s**. Es una razón más para quedarse con el **documento único de Firestore**.

> **⚠️ Punto débil de Remote Config: el aviso en vivo se atrasa sin avisar.** Con las tres ventanas visibles, la app con Remote Config se quedó en la imagen anterior y, al recargar, marcó **103 s de atraso** (`imagen v33 → v34 · 103048 ms`); la de Firestore cambió al instante. El SDK guarda en el navegador una espera de 1, 2, 4… minutos tras cada corte de conexión, la mantiene entre recargas y no lo avisa. La PoC ahora **borra esa espera al abrir y al volver a primer plano, y ante cada señal o error pide al backend el catálogo vigente**. Además, las pestañas del mismo sitio comparten el almacenamiento de Remote Config y el SDK solo avisa a la que activa la versión primero: la PoC **reenvía la señal entre pestañas** (en Azure, sin esto, la ventana de Remote Config no quitó una tarjeta retirada). Es código propio y frágil (toca el almacenamiento interno del SDK; no aplica al SDK nativo de Flutter), así que **en la PoC Remote Config se ve mejor que con el SDK tal cual**. Capturas y detalle en la [guía de pruebas](docs/guia-de-pruebas.md#comparación-directa-con-lo-que-hay-hoy).

**Dónde quedan las imágenes en el dispositivo:** igual en los dos escenarios. La app web guarda cada versión en **Cache Storage** (`card-images-v1`, con la ruta versionada como clave, sin URL), la muestra como `blob:` y borra las versiones que salen del catálogo; cada versión se descarga una vez por navegador. Solo cambia el **catálogo**: con Firestore queda en IndexedDB (`firestore/…/main`, lo maneja el SDK); con Remote Config, en localStorage (`catalog-file:catalog_version`, ~1 KB, lo maneja nuestro código). Un **service worker** (`web/sw.js`) guarda la página y el SDK, así que la app web abre sin conexión. La app Flutter guarda las imágenes en disco en iOS y Android (`card-images/` en la carpeta de soporte de la app) y en memoria en web. Detalle, diagrama y resultados de la prueba en la [guía de pruebas](docs/guia-de-pruebas.md#4-dónde-quedan-las-imágenes-y-el-catálogo-en-el-dispositivo).

**Con Firebase Storage y Firestore (escenario A1) o con Azure Blob y Firestore (H1)** es redundante: no tiene costo, no molesta y sirve como contador visible en la demo. Para apagarlo, `REMOTE_CONFIG_ENABLED=false` en `.env` (o como variable del Container App): el backend deja de publicar y el recuadro de la app se queda en el último número.

### Cobertura de los escenarios de la PoC

| # | Escenario | Dónde se verifica |
|---|---|---|
| 1 | Publicar con la app abierta | `test:e2e` (mide el tiempo) y la demo |
| 2 | Paso de v1 a v2 | `test:e2e`: la URL es versionada y la app solo descarga si cambia `imageVersion` |
| 3 | Retirar un producto | `test:e2e`: desaparece en vivo y el archivo sigue en el storage |
| 4 | Publicar con la app cerrada | Manual: cerrar la pestaña, publicar y reabrir |
| 5 | Sin conexión | Manual: DevTools → Network → Offline y recargar (abre gracias al service worker). Resultados en la [guía de pruebas](docs/guia-de-pruebas.md#4-dónde-quedan-las-imágenes-y-el-catálogo-en-el-dispositivo) |
| 6 | Escribir desde un cliente | `check:rules` |
| 7 | Solicitud sin App Check | `check:rules` y `test:e2e` usan el SDK desde Node, sin App Check: aparecen como **no verificadas** en las métricas. La app web aparece como verificada |
| 8 | La web refleja el cambio | La demo: app web y app Flutter |
| 9 | Imágenes en Azure | Despliegue `poc-tarjetas-azure` (H1, escenario adoptado). Front Door (H3) pospuesto por costo: solo cambia `IMAGE_PUBLIC_BASE_URL` (ver *Escenario ideal* en el informe) |
| 10 | Imágenes privadas | `check:rules` (lectura sin firma rechazada) y `test:e2e` (enlace directo rechazado, sin App Check → 401, la URL firmada descarga) |
| 11 | Catálogo en un documento | `poc:emu` y `test:e2e`: el documento coincide con la colección. Manual: `?modo=documento` y `?modo=coleccion` |
| 12 | Remote Config + archivo de catálogo (A2 y B) | Manual en los dos despliegues: `?modo=remoteconfig` ([guía de pruebas](docs/guia-de-pruebas.md)). `check:images`: archivo sin URL y `/catalog` sin App Check → 401 |
| 13 | Ninguna URL usable desde las apps o el portal | `check:images` contra cada despliegue |
