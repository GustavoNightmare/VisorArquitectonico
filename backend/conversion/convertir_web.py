"""Conversión genérica de un .blend a capas GLB para el visor web.

Uso (lo lanza el backend):
  blender --background --factory-startup --disable-autoexec archivo.blend \
          --python convertir_web.py -- <carpeta_salida> <carpeta_texturas>

1. Reenlaza texturas y bibliotecas que apuntan a rutas de otro equipo, buscándolas
   por nombre de archivo en <carpeta_texturas> (y junto al .blend).
2. Agrupa los objetos visibles por colección de primer nivel: cada grupo es una capa GLB.
3. La capa más grande (en extensión) es la base y lleva además las cámaras de Blender.
4. Escribe manifiesto.json con capas, cámaras, cielo HDR y texturas no encontradas.
No guarda cambios en el .blend.
"""

import json
import os
import shutil
import sys
import time
from pathlib import Path

import bpy
from mathutils import Vector

MAX_CAPAS = 12


def log(*partes):
    print("VISOR", *partes, flush=True)


argv = sys.argv[sys.argv.index("--") + 1:]
SALIDA = Path(argv[0])
BUSQUEDA = [Path(p) for p in argv[1:] if p]
SALIDA.mkdir(parents=True, exist_ok=True)
inicio = time.time()

# ─────────────── 1. Texturas y bibliotecas ───────────────
blend_dir = Path(bpy.data.filepath).parent
indice: dict[str, Path] = {}
for raiz in [blend_dir, *BUSQUEDA]:
    if raiz.is_dir():
        for p in raiz.rglob("*"):
            if p.is_file():
                indice.setdefault(p.name.lower(), p)


def nombre_base(ruta: str) -> str:
    return os.path.basename(ruta.replace("\\", "/")).lower()


for lib in bpy.data.libraries:
    ruta = Path(bpy.path.abspath(lib.filepath))
    if not ruta.exists() and (cand := indice.get(nombre_base(lib.filepath))):
        lib.filepath = str(cand)
        try:
            lib.reload()
            log("BIBLIOTECA", lib.name, "->", cand)
        except Exception as e:  # noqa: BLE001
            log("AVISO biblioteca", lib.name, e)

reenlazadas, faltantes = 0, []
for img in bpy.data.images:
    if img.packed_file or img.source not in {"FILE", "SEQUENCE", "MOVIE"} or not img.filepath:
        continue
    ruta = Path(bpy.path.abspath(img.filepath, library=img.library))
    if ruta.exists():
        continue
    cand = indice.get(nombre_base(img.filepath))
    if cand:
        img.filepath = str(cand)
        img.reload()
        reenlazadas += 1
    elif img.users:
        faltantes.append(nombre_base(img.filepath))
log("TEXTURAS reenlazadas", reenlazadas, "faltantes", len(faltantes))

# ─────────────── 2. Grupos por colección ───────────────
scene = bpy.context.scene
capa_vista = bpy.context.view_layer
TIPOS = {"MESH", "CURVE", "SURFACE", "META", "FONT", "EMPTY", "CURVES", "POINTCLOUD", "GREASEPENCIL"}
visibles = [o for o in scene.objects if o.type in TIPOS and o.visible_get(view_layer=capa_vista) and not o.hide_render]
visibles_set = set(visibles)
camaras = [o for o in scene.objects if o.type == "CAMERA" and o.visible_get(view_layer=capa_vista)]

grupos: list[tuple[str, list]] = []
asignados: set = set()
for col in scene.collection.children:
    objs = [o for o in col.all_objects if o in visibles_set and o not in asignados]
    if objs:
        asignados.update(objs)
        grupos.append((col.name, objs))
sueltos = [o for o in visibles if o not in asignados]
if sueltos:
    grupos.insert(0, ("General", sueltos))
if len(grupos) > MAX_CAPAS:
    resto = [o for _, objs in grupos[MAX_CAPAS - 1:] for o in objs]
    grupos = grupos[: MAX_CAPAS - 1] + [("Otros", resto)]
if not grupos:
    raise SystemExit("El archivo no tiene objetos visibles para exportar")


def extension(objs) -> float:
    mn = Vector((1e18,) * 3)
    mx = Vector((-1e18,) * 3)
    for o in objs:
        if o.type == "EMPTY" and not o.instance_collection:
            continue
        for esquina in o.bound_box:
            p = o.matrix_world @ Vector(esquina)
            mn = Vector(map(min, mn, p))
            mx = Vector(map(max, mx, p))
    return (mx - mn).length if mx.x >= mn.x else 0.0


indice_base = max(range(len(grupos)), key=lambda i: (extension(grupos[i][1]), len(grupos[i][1])))
log("GRUPOS", len(grupos), "base:", grupos[indice_base][0])

# ─────────────── 3. Exportar ───────────────
capas = []
for i, (nombre, objs) in enumerate(grupos):
    es_base = i == indice_base
    log("PROGRESO", f"{i + 1}/{len(grupos)}", nombre)
    for o in scene.objects:
        o.select_set(False)
    for o in objs + (camaras if es_base else []):
        try:
            o.select_set(True)
        except RuntimeError:
            pass
    archivo = f"capa-{i:02d}.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(SALIDA / archivo),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_cameras=es_base,
        export_lights=False,
        export_extras=True,
        export_animations=False,
        export_current_frame=True,
        export_gpu_instances=True,
        export_gn_mesh=True,  # vegetación/personas dispersas con Geometry Nodes
        export_meshopt_compression_enable=True,  # el visor trae el decodificador Meshopt
        export_image_format="AUTO",
    )
    capas.append({
        "clave": f"capa-{i:02d}",
        "etiqueta": nombre,
        "archivo": archivo,
        "base": es_base,
        "bytes": (SALIDA / archivo).stat().st_size,
        "objetos": len(objs),
    })

# La base primero.
capas.sort(key=lambda c: not c["base"])

# ─────────────── 4. Cielo HDR del World ───────────────
cielo = None
world = scene.world
if world and world.use_nodes:
    for nodo in world.node_tree.nodes:
        img = getattr(nodo, "image", None)
        if nodo.type != "TEX_ENVIRONMENT" or not img:
            continue
        if img.packed_file and img.filepath.lower().endswith(".hdr"):
            (SALIDA / "cielo.hdr").write_bytes(img.packed_file.data)
            cielo = "cielo.hdr"
        else:
            ruta = Path(bpy.path.abspath(img.filepath))
            if ruta.suffix.lower() == ".hdr" and ruta.is_file():
                shutil.copyfile(ruta, SALIDA / "cielo.hdr")
                cielo = "cielo.hdr"
        break

manifiesto = {
    "capas": capas,
    "camaras": [c.name for c in camaras],
    "cielo": cielo,
    "texturas_reenlazadas": reenlazadas,
    "texturas_faltantes": sorted(set(faltantes)),
    "segundos": round(time.time() - inicio, 1),
}
(SALIDA / "manifiesto.json").write_text(json.dumps(manifiesto, ensure_ascii=False, indent=2), encoding="utf-8")
log("LISTO", json.dumps({k: v for k, v in manifiesto.items() if k != "capas"}, ensure_ascii=False))
