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

**Límite actual:** la conversión automática no hornea materiales procedurales (nodos de mezcla, máscaras, etc.) ni
simplifica la vegetación. Con el parque, la versión automática sale con terreno oscuro, plantas sin color y
~184 M de triángulos, frente a ~22 M de la versión preparada a mano.

## Siguientes pasos

3b. Horneado automático de materiales procedurales y límite de polígonos por instancia (generalizar los scripts del piloto).
4. Enlaces privados para compartir con clientes, y contraseña para subir/eliminar.
