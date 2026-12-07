# Visor arquitectónico 3D

Plataforma web para recorrer proyectos de Blender desde el navegador (PC o celular).

> 📘 **Guía paso a paso (instalación, uso, subir proyectos y problemas frecuentes): [INSTRUCCIONES.md](INSTRUCCIONES.md)**

```
frontend/  React + Vite + TypeScript + Three.js   → catálogo y visor 3D
backend/   FastAPI + SQLModel + SQLite            → API, archivos de modelos y frontend compilado
datos/     visor.db + proyectos/<slug>/*.glb      → (se crea solo; no va al repositorio)
```

## Arrancar

Doble clic en **`Iniciar visor.cmd`**. Abre http://localhost:8780.
Desde el celular, en el mismo Wi‑Fi: `http://<IP-del-PC>:8780` (la IP sale en `ipconfig`, "Wi‑Fi → IPv4").

A mano:

```bash
cd frontend && npm install && npm run build
cd ../backend && uv sync
uv run python scripts/importar_parque_piloto.py      # registra el parque del piloto
uv run uvicorn app.main:create_app --factory --host 0.0.0.0 --port 8780
```

Desarrollo con recarga en caliente: backend como arriba y, en otra terminal, `cd frontend && npm run dev` (http://localhost:5173; reenvía `/api` al 8780).

## Pruebas

```bash
cd backend  && uv run pytest        # API: catálogo, detalle, archivos, seguridad de rutas, SPA
cd frontend && npm test             # sol (hora/dirección/luz) y catálogo (lista, vacío, error + reintento)
cd frontend && npx tsc --noEmit     # tipos
```

## API

| Ruta | Qué devuelve |
|---|---|
| `GET /api/proyectos` | Lista: slug, nombre, descripción, nº de capas, peso total |
| `GET /api/proyectos/{slug}` | Detalle: capas (URL de cada GLB), vistas de cámara, cielo HDR, hora inicial |
| `GET /api/proyectos/{slug}/archivos/{nombre}` | El GLB/HDR, solo si está registrado en la base de datos (admite descarga parcial) |
| `POST /api/proyectos/{slug}/texturas` | Agrega texturas que faltaron (imágenes o .zip); dice cuáles quedan resueltas |
| `PUT /api/proyectos/{slug}/luces` | Guarda las luces del modo noche |
| `GET /api/maqueta` | ¿Está conectada la ESP32? Estado de noche y brillo por canal |
| `POST /api/maqueta/estado` | El visor informa noche/brillos (la ESP32 lo recoge) |
| `GET /api/maqueta/dispositivo` | Lo consulta la ESP32 (cabecera `X-Maqueta-Token`) |

## Datos

- **SQLite** guarda proyectos, capas (archivos GLB, orden, capa base) y vistas de cámara.
- Los **GLB y texturas** viven en `datos/proyectos/<slug>/`; la base solo guarda el nombre.
  `importar_parque_piloto.py` usa enlaces duros, así que no duplica los 190 MB del piloto.
- Tipos de vista: `direccion` (encuadra todo el modelo), `fija` (posición/objetivo en coordenadas del GLB)
  y `camara_gltf` (cámara exportada desde Blender, con `target_web` en sus extras).

## Subir proyectos desde la página

Botón **«+ Subir proyecto»** en el catálogo. Acepta:

- Un **.blend con texturas empaquetadas** (Blender › Archivo › Datos externos › Empaquetar recursos). Lo más simple.
- Un **.blend + un .zip de texturas/recursos** (p. ej. la carpeta `diseno_parque` comprimida).
- Un **.zip con todo** (el .blend menos anidado y más grande se toma como principal).

El backend guarda los originales en `datos/subidas/<slug>/` y una cola convierte con Blender en segundo plano
(`backend/conversion/convertir_web.py`, ruta de Blender en `VISOR_BLENDER`):
reenlaza texturas por nombre de archivo, exporta una capa GLB por colección principal (máx. 12, con Meshopt e
instancias de Geometry Nodes), toma como base la de mayor extensión y convierte cada cámara en una vista.
«Reconvertir» repite la conversión con los originales; «Eliminar» borra todo.

### Conversión rápida y optimizada para la web

- **Cada capa se exporta desde una escena temporal que solo contiene esa capa.** Antes Blender recorría la escena
  entera en cada capa: con el parque (16 500 objetos) eso eran ~28 min por capa; una capa aislada tarda segundos.
- **Proxies de vista previa:** si el .blend usa Geometry Nodes con «Is Viewport» (versiones livianas para trabajar),
  se exporta la geometría real de render. Si el modificador no cambia la malla, se quita y los objetos repetidos
  comparten malla (instancias en el GLB).
- **Optimización sin perder detalle** (`backend/conversion/optimizar/optimizar.mjs`, con glTF-Transform):
  elimina datos repetidos, convierte objetos repetidos en instancias, comprime la geometría con Meshopt
  (cuantización fina) y pasa las texturas a WebP calidad 90 (solo reduce las mayores de 2048 px; ajustable con
  `VISOR_TEXTURA_MAX`). No simplifica polígonos. En el parque: capa de 80 MB → 19 MB. Requiere
  `cd backend/conversion/optimizar && npm install`; sin eso se usa el GLB sin optimizar.

### Texturas que faltan

La conversión informa cuántas texturas encontró y cuáles faltan (con los materiales que las usan). En la página del
proyecto aparece el aviso con un botón para **subir las texturas después** (sueltas o en .zip). Se guardan en
`datos/subidas/<slug>/texturas_extra/` y se usan en la siguiente conversión («Reconvertir con las texturas nuevas»).

### Modo noche, luces y maqueta física

- La barra de hora cubre las 24 h. De noche el cielo se oscurece y el sol se apaga.
- **Editar luces:** clic sobre el modelo para poner un farol; color, intensidad, alcance, posición y canal de la
  maqueta. Las luces puntuales de Blender se importan solas. Se guardan por proyecto («Guardar luces»).
- **Maqueta con ESP32:** cada luz puede asignarse a un canal (un pin de la ESP32). Si la maqueta está conectada,
  el visor le envía el brillo de cada canal según la hora; si no, la página funciona igual.
  Firmware y conexión eléctrica en [`firmware/README.md`](firmware/README.md).

**Límite actual:** la conversión automática no hornea materiales procedurales (nodos de mezcla, máscaras, etc.) ni
simplifica la vegetación. Con el parque, la versión automática sale con terreno oscuro, plantas sin color y
~184 M de triángulos, frente a ~22 M de la versión preparada a mano.

## Siguientes pasos

3b. Horneado automático de materiales procedurales y límite de polígonos por instancia (generalizar los scripts del piloto).
4. Enlaces privados para compartir con clientes, y contraseña para subir/eliminar.
