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
- [4. Paso a paso en Azure Container Apps](#4-paso-a-paso-en-azure-container-apps)
- [5. Paso a paso desde el repositorio](#5-paso-a-paso-desde-el-repositorio)
- [6. Resultados medidos](#6-resultados-medidos)
- [7. Cambiar el modo por defecto](#7-cambiar-el-modo-por-defecto)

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
| Sin conexión | caché de Firestore incluida | último catálogo guardado por la app (código propio) | caché de Firestore incluida |
| Seguridad del catálogo | reglas de Firestore (solo lectura) | `/catalog` con App Check y límite por IP | reglas de Firestore |
| Código en la app | mínimo | más: fetch, comparación, caché, reintentos | mínimo |
| Límite | ~3.000 productos (1 MiB) | sin límite práctico | sin límite práctico |
| Para qué sirve | **producción** | minimizar Firebase a solo una señal | comparar |

\* Solo el aviso y el catálogo; sin imágenes ni backend. Detalle en el [informe](resultados-poc.html).

**Conclusión:** Remote Config funciona, pero ahorra como mucho ~US$ 3 al mes a cambio de un aviso más lento, más código en la app y un punto débil en segundo plano. El documento único de Firestore sigue siendo la elección.

---

## 4. Paso a paso en Azure Container Apps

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

### Prueba 6 · Sin conexión

1. Con la app abierta, en DevTools → **Network** → **Offline**, recarga.
2. Documento único: muestra el catálogo y las imágenes de la caché (**desde caché / sin conexión**).
3. Remote Config: muestra el último catálogo guardado y las imágenes de la caché.

### Prueba 7 · Ninguna URL usable

1. Clic derecho sobre una imagen: no hay menú. Arrastrarla tampoco funciona.
2. DevTools → **Elements**: la imagen es `blob:…`, que solo existe en esa pestaña.
3. Abre en otra pestaña `…/catalog` o `…/images/url?productId=tarjeta-oro`: responde **401** (sin App Check).
4. En el portal, las miniaturas también son `blob:`; DevTools → **Network** → `/api/cards`: no trae URL.
5. Abre `…/admin.html` en una ventana privada sin iniciar sesión: la lista no carga (`/api/cards` → 401).

### Prueba 8 · Lo mismo con imágenes en Azure

Repite las pruebas 1 a 7 con los enlaces de la columna **Azure** (franja azul). Con Remote Config, este es el escenario B sin Front Door: imágenes y archivo de catálogo en Azure Blob, señal en Remote Config (`azure_catalog_version`).

---

## 5. Paso a paso desde el repositorio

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

## 6. Resultados medidos

Medidos el 15 dic 2026 en **Azure Container Apps** (los dos despliegues), con un navegador sin ventana y las dos apps abiertas a la vez. Se publicó Tarjeta Oro y se retiró y reactivó Tarjeta Platinum varias veces.

| Medición | Firebase · documento | Firebase · Remote Config | Azure · documento | Azure · Remote Config |
|---|---|---|---|---|
| Respuesta del backend al publicar o retirar* | 1,6–2,5 s | 1,6–2,5 s | 1,3–1,7 s | 1,3–1,7 s |
| Aviso en la app después de esa respuesta | ~2 ms (llega antes) | 0,1–1,1 s | ~2 ms (llega antes) | 0,4–3,3 s |
| Lecturas de Firestore por la app | 1 por apertura | 0 | 1 por apertura | 0 |
| `check:images` | 22 de 22 | (incluido) | 21 de 21 | (incluido) |

\* El backend escribe siempre todo (Firestore, archivo de catálogo y señal de Remote Config), así que su tiempo es el mismo en los dos escenarios. Con documento único el aviso de Firestore llega a la app **antes** de que el portal reciba la respuesta, porque el backend todavía está publicando el archivo y la señal de Remote Config.

En local (backend en la Mac, Firebase real) la descarga del catálogo tras la señal tomó 0,13–0,14 s.

### Lo que apareció en las pruebas

- **App Check frena al navegador automatizado.** El navegador sin ventana no obtuvo token (`appCheck/initial-throttle`). Con documento único la lista de tarjetas se ve (Firestore es de lectura), pero **ninguna imagen carga** (`/images/url` → 401). Con Remote Config **ni siquiera el catálogo** carga (`/catalog` → 401): la señal llega (`Remote Config: cambió catalog_version → N`) pero la descarga se rechaza. Es la protección funcionando. En un navegador normal no pasa.
- **Remote Config se pausa en pestañas en segundo plano.** Con varias pestañas abiertas, solo la visible recibió las señales; en las otras pasaron más de 2 minutos sin aviso. Al volver a la pestaña, la app consulta otra vez y se pone al día (`al volver a primer plano`). Con documento único no pasa: Firestore entrega el cambio al volver, sin código propio.
- **La señal de Remote Config varía.** De 0,1 a 3,3 s en estas pruebas. El aviso de Firestore fue siempre inmediato.

## 7. Cambiar el modo por defecto

El modo por defecto de cada despliegue es la variable `CATALOG_MODE` (`document`, `remoteconfig` o `collection`). `?modo=` en el enlace lo cambia solo para esa pestaña.

```powershell
az containerapp update -g rg-poc-tarjetas -n poc-tarjetas-azure --set-env-vars CATALOG_MODE=remoteconfig
```

Requisitos de `remoteconfig`: `REMOTE_CONFIG_ENABLED=true` (lo está en los dos despliegues). La app Flutter usa el documento único aunque el modo sea `remoteconfig`: en esta PoC, Remote Config se implementó solo en la app web.
