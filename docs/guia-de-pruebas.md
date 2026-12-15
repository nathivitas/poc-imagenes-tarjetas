# Guía de pruebas: escenarios con y sin Remote Config

Esta guía explica cómo probar, paso a paso, cómo se entera la app de que cambió una tarjeta. Hay tres formas, y las tres funcionan en los dos despliegues (imágenes en Firebase y en Azure):

| Escenario | Cómo se entera la app | Estado |
|---|---|---|
| **Documento único** (adoptado) | Listener de Firestore sobre **un documento** con todo el catálogo | Probado · por defecto |
| **Remote Config + archivo** (A2 con Firebase, B sin Front Door con Azure) | Remote Config avisa la versión; la app baja `catalog/vN.json` | Probado |
| **Colección** | Listener de Firestore sobre la colección de productos | Probado · comparación |

En los tres casos: las imágenes viven aparte (privadas, versionadas, livianas), nada se empaqueta en la app, no hay polling y ninguna URL de imagen se puede usar por fuera de la app.

- [1. Enlaces](#1-enlaces)
- [2. Los escenarios, con diagramas](#2-los-escenarios-con-diagramas)
- [3. Pros y contras](#3-pros-y-contras)
- [4. Dónde quedan las imágenes y el catálogo en el dispositivo](#4-dónde-quedan-las-imágenes-y-el-catálogo-en-el-dispositivo)
- [5. Paso a paso en Azure Container Apps](#5-paso-a-paso-en-azure-container-apps)
- [6. Paso a paso desde el repositorio](#6-paso-a-paso-desde-el-repositorio)
- [7. Resultados medidos](#7-resultados-medidos)
- [8. Cambiar el modo por defecto](#8-cambiar-el-modo-por-defecto)

---

## 1. Enlaces

Dos despliegues en Azure Container Apps. Cada uno tiene su portal, su catálogo y su almacén de imágenes. El modo de la app se elige con `?modo=` en el enlace o con el selector **Catálogo** de la cabecera.

| | Imágenes en **Firebase** (naranja) | Imágenes en **Azure** (azul) |
|---|---|---|
| App · documento único | [abrir](https://poc-tarjetas-firebase.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/?modo=documento) | [abrir](https://poc-tarjetas-azure.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/?modo=documento) |
| App · Remote Config | [abrir](https://poc-tarjetas-firebase.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/?modo=remoteconfig) | [abrir](https://poc-tarjetas-azure.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/?modo=remoteconfig) |
| App · colección | [abrir](https://poc-tarjetas-firebase.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/?modo=coleccion) | [abrir](https://poc-tarjetas-azure.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/?modo=coleccion) |
| Portal de publicación | [abrir](https://poc-tarjetas-firebase.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/admin.html) | [abrir](https://poc-tarjetas-azure.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/admin.html) |
| Catálogo en Firestore | `cardProducts` · `catalogView/current` | `azure_cardProducts` · `azure_catalogView/current` |
| Señal en Remote Config | `catalog_version` | `azure_catalog_version` |
| Archivo de catálogo | `catalog/vN.json` en Cloud Storage | `catalog/vN.json` en Azure Blob |

> Las direcciones cambian si se reconstruye Azure (`npm run rebuild:azure`); el script muestra las nuevas.
> El portal exige iniciar sesión con Microsoft y el rol `CardImages.Publish`. La app no pide sesión.

---

## 2. Los escenarios, con diagramas

### Vista general

```mermaid
flowchart LR
  P["Portal<br/>(Entra ID)"] -->|foto| B["Backend Canales<br/>Azure Container Apps"]
  B -->|"1 · imagen vN (privada)"| S[("Almacén<br/>Firebase o Azure")]
  B -->|"2 · una transacción"| F[("Firestore<br/>productos + documento único + auditoría")]
  B -->|"3 · catalog/vN.json"| S
  B -->|"4 · catalog_version = N"| RC["Remote Config"]
  F -. "documento / colección<br/>aviso en vivo" .-> A["App web"]
  RC -. "remoteconfig<br/>aviso en vivo" .-> A
  A -->|"GET /catalog?v=N<br/>(solo remoteconfig, App Check)"| B
  A -->|"GET /images/url<br/>(App Check)"| B
  A -->|"URL firmada 10 min"| S
```

El backend escribe **siempre todo** (Firestore, archivo y señal): cambiar de escenario no requiere migración. Lo único que cambia es qué escucha la app.

### Escenario adoptado: documento único de Firestore

```mermaid
sequenceDiagram
  participant Portal
  participant Backend
  participant Almacén
  participant Firestore
  participant App
  Portal->>Backend: foto + token Entra ID
  Backend->>Almacén: guarda cards/oro/vN-huella.webp
  Backend->>Firestore: transacción: producto + documento único + auditoría
  Firestore-->>App: aviso en vivo (~0,1 s): documento único cambiado
  App->>Backend: GET /images/url + App Check
  Backend-->>App: URL firmada (10 min)
  App->>Almacén: descarga solo la imagen nueva
  Note over App: la muestra como blob: · 1 lectura de Firestore por apertura
```

### Escenario Remote Config + archivo (A2 con Firebase · B sin Front Door con Azure)

```mermaid
sequenceDiagram
  participant Portal
  participant Backend
  participant Almacén
  participant RC as Remote Config
  participant App
  Portal->>Backend: foto + token Entra ID
  Backend->>Almacén: guarda la imagen vN
  Backend->>Backend: Firestore (fuente de verdad y auditoría del backend)
  Backend->>Almacén: guarda catalog/vN.json (inmutable, sin URL)
  Backend->>RC: catalog_version = N
  RC-->>App: aviso en tiempo real (0,1–3,5 s)
  App->>Backend: GET /catalog?v=N + App Check
  Backend-->>App: catálogo vN (~0,1 s)
  App->>Backend: GET /images/url + App Check
  App->>Almacén: descarga la imagen con la URL firmada
  Note over App: no abre Firestore · 0 lecturas · al volver de segundo plano vuelve a consultar
```

### Escenario colección (solo para comparar)

```mermaid
sequenceDiagram
  participant Backend
  participant Firestore
  participant App
  Backend->>Firestore: transacción: producto + documento único + auditoría
  Firestore-->>App: aviso en vivo (~0,1 s): el producto cambiado
  Note over App: al abrir: 1 lectura por producto (20 productos = 20 lecturas)
```

### Qué recibe cada superficie (en los tres escenarios)

```mermaid
flowchart LR
  subgraph App["App web y Flutter"]
    A1["catálogo sin URL"] --> A2["GET /images/url + App Check"] --> A3["URL firmada 10 min"] --> A4["imagen como blob:"]
  end
  subgraph Portal["Portal (Entra ID)"]
    P1["GET /api/cards sin URL"] --> P2["GET /api/cards/:id/image"] --> P3["bytes, ninguna URL"] --> P4["miniatura como blob:"]
  end
  subgraph Internet["Cualquiera sin la app"]
    I1["enlace directo: 403 / 409"]
    I2["/images/url o /catalog sin App Check: 401"]
    I3["firma alterada o caducada: 403"]
    I4["portal sin sesión: 401"]
  end
```

---

## 3. Pros y contras

| | Documento único (adoptado) | Remote Config + archivo | Colección |
|---|---|---|---|
| Aviso a la app | ~0,1 s | 0,1–3,5 s | ~0,1 s |
| Publicación en el backend | 1,3–2,5 s en ACA (el backend escribe siempre todo) | igual; sin Remote Config sería ~1 s menos | igual |
| Lecturas de Firestore por la app | 1 por apertura | 0 | 1 por producto |
| Costo a 1.000 concurrentes* | ~US$ 3 al mes | ~US$ 0–2 al mes (solicitudes al backend) | ~US$ 25–51 al mes |
| Retiro urgente | instantáneo | segundos; más si la app está en segundo plano | instantáneo |
| App en segundo plano | se pone al día al volver | el tiempo real se pausa; la app vuelve a consultar al volver | se pone al día al volver |
| **Después de abrir sin conexión** | **avisa en 0,12 s al volver la red** | **el aviso en vivo tarda minutos (>4 min medido)**; un retiro urgente puede no llegar | avisa al volver la red |
| Sin conexión | caché de Firestore incluida | último catálogo guardado por la app (código propio) | caché de Firestore incluida |
| Seguridad del catálogo | reglas de Firestore (solo lectura) | `/catalog` con App Check y límite por IP | reglas de Firestore |
| Código en la app | mínimo | más: fetch, comparación, caché, reintentos | mínimo |
| Límite | ~3.000 productos (1 MiB) | sin límite práctico | sin límite práctico |
| Para qué sirve | **producción** | minimizar Firebase a solo una señal | comparar |

\* Solo el aviso y el catálogo; sin imágenes ni backend. Detalle en el [informe](resultados-poc.html).

### Comparación directa con lo que hay hoy

Lo que hay hoy es el **documento único de Firestore**. Comparado con Remote Config + archivo:

| | Firestore, documento único | Remote Config + archivo |
|---|---|---|
| El aviso llega a la app | ~0,1 s | 0,4–3,5 s |
| Publicación en el backend | ~1,5 s | ~3,3 s |
| Lecturas de Firestore por la app | 1 por apertura | 0 |
| Costo a 1.000 concurrentes | ~US$ 3 al mes | ~US$ 0–2 al mes (solicitudes al backend) |
| Sin conexión | caché de Firestore incluida | solo el último catálogo, guardado por código propio |
| Retirar una tarjeta con urgencia | instantáneo | segundos, y más si la app está en segundo plano |
| De la confirmación en Firestore a la imagen nueva en pantalla | 0,13 s | 4,4 s |
| Si la app abrió sin conexión y vuelve la red | avisa en **0,12 s** | el aviso en vivo **no volvió en 4 minutos** (el SDK espera cada vez más entre reintentos); solo se pone al día al reconectar, al volver a la pestaña o al reabrir |

Medido con el backend en la Mac contra Firebase real (15 dic 2026). La publicación de ~1,5 s es la del backend solo con Firestore; con Remote Config suma el archivo de catálogo y la plantilla de Remote Config. En Container Apps la PoC publica siempre las dos cosas, y el aviso de Remote Config midió 0,1–3,3 s ([sección 7](#7-resultados-medidos)).

> **⚠️ Punto débil de Remote Config: abrir sin conexión.** Si la app abre sin conexión, Firebase deja el aviso en vivo de Remote Config esperando entre reintentos cada vez más largos (y guarda esa espera entre aperturas). Al volver la red, el aviso en vivo **tardó más de 4 minutos** en volver en nuestra prueba; volver a suscribirse no lo acelera (probado y descartado). La app se pone al día al reconectar, al volver a la pestaña o al reabrir, **pero entre medio un retiro urgente de una tarjeta puede no llegar**. Con Firestore el cambio llegó en **0,12 s**. Es una razón más para quedarse con el **documento único de Firestore**.

**Conclusión:** Remote Config funciona, pero ahorra como mucho ~US$ 3 al mes a cambio de un aviso más lento, más código en la app y dos puntos débiles: en segundo plano y después de abrir sin conexión. El documento único de Firestore sigue siendo la elección.

---

## 4. Dónde quedan las imágenes y el catálogo en el dispositivo

**Las imágenes se guardan igual en los dos escenarios.** Lo único que cambia es dónde queda el **catálogo** (la lista de tarjetas con la versión de cada imagen). La página en sí la guarda un **service worker**, así que la app web abre sin conexión.

```mermaid
flowchart TB
  subgraph Nube
    S[("Almacén privado<br/>cards/oro/v18-huella.webp")]
    F[("Firestore<br/>catalogView/current")]
    B["Backend<br/>/catalog?v=N · /images/url"]
    H["Página y SDK de Firebase<br/>index.html, app.js, gstatic"]
  end
  subgraph Navegador["Navegador del usuario (mismo origen de la app)"]
    SW["Cache Storage «app-shell-v1»<br/>service worker: página + SDK<br/>nunca imágenes ni URL"]
    CS["Cache Storage «card-images-v1»<br/>clave: /__card-images/ + ruta versionada<br/>solo las versiones del catálogo vigente"]
    IDB["IndexedDB «firestore/…/main»<br/>catálogo (modo documento)"]
    LS["localStorage «catalog-file:catalog_version»<br/>último catálogo (modo remoteconfig, ~1 KB)"]
    M["Memoria de la pestaña<br/>blob: que ve la página"]
  end
  subgraph Movil["iOS y Android (Flutter)"]
    D["Carpeta de soporte de la app<br/>card-images/cards__oro__v18-huella.webp"]
  end
  H --> SW
  S -- "URL firmada 10 min" --> CS
  S -- "URL firmada 10 min" --> D
  F -- "documento" --> IDB
  B -- "/catalog?v=N" --> LS
  CS --> M
```

| Qué | Firestore, documento único | Remote Config + archivo |
|---|---|---|
| **Imágenes** (app web) | Cache Storage `card-images-v1`, una entrada por versión, con la ruta versionada como clave (`/__card-images/cards/tarjeta-oro/v18-….png`). No es una URL real: no sale del navegador | **Igual** |
| Cómo se muestran | Como `blob:` creado desde esa caché; sin clic derecho ni arrastre | **Igual** |
| Versiones viejas | Se borran solas: cuando llega un catálogo del servidor, la app borra las versiones que ya no están en él («caché de imágenes: 1 versión vieja borrada») | **Igual** |
| **Catálogo** | IndexedDB `firestore/[DEFAULT]/<proyecto>/main`, lo maneja el SDK de Firestore (caché persistente) | localStorage `catalog-file:catalog_version` (en Azure, `catalog-file:azure_catalog_version`), ~1 KB, lo maneja nuestro código |
| Señal de versión | IndexedDB `firebase_remote_config` (solo el número, se muestra en pantalla) | IndexedDB `firebase_remote_config`: es el aviso |
| **Página** (service worker `sw.js`) | Cache Storage `app-shell-v1`: `/`, `styles.css`, `app.js`, `catalog-mode.js`, `deploy-badge.js`, `firebase-config.js` y los 4 archivos del SDK de Firebase. Primero la red, sin conexión lo guardado | **Igual** |
| Lo que el service worker **no** guarda | `/images/url`, `/catalog`, `/api/…`, el portal y las URL firmadas del almacén: siempre van a la red | **Igual** |
| Copia en la caché HTTP del navegador | La descarga con la URL firmada puede quedar en la caché HTTP, con esa URL como clave; esa URL deja de servir a los 10 minutos | Igual, y además `/catalog?v=N`, que es inmutable: al recargar se sirve en 1 ms sin red |
| Al cerrar la pestaña | Todo lo anterior se conserva; los `blob:` desaparecen | Igual |
| **App Flutter en iOS y Android** | Un archivo por versión en la carpeta de soporte de la app (`card-images/`, privada, el sistema no la vacía), con la ruta como nombre. Abre sin conexión con lo que ya tenía; las versiones viejas se borran igual que en web. El catálogo, en la caché de Firestore (activada por defecto en móvil) | No aplica: Flutter usa siempre el documento |
| App Flutter en web | Imágenes en memoria (en web no hay disco): se vuelven a descargar al reabrir | No aplica |

Ninguna de estas copias contiene una URL que funcione fuera de la app: la clave de Cache Storage y el nombre de archivo en el móvil son rutas sin firma, y el catálogo tampoco trae URL. `check:images` revisa también `sw.js`.

### Resultados de la prueba en el navegador

Medido el 15 dic 2026 con dos perfiles de navegador vacíos, uno por modo, contra Firebase real (backend local con App Check en monitoreo, para que el navegador automatizado pueda cargar imágenes), con el service worker y el borrado de versiones viejas.

| Paso | Firestore, documento único | Remote Config + archivo |
|---|---|---|
| 1 · Primera apertura | 2 imágenes a Cache Storage; catálogo en IndexedDB; página y SDK en `app-shell-v1` (~1 MB, una vez) | Las mismas 2 imágenes; catálogo en localStorage (1 KB); sin base de Firestore |
| 2 · Publicar Tarjeta Oro | Se descarga la versión nueva y **se borra la anterior**. **0,11 s** de la confirmación a la imagen en pantalla | Igual en Cache Storage; catálogo en 0,16 s tras el aviso. **5,2 s** de la confirmación a la imagen en pantalla |
| 3 · Recargar | **0 descargas**: catálogo desde IndexedDB e imágenes desde Cache Storage | **0 descargas**: catálogo en 1 ms (caché HTTP) e imágenes desde Cache Storage |
| 4 · Sin conexión, sin recargar | Todo sigue en pantalla; «desde caché / sin conexión» | Igual |
| 4b · Publicar sin conexión y reconectar | Firestore entrega el cambio solo; se descarga la versión nueva y se borra la vieja | Nuestro código consulta al reconectar: catálogo en 0,16 s; se descarga la versión nueva y se borra la vieja |
| 5 · Sin conexión y **recargar** | **Abre**: página del service worker, catálogo de IndexedDB, imágenes de Cache Storage, 0 descargas, «desde caché / sin conexión» | **Abre**: igual, con el catálogo de localStorage |
| 6 · Reconectar y publicar | Firestore entrega el cambio en **0,12 s** | El canal en tiempo real de Remote Config **no se recuperó en 4 minutos**; al volver a primer plano o reabrir, la app se pone al día |

**Qué se concluye:**

- Imágenes: mismo lugar, mismo tamaño y misma regla en los dos escenarios. Cada versión se descarga **una vez por navegador** y las viejas se borran.
- La app web **abre sin conexión** en los dos escenarios gracias al service worker.
- Catálogo: Firestore lo guarda y lo sincroniza solo, también después de abrir sin conexión. Con Remote Config lo guarda y lo actualiza nuestro código.
- **Nuevo punto débil de Remote Config:** si la app abrió sin conexión, el SDK deja el canal en tiempo real esperando reintentos cada vez más espaciados (los guarda entre aperturas) y tarda minutos en volver. Volver a suscribirse no lo acelera (probado). La app se pone al día al reconectar, al volver a primer plano y al reabrir, pero entre medio un retiro urgente puede no llegar. Firestore no tiene este problema.

### Caché en disco de Flutter (iOS y Android)

`mobile/lib/image_disk_cache_io.dart`, con pruebas en `mobile/test/image_disk_cache_test.dart` (`flutter test`: 5 de 5):

- sin archivo, devuelve vacío y la app descarga;
- guarda y lee los mismos bytes, con la ruta como nombre y sin URL;
- lo guardado sigue ahí en la próxima apertura;
- borra las versiones que ya no están en el catálogo, y los temporales de escrituras interrumpidas;
- rechaza rutas que saldrían de la carpeta (`../`).

Las pruebas corren en la máquina virtual de Dart, la misma base que en iOS y Android. Falta probarla en un teléfono o un simulador (en este equipo no hay ninguno configurado). En la pantalla, **Imágenes: red · disco** muestra cuántas se bajaron y cuántas salieron del disco.

---

## 5. Paso a paso en Azure Container Apps

Necesitas un navegador normal: los navegadores automatizados no obtienen el token de App Check y ven las tarjetas sin imagen (documento) o sin catálogo (Remote Config) y, para publicar, una cuenta con el rol `CardImages.Publish`.

### Prueba 1 · Abrir la app en cada escenario

1. Abre la app **Firebase · documento único** y la app **Firebase · Remote Config** en dos pestañas, una al lado de la otra.
2. Verifica en cada una:
   - la franja naranja y la etiqueta **FIREBASE**, con el escenario a la derecha;
   - la píldora **en vivo** (documento) o **en vivo (Remote Config)**;
   - en **Eventos**: `catálogo inicial: … 1 documento` o `modo remoteconfig: Firestore no se usa` y `catálogo vN descargado (al abrir)`;
   - las tarjetas con imagen. El canal se cambia con **Canal**.

### Prueba 2 · Publicar con las dos apps abiertas

1. Abre el **portal** de Firebase en una tercera pestaña y pulsa **Iniciar sesión con Microsoft**.
2. En **Producto (id)** escribe `tarjeta-oro`, pulsa **Generar diseño de prueba** y luego **Publicar**.
3. En la app con documento único: la imagen cambia en menos de un segundo. **Último aviso** muestra el tiempo desde la publicación.
4. En la app con Remote Config: aparece `Remote Config: cambió catalog_version → N` y `catálogo vN descargado (aviso en tiempo real)`, y luego la imagen cambia. **Último aviso** muestra el tiempo desde la señal hasta el catálogo.
5. Compara: con Remote Config llega más tarde (0,1–3,5 s después). Deja **visible** la pestaña de Remote Config: en segundo plano la señal se pausa (ver prueba 4).

### Prueba 3 · Retirar y reactivar

1. En el portal, **Retirar** Tarjeta Platinum: desaparece de las dos apps (más tarde en la de Remote Config).
2. **Reactivar**: vuelve en las dos.

### Prueba 4 · App en segundo plano (punto débil de Remote Config)

1. Deja abierta la app con Remote Config y cambia a otra pestaña durante un minuto.
2. Publica otra imagen desde el portal.
3. Vuelve a la pestaña: el registro muestra `catálogo vN descargado (al volver a primer plano)` si el aviso en tiempo real no había llegado.
4. Con documento único, al volver, Firestore entrega el cambio sin código extra.

### Prueba 5 · App cerrada

1. Cierra las dos apps, publica y vuelve a abrirlas.
2. Las dos muestran la versión nueva al abrir: documento único desde Firestore; Remote Config con la consulta al abrir.

### Prueba 6 · Sin conexión, y dónde quedan las imágenes

1. Con las dos apps abiertas, abre DevTools → **Application**:
   - **Cache Storage → card-images-v1**: una entrada por versión de imagen, en los dos escenarios.
   - **IndexedDB → firestore/[DEFAULT]/…/main**: solo en documento único.
   - **Local storage → catalog-file:catalog_version**: solo en Remote Config.
2. DevTools → **Network** → **Offline** (sin recargar): las dos siguen mostrando todo y la píldora pasa a **desde caché / sin conexión**.
3. Publica desde el portal (en otra ventana, con conexión) y vuelve a **No throttling**: documento único se pone al día solo; Remote Config muestra `catálogo vN descargado (al volver la conexión)`.
4. Con **Offline** puesto, **recarga**: la app abre igual (service worker), con el catálogo y las imágenes guardados. En **Application → Cache Storage → app-shell-v1** está la página; en **Service workers**, `sw.js` activo.
5. Publica dos veces seguidas y mira **card-images-v1**: queda solo la versión vigente de cada tarjeta.

### Prueba 7 · Ninguna URL usable

1. Clic derecho sobre una imagen: no hay menú. Arrastrarla tampoco funciona.
2. DevTools → **Elements**: la imagen es `blob:…`, que solo existe en esa pestaña.
3. Abre en otra pestaña `…/catalog` o `…/images/url?productId=tarjeta-oro`: responde **401** (sin App Check).
4. En el portal, las miniaturas también son `blob:`; DevTools → **Network** → `/api/cards`: no trae URL.
5. Abre `…/admin.html` en una ventana privada sin iniciar sesión: la lista no carga (`/api/cards` → 401).

### Prueba 8 · Lo mismo con imágenes en Azure

Repite las pruebas 1 a 7 con los enlaces de la columna **Azure** (franja azul). Con Remote Config, este es el escenario B sin Front Door: imágenes y archivo de catálogo en Azure Blob, señal en Remote Config (`azure_catalog_version`).

---

## 6. Paso a paso desde el repositorio

Repositorio: <https://github.com/nathivitas/poc-imagenes-tarjetas>. Funciona en Windows (PowerShell) y macOS (Terminal); la instalación está en el [README](../README.md).

### Probar en local

```powershell
npm install
npm start                      # http://localhost:3000 (modo de CATALOG_MODE en .env; por defecto documento)
```

Abre las mismas pruebas con:

- <http://localhost:3000/?modo=documento>
- <http://localhost:3000/?modo=remoteconfig>
- <http://localhost:3000/?modo=coleccion>
- <http://localhost:3000/admin.html> (portal)

### Verificaciones automáticas

| Comando | Qué prueba | Dónde |
|---|---|---|
| `npm run poc:emu` | Reglas, publicación, retiro, auditoría, documento único = colección, `/catalog` sin App Check → 401, portal sin URL. Corre la prueba de punta a punta en modo documento y en modo colección | Emuladores, sin nube |
| `npm run test:e2e` | Lo mismo contra el proyecto real | Firebase real |
| `npm run check:images -- --url <app>` | Ninguna imagen se puede ver ni encontrar por fuera de la app: almacén, firmas, catálogo (documento, colección y archivo), `/images/url`, `/catalog`, portal y páginas | Proyecto real y app desplegada |
| `npm run check:rules` | Las apps solo leen; nadie escribe sin identidad | Firebase real |

Para el despliegue de Azure, `check:images` usa su almacén y su catálogo:

```powershell
$env:IMAGE_STORE="azure"; $env:CATALOG_PREFIX="azure_"
npm run check:images -- --url https://poc-tarjetas-azure.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io
Remove-Item Env:IMAGE_STORE, Env:CATALOG_PREFIX
```

En macOS: `IMAGE_STORE=azure CATALOG_PREFIX=azure_ npm run check:images -- --url …`.

---

## 7. Resultados medidos

Medidos el 15 dic 2026 en **Azure Container Apps** (los dos despliegues), con un navegador sin ventana y las dos apps abiertas a la vez. Se publicó Tarjeta Oro y se retiró y reactivó Tarjeta Platinum varias veces.

| Medición | Firebase · documento | Firebase · Remote Config | Azure · documento | Azure · Remote Config |
|---|---|---|---|---|
| Respuesta del backend al publicar o retirar* | 1,6–2,5 s | 1,6–2,5 s | 1,3–1,7 s | 1,3–1,7 s |
| Aviso en la app después de esa respuesta | ~2 ms (llega antes) | 0,1–1,1 s | ~2 ms (llega antes) | 0,4–3,3 s |
| Lecturas de Firestore por la app | 1 por apertura | 0 | 1 por apertura | 0 |
| `check:images` | 23 de 23 | (incluido) | 22 de 22 | (incluido) |

\* El backend escribe siempre todo (Firestore, archivo de catálogo y señal de Remote Config), así que su tiempo es el mismo en los dos escenarios. Con documento único el aviso de Firestore llega a la app **antes** de que el portal reciba la respuesta, porque el backend todavía está publicando el archivo y la señal de Remote Config.

En local (backend en la Mac, Firebase real) la descarga del catálogo tras la señal tomó 0,13–0,14 s.

### Lo que apareció en las pruebas

- **App Check frena al navegador automatizado.** El navegador sin ventana no obtuvo token (`appCheck/initial-throttle`). Con documento único la lista de tarjetas se ve (Firestore es de lectura), pero **ninguna imagen carga** (`/images/url` → 401). Con Remote Config **ni siquiera el catálogo** carga (`/catalog` → 401): la señal llega (`Remote Config: cambió catalog_version → N`) pero la descarga se rechaza. Es la protección funcionando. En un navegador normal no pasa.
- **Remote Config se pausa en pestañas en segundo plano.** Con varias pestañas abiertas, solo la visible recibió las señales; en las otras pasaron más de 2 minutos sin aviso. Al volver a la pestaña, la app consulta otra vez y se pone al día (`al volver a primer plano`). Con documento único no pasa: Firestore entrega el cambio al volver, sin código propio.
- **La señal de Remote Config varía.** De 0,1 a 3,3 s en estas pruebas. El aviso de Firestore fue siempre inmediato.

## 8. Cambiar el modo por defecto

El modo por defecto de cada despliegue es la variable `CATALOG_MODE` (`document`, `remoteconfig` o `collection`). `?modo=` en el enlace lo cambia solo para esa pestaña.

```powershell
az containerapp update -g rg-poc-tarjetas -n poc-tarjetas-azure --set-env-vars CATALOG_MODE=remoteconfig
```

Requisitos de `remoteconfig`: `REMOTE_CONFIG_ENABLED=true` (lo está en los dos despliegues). La app Flutter usa el documento único aunque el modo sea `remoteconfig`: en esta PoC, Remote Config se implementó solo en la app web.
