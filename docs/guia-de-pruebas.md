# Guía de pruebas: escenarios con y sin Remote Config

Esta guía explica cómo probar, paso a paso, cómo se entera la app de que cambió una tarjeta. Hay tres formas, y las tres funcionan en los dos despliegues (imágenes en Firebase y en Azure):

| Escenario | Cómo se entera la app | Estado |
|---|---|---|
| **Documento único** (adoptado) | Listener de Firestore sobre **un documento** con todo el catálogo | Probado · por defecto |
| **Remote Config + archivo** (A2 con Firebase, B sin Front Door con Azure) | Remote Config avisa la versión; la app baja `catalog/vN.json` | Probado |
| **Colección** | Listener de Firestore sobre la colección de productos | Probado · comparación |

**¿Clonaste el repositorio y no tienes acceso a las cuentas de la PoC?** Ve a [Probar en local: tres niveles](#probar-en-local-tres-niveles): sin ninguna cuenta, con tu tenant de Entra ID o con tus propias cuentas.

En los tres casos: las imágenes viven aparte (privadas, versionadas, livianas), nada se empaqueta en la app, no hay polling y ninguna URL de imagen se puede usar por fuera de la app.

- [1. Enlaces](#1-enlaces)
- [2. Los escenarios, con diagramas](#2-los-escenarios-con-diagramas)
- [3. Pros y contras](#3-pros-y-contras)
- [4. Dónde quedan las imágenes y el catálogo en el dispositivo](#4-dónde-quedan-las-imágenes-y-el-catálogo-en-el-dispositivo)
- [5. Paso a paso en Azure Container Apps](#5-paso-a-paso-en-azure-container-apps)
- [6. Paso a paso desde el repositorio](#6-paso-a-paso-desde-el-repositorio) · [probar en local sin cuentas](#probar-en-local-tres-niveles)
- [7. Resultados medidos](#7-resultados-medidos)
- [8. Cambiar el modo por defecto](#8-cambiar-el-modo-por-defecto)
- [9. Prueba de la app Flutter en Android (emulador)](#9-prueba-de-la-app-flutter-en-android-emulador)
- [10. Pruebas de falla: sin internet y backend caído](#10-pruebas-de-falla-sin-internet-y-backend-caído)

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
| Si la app abrió sin conexión y vuelve la red | avisa en **0,12 s** | con el SDK tal cual, el aviso en vivo **no volvió en 4 minutos** (el SDK espera cada vez más entre reintentos); la PoC lo compensa con código propio (ver abajo) |
| Con todas las ventanas visibles, después de varias horas de uso | siempre al instante | con el SDK tal cual, una ventana **quedó atrasada 103 s** hasta recargar; la PoC lo compensa con código propio |

Medido con el backend en la Mac contra Firebase real (15 dic 2026). La publicación de ~1,5 s es la del backend solo con Firestore; con Remote Config suma el archivo de catálogo y la plantilla de Remote Config. En Container Apps la PoC publica siempre las dos cosas, y el aviso de Remote Config midió 0,1–3,3 s ([sección 7](#7-resultados-medidos)).

> **⚠️ Punto débil de Remote Config: abrir sin conexión.** Si la app abre sin conexión, Firebase deja el aviso en vivo de Remote Config esperando entre reintentos cada vez más largos (y guarda esa espera entre aperturas). Al volver la red, el aviso en vivo **tardó más de 4 minutos** en volver en nuestra prueba; volver a suscribirse no lo acelera (probado y descartado). La app se pone al día al reconectar, al volver a la pestaña o al reabrir, **pero entre medio un retiro urgente de una tarjeta puede no llegar**. Con Firestore el cambio llegó en **0,12 s**. Es una razón más para quedarse con el **documento único de Firestore**.

> **⚠️ Punto débil de Remote Config: el aviso en vivo se atrasa sin avisar.** Probando con las tres ventanas visibles (portal, documento único y Remote Config), se publicó Tarjeta Oro v34. La app con documento único la mostró al instante; la de Remote Config **se quedó en v33** y no cambió hasta recargar. Al recargar, el registro mostró `tarjeta-oro: imagen v33 → v34 · 103048 ms`: **103 segundos de atraso**.
>
> ![Las tres ventanas: el portal publicó v34, la app con documento único muestra v34 y la de Remote Config sigue en v33](img/remote-config/01-ventana-remote-config-atrasada.png)
>
> ![Registro de la app con Remote Config al recargar: imagen v33 → v34 · 103048 ms](img/remote-config/02-al-recargar-103-s.png)
>
> **Por qué pasa** (leído en el código del SDK web 13.5.1):
> - Cada vez que se corta la conexión en vivo (pestaña oculta, ventana tapada, red que va y viene, equipo suspendido), el SDK cuenta un corte y **espera 1, 2, 4, 8… minutos** antes de reconectar.
> - Esa espera **se guarda en el navegador** (IndexedDB `firebase_remote_config`, clave `…,realtime_backoff_metadata`) y **sobrevive a las recargas**. Después de una tarde de pruebas, una apertura nueva puede arrancar ya esperando.
> - El SDK **no avisa** de estos cortes: solo los registra en modo depuración. La pastilla «en vivo» no se entera.
> - Cuando sí llega la señal, el SDK descarga la plantilla nueva con 3 intentos; si la plantilla todavía no está disponible, no hay cambio y la app no se entera.
> - **Las pestañas del mismo sitio se pisan.** Comparten el almacenamiento de Remote Config, y el SDK solo avisa si la versión de la plantilla es mayor que la activa guardada. Si otra pestaña (por ejemplo, la de documento único, que también escucha Remote Config para mostrar el número) la activa primero, **esta pestaña no recibe el aviso**. Se vio en Azure: la de documento único registró `cambió azure_catalog_version → 20` y la de Remote Config siguió mostrando Tarjeta Platinum retirada.
>
> **Qué hace ahora la PoC (código propio en `web/app.js`, no es lo que hace el SDK por defecto):**
> 1. Al abrir, **borra la espera guardada** por el SDK y lo anota en el registro (`Remote Config: espera de reconexión del SDK borrada al abrir (N cortes, faltaban X s)`).
> 2. Al volver la red o al volver la ventana a primer plano, borra la espera otra vez y **se vuelve a suscribir**.
> 3. Ante cada señal, si Remote Config todavía trae la versión vieja, **pide al backend el catálogo vigente** (`/catalog?v=latest`). Ante un error del aviso en vivo, también.
> 4. La pestaña que recibe la señal **la reenvía a las demás pestañas** del mismo sitio (`BroadcastChannel`); en el registro aparece `aviso reenviado por otra pestaña`.
>
> Probado plantando una espera de 10 minutos y 4 cortes: la app la borró al abrir y los 3 cambios siguientes llegaron en 1,4–2,4 s. Con las dos pestañas abiertas en el mismo navegador, de 7 cambios la de Remote Config recibió los 7, pero **3 solo gracias al reenvío**: sin él, se habría quedado atrasada en esos 3.
>
> **Esto hace que Remote Config se vea mejor en la PoC de lo que se comportaría en una app que use el SDK tal cual.** Tocar el almacenamiento interno del SDK es frágil: puede dejar de funcionar con cualquier versión nueva de Firebase, y en Flutter (iOS y Android) el SDK nativo tiene su propia lógica, que no se puede tocar así. Firestore no necesita nada de esto.

**Conclusión:** Remote Config funciona, pero ahorra como mucho ~US$ 3 al mes a cambio de un aviso más lento, más código en la app y tres puntos débiles: en segundo plano, después de abrir sin conexión y atrasos silenciosos del aviso en vivo, que la PoC compensa con código propio frágil. El documento único de Firestore sigue siendo la elección.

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

Las pruebas corren en la máquina virtual de Dart, la misma base que en iOS y Android. **Además se probó en un emulador de Android**, de punta a punta: ver [sección 9](#9-prueba-de-la-app-flutter-en-android-emulador). En iOS falta (Xcode no está instalado en el equipo de pruebas). En la pantalla, **Imágenes: red · disco** muestra cuántas se bajaron y cuántas salieron del disco.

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
2. **Reactivar**: vuelve en las dos, **con su imagen** y sin recargar (sale de la caché local, sin descargarla).

> **Las ventanas tapadas cuentan como segundo plano.** En macOS, al hacer clic en la ventana del portal solo esa ventana de Chrome pasa al frente; si las otras quedan **completamente tapadas** (por ejemplo, por el editor), Chrome las trata como ocultas. Firestore sigue avisando igual, pero **Remote Config pausa el aviso en vivo** y la app de Remote Config no cambia hasta que su ventana vuelve a verse (entonces se pone al día sola, «al volver a primer plano») o se recarga. Para la demo: **Ventana → Traer todo al frente** en Chrome, o que ninguna otra aplicación tape las ventanas. Es el mismo punto débil de la [prueba 4](#prueba-4--app-en-segundo-plano-punto-débil-de-remote-config), en una situación cotidiana.

> **Corregido el 15 dic 2026:** al reactivar una tarjeta (o volver a un canal) la imagen quedaba en blanco hasta recargar. La app recordaba la versión mostrada por producto y no por elemento, así que la tarjeta nueva no cargaba su imagen. Ahora la versión se guarda en cada `<img>`; probado con 3 retiros y reactivaciones seguidos y cambio de canal, en los dos modos.

### Prueba 4 · App en segundo plano (punto débil de Remote Config)

1. Deja abierta la app con Remote Config y cambia a otra pestaña durante un minuto.
2. Publica otra imagen desde el portal.
3. Vuelve a la pestaña: el registro muestra `catálogo vN descargado (al volver a primer plano)` si el aviso en tiempo real no había llegado.
   Si el SDK había acumulado espera entre reconexiones, también aparece `Remote Config: espera de reconexión del SDK borrada al volver a primer plano`. Es código propio de la PoC, no del SDK.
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

### Probar en local: tres niveles

Para quien clona el repositorio. El código no contiene datos de ninguna cuenta: los scripts crean todo en las cuentas con las que inicias sesión. Elige el nivel según qué quieras ver:

| Nivel | Qué necesitas | Qué ves | Qué no ves |
|---|---|---|---|
| **1. Sin cuentas** | Node.js 22.9+, Git, Java 21+ | Portal, backend y app en tu equipo; publicar, retirar, reactivar, canales, sin conexión; inicio de sesión **simulado** | Remote Config en vivo, App Check, Azure Blob, inicio de sesión de Microsoft |
| **2. Con tu tenant de Entra ID** | Lo del nivel 1 + Azure CLI y poder registrar aplicaciones en tu tenant | Todo lo del nivel 1, con **inicio de sesión real de Microsoft** | Remote Config en vivo, App Check, Azure Blob |
| **3. Con tus cuentas de Azure y Firebase** | Proyecto de Firebase, suscripción de Azure y tenant | Todo, igual que los despliegues de la PoC | — |

```mermaid
flowchart LR
  subgraph N1["1 · Sin cuentas: npm run local"]
    P1["Portal<br/>identidad simulada"] --> B1["Backend<br/>localhost:3000"]
    B1 --> E1[("Emuladores<br/>Firestore + Storage")]
    E1 -. aviso en vivo .-> A1["App web"]
  end
  subgraph N2["2 · Tu tenant: setup:entra -- --local"]
    M2["Microsoft<br/>tu tenant"] --> P2["Portal"] --> B2["Backend<br/>localhost:3000"]
    B2 --> E2[("Emuladores")]
    E2 -. aviso en vivo .-> A2["App web"]
  end
  subgraph N3["3 · Tus cuentas: secciones 1 a 9 del README"]
    M3["Microsoft<br/>tu tenant"] --> P3["Portal"] --> B3["Backend<br/>Container Apps o local"]
    B3 --> F3[("Tu Firebase<br/>Firestore + Remote Config")]
    B3 --> Z3[("Tu almacén<br/>Azure Blob o Firebase")]
    F3 -. aviso en vivo .-> A3["App web y Flutter"]
  end
```

#### Nivel 1 · Sin cuentas

```powershell
git clone https://github.com/nathivitas/poc-imagenes-tarjetas.git
cd poc-imagenes-tarjetas
npm ci
npm run local
```

1. Espera la línea `Backend Canales en http://localhost:3000 (auth=dev, …)` (unos 5 segundos).
2. Abre lado a lado el portal <http://localhost:3000/admin.html> y la app <http://localhost:3000/>. Los datos de los emuladores están en <http://localhost:4000>.
3. Arriba a la derecha del portal están **Usuario** y **Rol**: escribe cualquier nombre (queda en la auditoría) y deja el rol `CardImages.Publish`.
4. **Publicar:** en *Producto (id)* escribe o elige `tarjeta-oro`, pulsa **Generar diseño de prueba** y **Publicar**. La app cambia la imagen sola, sin recargar, en menos de un segundo. En *Eventos*: `tarjeta-oro: imagen v1 → v2`.
5. **Retirar y reactivar** Tarjeta Platinum: desaparece de la app y vuelve con su imagen.
6. **Canal:** en la app, cambia entre Persona y Empresas.
7. **Sin permiso:** cambia el rol a `Viewer (sin permiso)` y prueba publicar o retirar: el backend responde **403**.
8. **Sin conexión:** sigue la [prueba 6](#prueba-6--sin-conexión-y-dónde-quedan-las-imágenes) con `http://localhost:3000`.
9. Para detener: **Ctrl+C**. Los datos se borran; al volver a iniciar se cargan otra vez las 3 tarjetas.

Diferencias con los despliegues:
- **Remote Config** no tiene emulador. Con `?modo=remoteconfig` la app carga el catálogo al abrir, pero no recibe avisos en vivo.
- **App Check** está apagado, para que la app cargue las imágenes sin reCAPTCHA. Por eso `/catalog` y `/images/url` abiertos a mano responden **200**, y la [prueba 7](#prueba-7--ninguna-url-usable) solo se cumple en parte. `npm run poc:emu` sí comprueba el 401: arranca su propio backend con App Check exigido.
- La identidad simulada **solo funciona en local**. Los despliegues la rechazan con **401**.

#### Nivel 2 · Con tu tenant de Entra ID

```powershell
az login --tenant <tu-tenant-id> --scope https://graph.microsoft.com//.default
npm run setup:entra -- --local
npm run local
```

1. `setup:entra -- --local` crea en tu tenant la aplicación `poc-tarjetas-portal` con el rol `CardImages.Publish`, te asigna el rol y escribe tus valores en `.env.local` (no se sube a git). Se puede repetir sin riesgo.
2. `npm run local` lee `.env.local`: la línea de inicio dice `auth=entra` y el portal muestra **Iniciar sesión con Microsoft** en lugar de Usuario y Rol.
3. Inicia sesión y repite los pasos 4 a 8 del nivel 1. En la auditoría aparece tu cuenta.
4. **Sin el rol:** pide a otra persona de tu tenant que inicie sesión sin asignarle el rol. Entra ID no la deja entrar, porque la aplicación solo admite usuarios asignados. Para darle acceso: Entra ID → Aplicaciones empresariales → `poc-tarjetas-portal` → Usuarios y grupos → `CardImages.Publish`.
5. Para volver al nivel 1, borra `.env.local`.

El id del tenant está en el portal de Azure → **Microsoft Entra ID** → *Id. de inquilino*. Con una cuenta personal de Microsoft, es el tenant que se creó con tu suscripción de Azure.

#### Nivel 3 · Con tus cuentas de Azure y Firebase

Sigue las secciones 1 a 9 del [README](../README.md#con-tus-propias-cuentas-de-azure-y-firebase-todo-real): generas tu propia clave `service-account.json` y tu `.env` con `setup:real`, `setup:azure`, `setup:entra` y `setup:appcheck`, y despliegas con `npm run rebuild:azure`. Después, las pruebas 1 a 8 de la [sección 5](#5-paso-a-paso-en-azure-container-apps) con tus enlaces. `npm run teardown:azure` borra todo lo de Azure al terminar.

#### Resultados (15 dic 2026, clon limpio del repositorio público, sin `.env` ni claves)

| Prueba | Resultado |
|---|---|
| Nivel 1: arranque de `npm run local` | listo en ~5 s, con 3 tarjetas |
| Nivel 1: publicar desde el portal | la app cambió la imagen 267 ms después del clic, sin recargar |
| Nivel 1: rol `Viewer` / sin usuario | 403 / 401 |
| Nivel 2: token real de Entra | 200; retiró una tarjeta |
| Nivel 2: identidad simulada | 401 |
| Despliegues: identidad simulada y token falso sin firma | 401 en los dos |
| `npm run poc:emu` | 59 de 59 |

No se pudo automatizar la ventana de inicio de sesión de Microsoft (la completa una persona); la dirección de retorno de `localhost:3000` queda registrada por `setup:entra`.

### Con los servicios reales

Requiere `.env` y `service-account.json`:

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
| `npm run poc:emu` | Arranca su propio backend con App Check exigido. Reglas, publicación, retiro, auditoría, documento único = colección, `/catalog` sin App Check → 401, portal sin URL. Corre la prueba de punta a punta en modo documento y en modo colección | Emuladores, sin nube |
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
- **En Azure, la ventana de Remote Config no quitó Tarjeta Platinum al retirarla**, mientras la de documento único sí. Las dos pestañas comparten el almacenamiento de Remote Config y la otra activó la versión primero, así que el SDK no avisó a esta. La PoC ahora reenvía la señal entre pestañas.
- **Remote Config se atrasó 103 s con todas las ventanas visibles** (prueba manual en Chrome, después de varias horas de pruebas). La causa es la espera entre reconexiones que el SDK guarda en el navegador. La PoC ahora la borra y consulta al backend ante cada señal ([detalle](#comparación-directa-con-lo-que-hay-hoy)).

## 8. Cambiar el modo por defecto

El modo por defecto de cada despliegue es la variable `CATALOG_MODE` (`document`, `remoteconfig` o `collection`). `?modo=` en el enlace lo cambia solo para esa pestaña.

```powershell
az containerapp update -g rg-poc-tarjetas -n poc-tarjetas-azure --set-env-vars CATALOG_MODE=remoteconfig
```

Requisitos de `remoteconfig`: `REMOTE_CONFIG_ENABLED=true` (lo está en los dos despliegues). La app Flutter usa el documento único aunque el modo sea `remoteconfig`: en esta PoC, Remote Config se implementó solo en la app web.

---

## 9. Prueba de la app Flutter en Android (emulador)

Prueba de punta a punta de la app Flutter **compilada para Android** (APK de depuración), en un emulador, contra Firebase real. Objetivo: confirmar en Android lo mismo que en web (catálogo en vivo sin polling, imágenes privadas, caché) más lo propio del móvil: **imágenes guardadas en disco**, **apertura sin conexión** y **borrado de versiones viejas**.

**Resultado: funciona.** Catálogo en vivo, imágenes en disco, apertura en modo avión, puesta al día al reconectar, retiro y reactivación en vivo, y versiones viejas borradas. Contra el backend desplegado las imágenes se rechazan, como corresponde, porque la app de Android todavía no tiene App Check (ver [9.7](#97-pendiente-para-producción-en-android)).

### 9.1 Entorno

| | |
|---|---|
| Fecha | 15 dic 2026 |
| Equipo | Mac mini con Apple Silicon (arm64), macOS 27.3 |
| Emulador | `poc_pixel`: Pixel 7, **Android 16 (API 36)**, imagen `system-images;android-36;google_apis;arm64-v8a`, sin ventana (`-no-window`) |
| Flutter | 3.50.1 (stable) · JDK 17 (Homebrew `openjdk@17`) · Gradle con NDK y CMake que instala solo la primera vez |
| App | `com.poc.tarjetas.tarjetas_app`, APK de depuración `arm64`, modo `document` (documento único) |
| Firebase | Proyecto real. Se usan las opciones de la **app web registrada** (todavía no hay una app de Android registrada): Firestore funciona igual |
| Backend | Local, en la Mac, puerto 3100, con `IMAGE_APPCHECK=monitor`. El emulador lo ve como `http://10.0.2.2:3100` |
| Almacén | Cloud Storage para Firebase (privado, URL firmadas de 10 min) |

**Por qué un backend local con App Check en monitoreo:** los backends desplegados exigen App Check (`enforce`). En Android, App Check usa Play Integrity, que un emulador no supera y que requiere registrar la app de Android en Firebase. La app de Android todavía no lo tiene, así que contra los backends desplegados las imágenes se rechazan (probado en [9.5](#95-contra-el-backend-desplegado-app-check-exigido)). Para probar todo lo demás se usó el backend local en monitoreo, que registra las solicitudes sin token pero no las bloquea.

### 9.2 Preparar el equipo (una sola vez, macOS)

```bash
# 1. Herramientas de Android (sin Android Studio) y JDK 17
brew install --cask android-commandlinetools
brew install openjdk@17
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
SDK=~/Library/Android/sdk
SDKM=/opt/homebrew/share/android-commandlinetools/cmdline-tools/latest/bin/sdkmanager

# 2. SDK: plataforma, herramientas, emulador e imagen arm64 (unos GB)
yes | $SDKM --sdk_root=$SDK --licenses
$SDKM --sdk_root=$SDK "cmdline-tools;latest" "platform-tools" "emulator" \
  "platforms;android-36" "build-tools;36.0.0" "system-images;android-36;google_apis;arm64-v8a"

# 3. Que Flutter los encuentre
flutter config --android-sdk $SDK --jdk-dir $JAVA_HOME
flutter doctor            # «Android toolchain» en verde

# 4. Crear y arrancar el emulador
echo no | $SDK/cmdline-tools/latest/bin/avdmanager create avd -n poc_pixel \
  -k "system-images;android-36;google_apis;arm64-v8a" -d pixel_7
$SDK/emulator/emulator -avd poc_pixel -no-snapshot -no-boot-anim &   # agrega -no-window si no quieres verlo
$SDK/platform-tools/adb wait-for-device
```

En Windows: instalar Android Studio (trae el SDK, el JDK y el administrador de emuladores), crear un dispositivo virtual desde *Device Manager* y seguir desde el paso siguiente.

### 9.3 Compilar, instalar y abrir

```bash
# Backend local para el emulador (otra terminal, desde la raíz del proyecto)
PORT=3100 IMAGE_APPCHECK=monitor npm start

# Configuración de la app apuntando al backend local visto desde el emulador
npm run mobile:config -- --backend http://10.0.2.2:3100

# Compilar e instalar (la primera vez ~6 minutos: Gradle baja el NDK y CMake; después ~10 s)
cd mobile
flutter build apk --debug --target-platform android-arm64 --dart-define-from-file=config.json
adb install -r build/app/outputs/flutter-apk/app-debug.apk
adb shell am start -n com.poc.tarjetas.tarjetas_app/.MainActivity

# O, en un solo paso y con recarga en caliente:
flutter run -d emulator-5554 --dart-define-from-file=config.json
```

Para publicar, retirar y reactivar desde la terminal (en lugar del portal):

```bash
export ACCESS_TOKEN=$(az account get-access-token --scope "api://<ENTRA_CLIENT_ID>/access_as_user" --query accessToken -o tsv)
npm run publish -- tarjeta-oro --demo --url http://localhost:3100
npm run publish -- tarjeta-platinum --retire --url http://localhost:3100
npm run publish -- tarjeta-platinum --reactivate --url http://localhost:3100
```

Comandos útiles durante la prueba:

| Para | Comando |
|---|---|
| Ver las imágenes guardadas en disco | `adb shell run-as com.poc.tarjetas.tarjetas_app ls -l files/card-images` |
| Modo avión (sin conexión) | `adb shell cmd connectivity airplane-mode enable` · `disable` |
| Cerrar y reabrir la app | `adb shell am force-stop com.poc.tarjetas.tarjetas_app` y luego `am start …` |
| Empezar de cero (borra datos y caché) | `adb shell pm clear com.poc.tarjetas.tarjetas_app` |
| Captura de pantalla | `adb exec-out screencap -p > captura.png` |

### 9.4 Qué se probó y qué pasó

En pantalla, **Imágenes: red · disco** cuenta cuántas imágenes se bajaron de la red y cuántas salieron del disco en esta apertura. **Último aviso** es el tiempo desde que Firestore confirmó el cambio hasta que llegó a la app.

> **Sobre «Último aviso» en el emulador:** el reloj del emulador iba **394 ms atrasado** respecto del de la Mac (medido tres veces con `adb shell date`; la Mac coincide con los servidores de Google). Por eso en las capturas aparecen valores negativos (−240 ms, −278 ms): el aviso llegó antes, según el reloj atrasado, de la hora del servidor. Sumando la diferencia, el aviso tardó **~0,15 s** al publicar y **~0,12 s** al retirar, lo mismo que en web. En un teléfono real, sincronizado por la red, no pasa.

| # | Paso | Qué se ve en la app | Disco (`files/card-images`) | Resultado |
|---|---|---|---|---|
| 1 | **Primera apertura** con los datos borrados (`pm clear`) | «en vivo», 2 tarjetas en Persona, «catálogo inicial: 3 productos · 1 documento · servidor». Imágenes: **2 · 0** (2 de la red) | `cards__tarjeta-oro__v30-….png` (99 KB) y `cards__tarjeta-platinum__v8-….webp` (25 KB) | ✅ Catálogo de Firestore; imágenes con URL firmada, guardadas en disco |
| 2 | **Publicar Tarjeta Oro** (v31) con la app abierta | La tarjeta cambia sola. Avisos: 1. Último aviso: −240 ms (**~0,15 s** corregido). Imágenes: **3 · 0**. «caché de imágenes: 1 versión vieja borrada del disco» | v30 **borrada**; queda v31 (14 KB) y Platinum v8 | ✅ Aviso en vivo sin polling; solo se baja la versión nueva; la vieja se borra |
| 3 | **Cerrar y reabrir** con conexión | «catálogo inicial … · caché». Imágenes: **0 · 2** | Sin cambios | ✅ Ninguna descarga: las dos imágenes salen del disco |
| 4 | **Modo avión**, cerrar y reabrir | «**caché / sin conexión**», las 2 tarjetas con imagen, «catálogo inicial … · caché». Imágenes: **0 · 2** | Sin cambios | ✅ **Abre sin conexión** con catálogo (caché de Firestore) e imágenes (disco) |
| 5 | **Publicar Oro (v32) en modo avión**, y 3 s después quitarlo | Pasa a «en vivo» sola; la tarjeta cambia a v32. Último aviso: 6149 ms desde la publicación (incluye los 3 s sin conexión). Imágenes: **1 · 2** | v31 **borrada**; queda v32 (57 KB) | ✅ Firestore se pone al día solo al reconectar, sin código propio |
| 6 | **Retirar Tarjeta Platinum** | Desaparece en vivo. «tarjeta-platinum: retirado · −278 ms» (**~0,12 s** corregido) | Platinum v8 **se conserva** | ✅ Retiro en vivo. El archivo queda porque el producto sigue en el catálogo como retirado: si se reactiva, no hay que bajarlo |
| 7 | **Reactivar Tarjeta Platinum** | Vuelve en vivo, con su imagen. «tarjeta-platinum: reactivado · −246 ms» (**~0,15 s** corregido). Imágenes sigue en **1 · 2**: no se bajó nada | Sin cambios | ✅ Reaparece al instante, sin descarga |
| 8 | Misma app contra el **backend desplegado** (App Check exigido) | Catálogo en vivo («· servidor»), pero las tarjetas **sin imagen**. Imágenes: **0 · 0** | **Vacío** | ✅ Protección funcionando: sin App Check no hay URL firmada (401) |

#### Capturas

| 1 · Primera apertura | 2 · Publicar en vivo | 3 · Reabrir: desde disco | 4 · Modo avión |
|---|---|---|---|
| ![Primera apertura](img/android/01-primera-apertura.png) | ![Publicar en vivo](img/android/02-publicar-en-vivo.png) | ![Reabrir desde disco](img/android/03-reabrir-desde-disco.png) | ![Sin conexión](img/android/04-sin-conexion.png) |

| 5 · Reconectar | 6 · Retirar Platinum | 7 · Reactivar | 8 · Backend desplegado |
|---|---|---|---|
| ![Reconectar](img/android/05-reconectar.png) | ![Retirar](img/android/06-retirar.png) | ![Reactivar](img/android/07-reactivar.png) | ![Backend desplegado](img/android/08-backend-desplegado.png) |

### 9.5 Contra el backend desplegado (App Check exigido)

Se compiló la misma app con `BACKEND_URL` del despliegue de Firebase en Container Apps y se abrió con los datos borrados (captura 8):

- El **catálogo llega en vivo** desde Firestore (las reglas permiten leerlo; App Check de Firestore está en monitoreo).
- **Ninguna imagen carga**: el backend responde 401 a `/images/url` porque la app de Android no envía token de App Check. No se guarda nada en disco.
- Es el comportamiento buscado: sin App Check, los backends desplegados no le entregan imágenes.

**Actualización (15 dic 2026): con App Check, sí.** Ver [9.8](#98-app-check-en-android-proveedor-de-depuración): con el proveedor de depuración, la misma app recibe las imágenes del backend desplegado, que sigue exigiendo App Check.

### 9.6 Problemas encontrados en la prueba y corregidos

| Problema | Causa | Corrección |
|---|---|---|
| El panel de eventos se desbordaba 32 px en un teléfono («BOTTOM OVERFLOWED BY 32 PIXELS») y tapaba el registro ([captura](img/android/00-antes-panel-desbordado.png)) | La fila nueva **Imágenes: red · disco** no entraba en el alto fijo del panel en pantallas angostas | Panel de 260 a 340 px en pantallas angostas (`mobile/lib/main.dart`) |
| La versión de producción no habría tenido acceso a Internet | El manifiesto principal de Android no declaraba el permiso `INTERNET` (solo lo tenía el de depuración, que agrega Flutter) | Permiso agregado en `android/app/src/main/AndroidManifest.xml` |
| El emulador no podía hablar con el backend local por `http` | Android bloquea `http` sin cifrar desde la versión 9 | `usesCleartextTraffic` **solo en depuración** (`android/app/src/debug/AndroidManifest.xml`); producción sigue solo con `https` |

### 9.7 Pendiente para producción en Android

1. ~~Registrar la app de Android en Firebase~~ **Hecho** (`npm run setup:appcheck:android`, [9.8](#98-app-check-en-android-proveedor-de-depuración)).
2. **App Check:** ~~proveedor de depuración para emuladores y pruebas~~ **hecho** (9.8). Falta **Play Integrity** para la versión de producción: agregar la huella SHA-256 del certificado de firma a la app de Android en Firebase, habilitar la API de Play Integrity, vincular la app en Google Play Console y probar en un teléfono real (un emulador no pasa Play Integrity). El código ya usa Play Integrity en las versiones release.
3. **Probar en un teléfono real** y medir con el reloj sincronizado por la red.
4. **iOS:** lo mismo con App Attest; requiere Xcode completo y CocoaPods (no están en el equipo de pruebas).

La caché en disco y la apertura sin conexión ya están implementadas y probadas; no dependen de estos pasos.

### 9.8 App Check en Android (proveedor de depuración)

Cada plataforma prueba «soy la app oficial» de una forma distinta:

| Plataforma | Proveedor de App Check | Estado |
|---|---|---|
| Web | reCAPTCHA Enterprise | Funciona |
| Android, versión de depuración (emulador y pruebas) | **Proveedor de depuración**: la app presenta un token registrado en la consola de Firebase | **Funciona** (15 dic 2026) |
| Android, versión de producción (release) | **Play Integrity**: Google comprueba que es la app oficial, sin modificar, en un teléfono genuino | Código listo; falta la configuración en Google Play y un teléfono real (9.7) |
| iOS | App Attest | Pendiente (requiere Xcode) |

**Configurarlo (una vez por proyecto):**

```bash
npm run setup:appcheck:android        # registra la app de Android en Firebase y un token de depuración en App Check
npm run mobile:config -- --backend https://poc-tarjetas-firebase.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io
cd mobile && flutter run -d emulator-5554 --dart-define-from-file=config.json
```

- `setup:appcheck:android` registra el paquete `com.poc.tarjetas.tarjetas_app` en el proyecto de Firebase, genera un token de depuración, lo registra en App Check y lo escribe en `.env` (`FIREBASE_ANDROID_APP_ID`, `APP_CHECK_ANDROID_DEBUG_TOKEN`). Se puede repetir sin riesgo.
- `mobile:config` los copia a `mobile/config.json`. **Los dos archivos están fuera de git**, y `deploy:aca` no los copia a los contenedores.
- En Android, la app se inicia con la app de Android registrada (no con la web) y activa App Check: proveedor de depuración en las versiones de depuración, Play Integrity en las de producción. Cada pedido de imagen lleva el token.

> **El token de depuración es un secreto:** quien lo tenga pasa App Check como si fuera la app oficial. No se sube a git ni se comparte. Para revocarlo: consola de Firebase → **App Check → Apps → Tarjetas (Android) → ⋮ → Administrar tokens de depuración**, y volver a ejecutar `setup:appcheck:android` para crear otro.

**Resultado (emulador, datos borrados, backend desplegado con App Check exigido):**

| Prueba | Resultado |
|---|---|
| Recuadro App Check de la app | **verificado ✓** (antes: «desactivado») |
| Imágenes desde el backend desplegado | Las 2 del canal Persona descargadas (`Imágenes: red · disco 2 · 0`); antes, 401 |
| Pedido sin token o con un token inventado | 401: la protección sigue igual |

![App Flutter en el emulador con App Check verificado y las imágenes del backend desplegado](img/android/09-app-check-verificado.png)

Con esto, el teléfono ya no necesita el backend local para la mayoría de las pruebas. El backend local sigue sirviendo para la prueba de **backend caído** (sección 10), porque el desplegado no se puede apagar desde el equipo.

---

## 10. Pruebas de falla: sin internet y backend caído

Las secciones anteriores prueban el camino feliz. Esta prueba qué pasa cuando algo se rompe, en la app web y en la app Flutter (emulador de Android), lado a lado. Lo que se busca: **la persona nunca ve una tarjeta en blanco ni un mensaje engañoso, y la app se recupera sola, sin recargar**.

### 10.1 Preparar las pantallas

**App web y portal:** en Chrome, el despliegue de Firebase (franja naranja):
- App: <https://poc-tarjetas-firebase.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/?modo=documento>
- Portal: <https://poc-tarjetas-firebase.wonderfulwave-86a38bcd.eastus2.azurecontainerapps.io/admin.html>

**Teléfono:** el emulador de Android **con ventana**, para usarlo con el mouse (preparación en la [sección 9.2](#92-preparar-el-equipo-una-sola-vez-macos)):

```bash
# 1. Backend local para el teléfono (otra terminal, desde la raíz del proyecto). Se usa uno local para
#    poder apagarlo en la prueba de backend caído. Para lo demás, el teléfono puede usar el desplegado
#    con App Check (sección 9.8).
PORT=3100 IMAGE_APPCHECK=monitor npm start

# 2. Emulador con ventana (sin -no-window)
~/Library/Android/sdk/emulator/emulator -avd poc_pixel -no-snapshot-save -no-boot-anim &

# 3. App en el emulador, apuntando a ese backend (la primera vez: npm run mobile:config -- --backend http://10.0.2.2:3100)
cd mobile && flutter run -d emulator-5554 --dart-define-from-file=config.json
```

El teléfono y el despliegue de Firebase escuchan **el mismo catálogo** de Firestore: lo que publiques en ese portal aparece en la app web y en el teléfono. Las imágenes del teléfono pasan por el backend local.

**Cómo romper cada cosa:**

| Qué | App web | Teléfono (emulador) |
|---|---|---|
| Cortar internet | DevTools (F12) → **Network** → menú de velocidad → **Offline**. Solo afecta a esa pestaña | Deslizar desde arriba → **Modo avión**. O: `adb shell cmd connectivity airplane-mode enable` (y `disable`) |
| Backend caído, internet bien | DevTools → **Network** → **⋮ → More tools → Network request blocking** → agregar `*/images/url*` y activarlo | Detener el backend local (Ctrl+C) y volver a iniciarlo |
| Cerrar y reabrir | Recargar la pestaña | Deslizar la app fuera de las recientes y abrirla otra vez |

> No apagues el Wi-Fi de la Mac para estas pruebas: corta todo a la vez (la app web, el teléfono y el portal), y no se puede publicar mientras tanto.

### 10.2 Escenarios y qué debería pasar

| # | Qué hacer | App web | Teléfono |
|---|---|---|---|
| A | **Se corta internet con la app abierta.** Publica una imagen en el portal (otra ventana, con conexión). Devuelve internet | La píldora pasa a **desde caché / sin conexión**; las tarjetas siguen visibles. Al volver: **en vivo** y la imagen nueva en segundos | Igual: **caché / sin conexión**; al volver, `conexión recuperada` y la imagen nueva |
| B | **Backend caído.** Publica una imagen. Después levanta el backend | La tarjeta muestra la **versión anterior** con la marca amarilla **imagen anterior · reintentando**. Al volver el backend, la nueva aparece sola en el próximo reintento | Igual |
| C | **Cerrar y reabrir con el backend caído** (después de B, sin levantarlo) | Al recargar, sigue la versión anterior, marcada | Al reabrir, sigue la versión anterior (leída del disco), marcada |
| D | **Abrir sin internet** una app que ya se usó | Abre con el catálogo y las imágenes guardados (service worker) | Abre con el catálogo y las imágenes del disco |
| E | **Primera apertura sin internet** (nada guardado: ventana privada nueva, o en el emulador *Ajustes → Apps → tarjetas_app → Almacenamiento → Borrar datos*) | Sin el service worker instalado, Chrome muestra su página de «sin conexión»: es lo esperado | Mensaje **Sin conexión: todavía no hay tarjetas guardadas en este equipo…**; al volver internet, todo aparece solo |
| F | **Primera apertura con el backend caído** (nada guardado; internet bien) | **Tarjeta genérica** con el nombre del producto, «Imagen no disponible» y la marca **reintentando**. Al volver el backend, la imagen real aparece sola | Igual |

**Reintentos:** la imagen que no se pudo bajar se reintenta a los 5, 15, 30 y 60 s, y después cada 60 s. Al volver internet se reintenta enseguida. Si lo que volvió es solo el backend (internet nunca se cortó), la imagen llega en el próximo reintento: hasta 60 s.

**Registro de eventos:** cada falla y recuperación queda anotada, por ejemplo `no se pudo cargar tarjeta-oro v40: Failed to fetch · reintento en 5 s` y `tarjeta-oro v40: imagen cargada al reintentar`.

### 10.3 Problemas encontrados y corregidos (15 dic 2026)

| Problema | Dónde | Antes | Ahora |
|---|---|---|---|
| Backend caído al llegar una versión nueva | Flutter | Ícono de imagen rota en lugar de la tarjeta; solo se reintentaba si la pantalla se redibujaba por otro motivo | Versión anterior, marcada, y reintentos automáticos |
| Lo mismo | Web | Seguía la imagen anterior pero con el número de la versión nueva, sin aviso; solo se reintentaba con el próximo cambio del catálogo | Versión anterior marcada y reintentos automáticos |
| Al reabrir con el backend caído | Web y Flutter | La caché ya había borrado la versión anterior (el catálogo decía que había una nueva): la tarjeta quedaba sin imagen | La versión anterior se conserva hasta que la nueva esté guardada, y se muestra al reabrir |
| Primera apertura sin internet | Flutter | «No hay tarjetas activas para este canal», como si el catálogo estuviera vacío | «Sin conexión: todavía no hay tarjetas guardadas en este equipo…» |
| Primera apertura con el backend caído | Web y Flutter | Un recuadro gris vacío (Flutter: un ícono de nube tachada) | **Tarjeta genérica** dibujada por la app (degradado gris, nombre del producto, «Imagen no disponible»). No es una imagen empaquetada: la app no trae ninguna |
| Sin internet en modo documento | Web | Remote Config llenaba el registro con un error largo y repetido | Sin conexión no se anota; al volver se reconecta |

Las pruebas de la caché en disco de Flutter suman un caso: conserva la versión anterior mientras la nueva no está en disco, la entrega al reabrir y la borra cuando llega la nueva (`flutter test`: 6 de 6).

### 10.4 Resultados

Medido con la app web en un navegador sin ventana y la app Flutter en el emulador, publicando desde el despliegue de Firebase.

| Escenario | App web | Teléfono |
|---|---|---|
| A. Sin internet y vuelve | Píldora **desde caché / sin conexión**; al volver, la imagen publicada mientras tanto llegó en ~5 s | Al volver, la imagen nueva se descargó sola |
| B. Backend caído y vuelve | Versión anterior marcada; la nueva cargó 12 s después de volver el backend (siguiente reintento) | Versión anterior marcada; la nueva cargó sola al volver el backend |
| C. Reabrir con el backend caído | Versión anterior marcada (de la caché) | Versión anterior marcada (del disco) |
| D. Abrir sin internet | Abre con todo lo guardado | Abre con todo lo guardado (sección 9.4) |
| E. Primera apertura sin internet | Página de Chrome sin conexión: es el comportamiento normal del navegador sin service worker instalado (no se midió) | Mensaje de sin conexión; al volver internet cargaron las 3 tarjetas |
| F. Primera apertura con el backend caído | Tarjetas genéricas; al volver el backend, las imágenes reales en ~17 s (segundo reintento) | Tarjetas genéricas; al volver el backend, las imágenes reales solas |
| Después de recuperarse | En la caché queda solo la versión vigente | En el disco queda solo la versión vigente |

| | |
|---|---|
| ![App web con el backend caído: Tarjeta Oro muestra la versión anterior con la marca «imagen anterior · reintentando»](img/fallas/web-backend-caido.png) | ![Teléfono con el backend caído: versión anterior marcada](img/fallas/android-b1-backend-caido.png) |
| App web, backend caído (B) | Teléfono, backend caído (B) |
| ![Teléfono: al volver el backend, la imagen nueva sin marca](img/fallas/android-b2-backend-vuelve.png) | ![Teléfono reabierto con el backend caído: versión anterior del disco, marcada](img/fallas/android-d1-reabrir-backend-caido.png) |
| Teléfono, el backend vuelve (B) | Teléfono, reabierto con el backend caído (C) |
| ![Teléfono, primera apertura sin internet: mensaje de sin conexión](img/fallas/android-c1-primera-sin-red.png) | ![Teléfono, al volver internet: aparecen las tarjetas](img/fallas/android-c2-vuelve-red.png) |
| Teléfono, primera apertura sin internet (E) | Teléfono, vuelve internet (E) |
| ![App web, primera apertura con el backend caído: tarjetas genéricas](img/fallas/web-primera-backend-caido.png) | ![Teléfono, primera apertura con el backend caído: tarjetas genéricas](img/fallas/android-primera-backend-caido.png) |
| App web, primera apertura con el backend caído (F) | Teléfono, primera apertura con el backend caído (F) |

