"""Conversión genérica de un .blend a capas GLB para el visor web.

Uso (lo lanza el backend):
  blender --background --factory-startup --disable-autoexec archivo.blend \\
          --python convertir_web.py -- <carpeta_salida> <carpeta_busqueda> [<carpeta_busqueda> ...]

1. Reenlaza texturas y bibliotecas que apuntan a rutas de otro equipo, buscándolas por nombre
   de archivo en las carpetas de búsqueda (y junto al .blend). Informa cuáles faltan y en qué
   materiales se usan.
2. Pone en "modo render" los Geometry Nodes que dependen de "Is Viewport" (proxies livianos de la
   vista previa): así se exporta la geometría real, no el proxy. Si en modo render el modificador
   no cambia la malla, se quita para que los objetos repetidos compartan una sola malla.
3. Agrupa los objetos visibles por colección de primer nivel: cada grupo es una capa GLB.
4. Exporta cada capa desde una escena temporal que solo contiene esa capa. Blender evalúa
   únicamente esos objetos (antes recorría la escena completa en cada capa).
5. Escribe manifiesto.json con capas, cámaras, luces, cielo HDR y estado de las texturas.
No guarda cambios en el .blend.
"""

import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

import bpy
from mathutils import Vector

MAX_CAPAS = 12
NOMBRE_BASE = re.compile(r"terreno|terrain|suelo|ground|topograf|base", re.I)
TIPOS = {"MESH", "CURVE", "SURFACE", "META", "FONT", "EMPTY", "CURVES", "POINTCLOUD", "GREASEPENCIL"}


def log(*partes):
    print("VISOR", *partes, flush=True)


argv = sys.argv[sys.argv.index("--") + 1:]
SALIDA = Path(argv[0])
BUSQUEDA = [Path(p) for p in argv[1:] if p]
SALIDA.mkdir(parents=True, exist_ok=True)
inicio = time.time()
scene = bpy.context.scene
capa_vista = bpy.context.view_layer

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


def imagenes_por_material() -> dict[str, set[str]]:
    """nombre de imagen -> materiales que la usan (incluye grupos de nodos anidados)."""
    usos: dict[str, set[str]] = {}

    def recorrer(arbol, material, vistos):
        if not arbol or arbol.name in vistos:
            return
        vistos.add(arbol.name)
        for nodo in arbol.nodes:
            img = getattr(nodo, "image", None)
            if img is not None:
                usos.setdefault(img.name, set()).add(material)
            if nodo.type == "GROUP":
                recorrer(nodo.node_tree, material, vistos)

    for mat in bpy.data.materials:
        if mat.use_nodes and mat.users:
            recorrer(mat.node_tree, mat.name, set())
    return usos


usos = imagenes_por_material()
reenlazadas = 0
faltantes: dict[str, set[str]] = {}
total_texturas = 0
for img in bpy.data.images:
    if img.source not in {"FILE", "SEQUENCE", "MOVIE"} or not img.filepath or not img.users:
        continue
    total_texturas += 1
    if img.packed_file:
        continue
    ruta = Path(bpy.path.abspath(img.filepath, library=img.library))
    if ruta.exists():
        continue
    cand = indice.get(nombre_base(img.filepath))
    if cand:
        img.filepath = str(cand)
        img.reload()
        reenlazadas += 1
    else:
        faltantes.setdefault(nombre_base(img.filepath), set()).update(usos.get(img.name, set()))
log("TEXTURAS reenlazadas", reenlazadas, "faltantes", len(faltantes), "total", total_texturas)

# ─────────────── 2. Proxies de vista previa → modo render ───────────────
grupos_parcheados: set[str] = set()
for ng in bpy.data.node_groups:
    if ng.bl_idname != "GeometryNodeTree" or ng.library:
        continue
    for nodo in [n for n in ng.nodes if n.bl_idname == "GeometryNodeIsViewport"]:
        falso = ng.nodes.new("FunctionNodeInputBool")
        falso.boolean = False
        falso.location = nodo.location
        for enlace in [l for l in ng.links if l.from_node == nodo]:
            ng.links.new(falso.outputs[0], enlace.to_socket)
        ng.nodes.remove(nodo)
        grupos_parcheados.add(ng.name)
if grupos_parcheados:
    log("PROXIES grupos en modo render:", ", ".join(sorted(grupos_parcheados)))


def evaluar_aislado(obj):
    """(vértices evaluados, suma de coordenadas) evaluando el objeto en una escena mínima."""
    tmp = bpy.data.scenes.new("__visor_prueba")
    try:
        tmp.collection.objects.link(obj)
        with bpy.context.temp_override(scene=tmp, view_layer=tmp.view_layers[0]):
            dg = bpy.context.evaluated_depsgraph_get()
            ev = obj.evaluated_get(dg)
            malla = ev.to_mesh()
            n = len(malla.vertices)
            suma = sum((v.co.x + v.co.y + v.co.z) for v in malla.vertices[:4000])
            ev.to_mesh_clear()
        return n, suma
    finally:
        bpy.data.scenes.remove(tmp)


def es_identidad(obj, mod) -> bool:
    """¿El modificador (ya en modo render) deja la malla igual? Se prueba con el modificador solo."""
    otros = [m for m in obj.modifiers if m != mod]
    estados = [(m, m.show_viewport) for m in otros]
    try:
        for m, _ in estados:
            m.show_viewport = False
        n, suma = evaluar_aislado(obj)
    finally:
        for m, estado in estados:
            m.show_viewport = estado
    original = obj.data.vertices
    ref = sum((v.co.x + v.co.y + v.co.z) for v in original[:4000])
    return n == len(original) and abs(suma - ref) <= 1e-3 * max(1.0, abs(ref))


quitados = 0
if grupos_parcheados:
    por_grupo: dict[str, list] = {}
    for obj in scene.objects:
        if obj.type != "MESH" or not obj.data:
            continue
        for mod in obj.modifiers:
            if mod.type == "NODES" and mod.node_group and mod.node_group.name in grupos_parcheados:
                por_grupo.setdefault(mod.node_group.name, []).append((obj, mod))
    for nombre, pares in por_grupo.items():
        muestras = pares[:: max(1, len(pares) // 3)][:3]
        try:
            identidad = all(es_identidad(o, m) for o, m in muestras)
        except Exception as e:  # noqa: BLE001
            log("AVISO no se pudo probar", nombre, e)
            identidad = False
        if identidad:
            for obj, mod in pares:
                obj.modifiers.remove(mod)
                quitados += 1
            log("PROXIES", nombre, f"es solo de vista previa: se quitó de {len(pares)} objetos (malla compartida)")
        else:
            log("PROXIES", nombre, f"cambia la geometría en render: se aplica en {len(pares)} objetos")

# ─────────────── 2b. Colores procedurales → colores que entiende glTF ───────────────
# glTF solo guarda un color o una imagen por material. Los materiales hechos con nodos (Color
# Ramp, Noise, Voronoi, Mix…) se exportaban en blanco o negro. Aquí:
#   - las superficies grandes y planas (terreno, calles, andenes, senderos, pisos) se hornean con
#     Cycles a una imagen proyectada desde arriba, igual que se ven en Blender;
#   - el resto recibe el color promedio que producen sus nodos.
TIPOS_IMAGEN = {"TEX_IMAGE", "TEX_ENVIRONMENT"}
TIPOS_ATRIBUTO = {"ATTRIBUTE", "VERTEX_COLOR"}


def principled(mat):
    if not mat or not mat.node_tree:
        return None
    salida = next((n for n in mat.node_tree.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None)
    candidatos = [n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"]
    if salida and salida.inputs["Surface"].is_linked:
        n = salida.inputs["Surface"].links[0].from_node
        if n.type == "BSDF_PRINCIPLED":
            return n
    return candidatos[0] if candidatos else None


def nodos_aguas_arriba(socket, vistos=None):
    """Tipos de nodo que alimentan un socket (recorre toda la cadena)."""
    vistos = vistos if vistos is not None else set()
    tipos = set()
    for enlace in socket.links:
        nodo = enlace.from_node
        if nodo.name in vistos:
            continue
        vistos.add(nodo.name)
        tipos.add(nodo.type)
        for entrada in nodo.inputs:
            if entrada.is_linked:
                tipos |= nodos_aguas_arriba(entrada, vistos)
    return tipos


def es_procedural(mat) -> bool:
    """El color base sale de nodos que glTF no puede guardar (no es valor fijo ni imagen directa)."""
    p = principled(mat)
    if not p or not p.inputs["Base Color"].is_linked:
        return False
    return p.inputs["Base Color"].links[0].from_node.type not in TIPOS_IMAGEN | TIPOS_ATRIBUTO | {"REROUTE"}


def usa_transparencia(mat) -> bool:
    p = principled(mat)
    if not p:
        return False
    alfa = p.inputs.get("Alpha")
    trans = p.inputs.get("Transmission Weight") or p.inputs.get("Transmission")
    return bool((alfa and (alfa.is_linked or alfa.default_value < 0.99)) or (trans and (trans.is_linked or trans.default_value > 0.01)))


def _valor(socket, prof):
    return _color(socket, prof)[0]


def _color(socket, prof=0):
    """Color promedio aproximado (lineal) que produce un socket de nodos."""
    if socket is None:
        return (0.5, 0.5, 0.5)
    if not socket.is_linked or prof > 25:
        v = getattr(socket, "default_value", 0.5)
        try:
            if len(v) >= 3:
                return (float(v[0]), float(v[1]), float(v[2]))
        except TypeError:
            pass
        try:
            f = float(v)
        except (TypeError, ValueError):
            f = 0.5
        return (f, f, f)
    enlace = socket.links[0]
    nodo, salida = enlace.from_node, enlace.from_socket
    t = nodo.type
    p = prof + 1
    if t == "REROUTE":
        return _color(nodo.inputs[0], p)
    if t in ("RGB", "VALUE"):
        v = salida.default_value
        try:
            return (float(v[0]), float(v[1]), float(v[2]))
        except TypeError:
            return (float(v),) * 3
    if t == "VALTORGB":
        entrada = nodo.inputs[0]
        if entrada.is_linked:
            origen = entrada.links[0].from_node.type
            posiciones = (0.05, 0.15, 0.25, 0.35, 0.45) if origen == "TEX_VORONOI" else (0.35, 0.42, 0.5, 0.58, 0.65)
        else:
            posiciones = (float(entrada.default_value),)
        muestras = [nodo.color_ramp.evaluate(x) for x in posiciones]
        return tuple(sum(m[i] for m in muestras) / len(muestras) for i in range(3))
    if t in ("MIX", "MIX_RGB"):
        if t == "MIX":
            tipo = nodo.data_type
            ent = {s.identifier: s for s in nodo.inputs}
            fac_s = ent.get("Factor_Float") or nodo.inputs[0]
            if tipo == "RGBA":
                a_s, b_s = ent.get("A_Color"), ent.get("B_Color")
            elif tipo == "FLOAT":
                a_s, b_s = ent.get("A_Float"), ent.get("B_Float")
            else:
                return (0.5, 0.5, 0.5)
            modo = nodo.blend_type if tipo == "RGBA" else "MIX"
        else:
            fac_s, a_s, b_s, modo = nodo.inputs[0], nodo.inputs[1], nodo.inputs[2], nodo.blend_type
        fac = max(0.0, min(1.0, _valor(fac_s, p)))
        a, b = _color(a_s, p), _color(b_s, p)
        if modo == "MULTIPLY":
            b = tuple(a[i] * b[i] for i in range(3))
        elif modo == "ADD":
            b = tuple(a[i] + b[i] for i in range(3))
        elif modo == "SCREEN":
            b = tuple(1 - (1 - a[i]) * (1 - b[i]) for i in range(3))
        elif modo == "SUBTRACT":
            b = tuple(a[i] - b[i] for i in range(3))
        elif modo in ("DARKEN",):
            b = tuple(min(a[i], b[i]) for i in range(3))
        elif modo in ("LIGHTEN",):
            b = tuple(max(a[i], b[i]) for i in range(3))
        return tuple(max(0.0, a[i] * (1 - fac) + b[i] * fac) for i in range(3))
    if t in ("TEX_BRICK", "TEX_CHECKER"):
        c1, c2 = _color(nodo.inputs.get("Color1"), p), _color(nodo.inputs.get("Color2"), p)
        if t == "TEX_BRICK" and salida.name == "Color":
            m = _color(nodo.inputs.get("Mortar"), p)
            return tuple(0.45 * c1[i] + 0.45 * c2[i] + 0.1 * m[i] for i in range(3))
        return tuple(0.5 * (c1[i] + c2[i]) for i in range(3))
    if t == "HUE_SAT":
        c = _color(nodo.inputs.get("Color"), p)
        val = nodo.inputs["Value"].default_value if not nodo.inputs["Value"].is_linked else 1.0
        sat = nodo.inputs["Saturation"].default_value if not nodo.inputs["Saturation"].is_linked else 1.0
        gris = sum(c) / 3
        return tuple(max(0.0, (gris + (c[i] - gris) * sat) * val) for i in range(3))
    if t == "BRIGHTCONTRAST":
        c = _color(nodo.inputs.get("Color"), p)
        br = nodo.inputs["Bright"].default_value
        return tuple(max(0.0, c[i] + br) for i in range(3))
    if t == "GAMMA":
        c = _color(nodo.inputs.get("Color"), p)
        g = nodo.inputs["Gamma"].default_value
        return tuple(max(0.0, c[i]) ** g for i in range(3))
    if t == "INVERT":
        c = _color(nodo.inputs.get("Color"), p)
        f = _valor(nodo.inputs.get("Fac"), p)
        return tuple(c[i] * (1 - f) + (1 - c[i]) * f for i in range(3))
    if t == "CURVE_RGB":
        c = _color(nodo.inputs.get("Color"), p)
        try:
            nodo.mapping.initialize()
            curvas = nodo.mapping.curves
            return tuple(max(0.0, nodo.mapping.evaluate(curvas[3], nodo.mapping.evaluate(curvas[i], c[i]))) for i in range(3))
        except Exception:  # noqa: BLE001
            return c
    if t in ("COMBINE_COLOR", "COMBRGB"):
        return tuple(_valor(nodo.inputs[i], p) for i in range(3))
    if t == "RGBTOBW":
        c = _color(nodo.inputs[0], p)
        v = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
        return (v, v, v)
    if t == "MAP_RANGE" and nodo.data_type == "FLOAT":
        ent = {s.identifier: s for s in nodo.inputs}
        v = _valor(ent.get("Value"), p)
        fmin, fmax = _valor(ent.get("From Min") or ent.get("From_Min"), p), _valor(ent.get("From Max") or ent.get("From_Max"), p)
        tmin, tmax = _valor(ent.get("To Min") or ent.get("To_Min"), p), _valor(ent.get("To Max") or ent.get("To_Max"), p)
        f = 0.0 if abs(fmax - fmin) < 1e-9 else (v - fmin) / (fmax - fmin)
        if nodo.clamp:
            f = max(0.0, min(1.0, f))
        r = tmin + (tmax - tmin) * f
        return (r, r, r)
    if t == "MATH":
        a = _valor(nodo.inputs[0], p)
        b = _valor(nodo.inputs[1], p)
        op = nodo.operation
        r = {"ADD": a + b, "SUBTRACT": a - b, "MULTIPLY": a * b, "DIVIDE": a / b if abs(b) > 1e-9 else 0.0,
             "MINIMUM": min(a, b), "MAXIMUM": max(a, b), "POWER": abs(a) ** b if a or b > 0 else 0.0}.get(op, 0.5)
        if nodo.use_clamp:
            r = max(0.0, min(1.0, r))
        return (r, r, r)
    if t == "TEX_IMAGE" and nodo.image:
        return color_imagen(nodo.image)
    # Noise, Voronoi, Wave, Musgrave, Geometry, Attribute, Layer Weight, Fresnel…: valor medio.
    return (0.5, 0.5, 0.5)


_cache_imagen: dict[str, tuple] = {}


def color_imagen(img):
    if img.name not in _cache_imagen:
        try:
            px = img.pixels[:]
            n = len(px) // 4
            paso = max(1, n // 20000)
            muestras = range(0, n, paso)
            _cache_imagen[img.name] = tuple(sum(px[i * 4 + c] for i in muestras) / len(muestras) for c in range(3))
        except Exception:  # noqa: BLE001
            _cache_imagen[img.name] = (0.5, 0.5, 0.5)
    return _cache_imagen[img.name]


def superficies_para_hornear():
    """Mallas grandes y casi horizontales con color procedural (terreno, calles, andenes, pisos)."""
    elegidas = []
    for o in scene.objects:
        if o.type != "MESH" or not o.data or o.hide_render or not o.visible_get(view_layer=capa_vista):
            continue
        if o.data.users > 1 or any(m.type == "NODES" for m in o.modifiers) or len(o.data.uv_layers) >= 8:
            continue
        mats = [m for m in o.data.materials if m]
        if not mats or not any(es_procedural(m) for m in mats) or any(usa_transparencia(m) for m in mats):
            continue
        mw = o.matrix_world
        escala = abs(mw.determinant()) ** (2 / 3)
        nm = mw.to_3x3().inverted_safe().transposed()
        total = horizontal = 0.0
        for poly in o.data.polygons:
            a = poly.area * escala
            total += a
            if (nm @ poly.normal).normalized().z > 0.6:
                horizontal += a
        if horizontal >= MIN_AREA_HORNEO and horizontal / max(total, 1e-6) >= 0.6:
            elegidas.append((horizontal, o))
    elegidas.sort(key=lambda x: x[0], reverse=True)
    return [o for _, o in elegidas[:MAX_HORNEOS]]


MIN_AREA_HORNEO = float(os.environ.get("VISOR_HORNEO_AREA_MIN", "150"))  # m² de superficie horizontal
MAX_HORNEOS = int(os.environ.get("VISOR_HORNEO_MAX", "40"))
TEXEL = float(os.environ.get("VISOR_HORNEO_TEXEL", "0.08"))  # metros por pixel buscados
LADO_MAX = int(os.environ.get("VISOR_HORNEO_LADO_MAX", "2048"))


def hornear(objetos) -> int:
    if not objetos:
        return 0
    try:
        bpy.ops.object.bake.get_rna_type()
    except Exception:  # noqa: BLE001
        return 0
    tmp = bpy.data.scenes.new("__visor_horneo")
    tmp.render.engine = "CYCLES"
    tmp.cycles.device = "CPU"
    tmp.cycles.samples = 4
    tmp.cycles.use_denoising = False
    if hasattr(tmp.cycles, "use_adaptive_sampling"):
        tmp.cycles.use_adaptive_sampling = False
    tmp.render.bake.use_pass_direct = False
    tmp.render.bake.use_pass_indirect = False
    tmp.render.bake.use_pass_color = True
    tmp.render.bake.margin = 6
    vista = tmp.view_layers[0]
    hechos = 0
    try:
        for i, o in enumerate(objetos):
            log("HORNEANDO", f"{i + 1}/{len(objetos)}", o.name)
            malla = o.data
            mw = o.matrix_world
            puntos = [mw @ v.co for v in malla.vertices]
            if not puntos:
                continue
            x0, x1 = min(p.x for p in puntos), max(p.x for p in puntos)
            y0, y1 = min(p.y for p in puntos), max(p.y for p in puntos)
            ancho, alto = max(x1 - x0, 1e-3), max(y1 - y0, 1e-3)
            escala_px = min(1.0 / TEXEL, LADO_MAX / max(ancho, alto))
            w = max(64, min(LADO_MAX, round(ancho * escala_px)))
            h = max(64, min(LADO_MAX, round(alto * escala_px)))
            uv = malla.uv_layers.new(name="visor_horneado")
            if uv is None:
                continue
            datos_uv = uv.data
            for lazo in malla.loops:
                p = puntos[lazo.vertex_index]
                datos_uv[lazo.index].uv = ((p.x - x0) / ancho, (p.y - y0) / alto)
            activa_antes = malla.uv_layers.active_index
            malla.uv_layers.active = uv
            img = bpy.data.images.new(f"horneado_{o.name}"[:60], w, h, alpha=False)
            originales = [s.material for s in o.material_slots]
            temporales = []
            for mat in {m for m in originales if m and m.node_tree}:
                nodo = mat.node_tree.nodes.new("ShaderNodeTexImage")
                nodo.image = img
                mat.node_tree.nodes.active = nodo
                temporales.append((mat, nodo))
            tmp.collection.objects.link(o)
            try:
                for otro in vista.objects:
                    otro.select_set(otro == o, view_layer=vista)
                vista.objects.active = o
                with bpy.context.temp_override(scene=tmp, view_layer=vista, active_object=o, object=o,
                                               selected_objects=[o], selected_editable_objects=[o]):
                    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, use_clear=True)
            except Exception as e:  # noqa: BLE001
                log("AVISO no se pudo hornear", o.name, e)
                malla.uv_layers.remove(uv)
                malla.uv_layers.active_index = activa_antes
                bpy.data.images.remove(img)
                continue
            finally:
                tmp.collection.objects.unlink(o)
                for mat, nodo in temporales:
                    mat.node_tree.nodes.remove(nodo)
            img.pack()
            base = next((m for m in originales if es_procedural(m)), originales[0])
            p_orig = principled(base)
            nuevo = bpy.data.materials.new(f"{base.name}_horneado"[:60])
            nuevo.use_nodes = True
            nt = nuevo.node_tree
            pb = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
            tex = nt.nodes.new("ShaderNodeTexImage")
            tex.image = img
            mapa = nt.nodes.new("ShaderNodeUVMap")
            mapa.uv_map = "visor_horneado"
            nt.links.new(mapa.outputs["UV"], tex.inputs["Vector"])
            nt.links.new(tex.outputs["Color"], pb.inputs["Base Color"])
            if p_orig:
                for nombre in ("Roughness", "Metallic"):
                    s = p_orig.inputs.get(nombre)
                    if s is not None and not s.is_linked:
                        pb.inputs[nombre].default_value = s.default_value
                    elif nombre == "Roughness":
                        pb.inputs[nombre].default_value = 0.85
            for s in o.material_slots:
                s.material = nuevo
            log("HORNEADO", o.name, f"{w}x{h}")
            hechos += 1
    finally:
        bpy.data.scenes.remove(tmp)
    return hechos


def colores_promedio() -> int:
    """Materiales procedurales restantes: color fijo = promedio de sus nodos."""
    cambiados = 0
    for mat in bpy.data.materials:
        if not mat.users or mat.library or not es_procedural(mat):
            continue
        p = principled(mat)
        entrada = p.inputs["Base Color"]
        tipos = nodos_aguas_arriba(entrada)
        if tipos & TIPOS_IMAGEN:
            continue  # el exportador ya usa la imagen de la cadena
        r, g, b = (max(0.0, min(1.0, c)) for c in _color(entrada))
        for enlace in list(entrada.links):
            mat.node_tree.links.remove(enlace)
        entrada.default_value = (r, g, b, 1.0)
        cambiados += 1
    return cambiados


horneados = 0
if os.environ.get("VISOR_SIN_HORNEO") != "1":
    t_horneo = time.time()
    try:
        horneados = hornear(superficies_para_hornear())
    except Exception as e:  # noqa: BLE001
        log("AVISO horneo falló", e)
    log("HORNEO", horneados, "superficies", f"{time.time() - t_horneo:.1f} s")
promediados = colores_promedio()
log("COLORES promedio en", promediados, "materiales")

# ─────────────── 3. Grupos por colección ───────────────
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
if not grupos:
    raise SystemExit("El archivo no tiene objetos visibles para exportar")


def peso(objs) -> int:
    """Costo aproximado: vértices de las mallas únicas + un poco por objeto."""
    mallas = {o.data.name: len(o.data.vertices) for o in objs if o.type == "MESH" and o.data}
    return sum(mallas.values()) + 50 * len(objs)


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


if len(grupos) > MAX_CAPAS:
    # Las capas más pesadas quedan separadas (se pueden ocultar); las livianas se juntan en "Otros".
    ordenados = sorted(grupos, key=lambda g: peso(g[1]), reverse=True)
    separados = {g[0] for g in ordenados[: MAX_CAPAS - 1]}
    resto = [o for nombre, objs in grupos if nombre not in separados for o in objs]
    grupos = [g for g in grupos if g[0] in separados] + [("Otros", resto)]

con_nombre = [i for i, (nombre, _) in enumerate(grupos) if NOMBRE_BASE.search(nombre)]
indice_base = con_nombre[0] if con_nombre else max(
    range(len(grupos)), key=lambda i: (extension(grupos[i][1]), len(grupos[i][1])))
# Orden de carga: la base primero y luego de la más liviana a la más pesada.
orden = [indice_base] + sorted((i for i in range(len(grupos)) if i != indice_base), key=lambda i: peso(grupos[i][1]))
grupos = [grupos[i] for i in orden]
log("GRUPOS", len(grupos), "base:", grupos[0][0])

# ─────────────── 4. Exportar cada capa aislada ───────────────


def acelerar_exportador_gltf() -> bool:
    """Evita un recorrido cuadrático del exportador glTF de Blender.

    Al buscar las instancias de Geometry Nodes, el exportador recorre TODAS las instancias de la
    escena por cada objeto (objetos × instancias). Con miles de objetos son horas. Aquí se agrupan
    las instancias por objeto una sola vez por escena y se entrega la misma información.
    Solo cambia ese bucle; si el código del exportador no coincide, no se toca nada.
    """
    import inspect
    import textwrap
    from types import SimpleNamespace

    try:
        from io_scene_gltf2.blender.exp import tree
    except ImportError:
        return False
    funcion = tree.VExportTree.recursive_node_traverse
    try:
        fuente = textwrap.dedent(inspect.getsource(funcion))
    except (OSError, TypeError):
        return False
    lineas = [l for l in fuente.splitlines() if "for inst in depsgraph.object_instances" in l]
    if len(lineas) != 1:
        return False
    sangria = lineas[0][: len(lineas[0]) - len(lineas[0].lstrip())]
    viejo = f"{sangria}for inst in depsgraph.object_instances:  # use only as iterator\n{sangria}    if inst.parent == eval:"
    if viejo not in fuente:
        return False
    nuevo = f"{sangria}for inst in __visor_instancias(blender_object):\n{sangria}    if True:"
    cache: dict = {"escena": None, "por_padre": {}}

    def instancias(obj):
        escena = bpy.context.scene.name
        if cache["escena"] != escena:
            por_padre: dict = {}
            dg = bpy.context.evaluated_depsgraph_get()
            for inst in dg.object_instances:  # los elementos solo valen durante la iteración: se copian
                if not inst.is_instance or inst.parent is None:
                    continue
                padre = inst.parent.original
                por_padre.setdefault((padre.name, padre.library), []).append(SimpleNamespace(
                    is_instance=True,
                    object=SimpleNamespace(data=inst.object.data),
                    matrix_world=inst.matrix_world.copy(),
                ))
            cache["escena"], cache["por_padre"] = escena, por_padre
        return cache["por_padre"].get((obj.name, obj.library), ())

    espacio = dict(tree.__dict__)
    espacio["__visor_instancias"] = instancias
    exec(compile(fuente.replace(viejo, nuevo), tree.__file__, "exec"), espacio)
    tree.VExportTree.recursive_node_traverse = espacio["recursive_node_traverse"]
    return True


# lista -> [lista, {elemento: índice}, cuántos elementos ya están indexados]
_UNICOS: dict[int, list] = {}


def acelerar_listas_gltf() -> bool:
    """El exportador agrega cada nodo/malla/accessor a su lista con `if obj in lista` (cuadrático).

    Se reemplaza por un índice con diccionario. Mismo resultado: los objetos del exportador
    comparan por identidad, y los que definen __eq__ (BinaryData, ImageData) también definen __hash__.
    """
    try:
        from io_scene_gltf2.blender.exp import exporter
    except ImportError:
        return False
    nombre = "_GlTF2Exporter__append_unique_and_get_index"
    if not hasattr(exporter.GlTF2Exporter, nombre):
        return False

    def unico(target: list, obj):
        try:
            hash(obj)
        except TypeError:
            if obj in target:
                return target.index(obj)
            target.append(obj)
            return len(target) - 1
        ent = _UNICOS.get(id(target))
        if ent is None or ent[0] is not target or len(target) < ent[2]:
            ent = [target, {}, 0]
            _UNICOS[id(target)] = ent
        mapa = ent[1]
        for i in range(ent[2], len(target)):  # elementos agregados por otro camino
            try:
                mapa.setdefault(target[i], i)
            except TypeError:
                pass
        ent[2] = len(target)
        i = mapa.get(obj)
        if i is not None:
            return i
        indice = len(target)
        target.append(obj)
        mapa[obj] = indice
        ent[2] = indice + 1
        return indice

    setattr(exporter.GlTF2Exporter, nombre, staticmethod(unico))
    return True


log("EXPORTADOR acelerado" if acelerar_exportador_gltf() else "EXPORTADOR sin cambios (versión distinta de Blender)")
log("LISTAS aceleradas" if acelerar_listas_gltf() else "LISTAS sin cambios (versión distinta de Blender)")
props_gltf = set(bpy.ops.export_scene.gltf.get_rna_type().properties.keys())
capas = []
for i, (nombre, objs) in enumerate(grupos):
    es_base = i == 0
    log("PROGRESO", f"{i + 1}/{len(grupos)}", nombre)
    t0 = time.time()
    exportar = set(objs) | (set(camaras) if es_base else set())
    enlazar = set(exportar)
    for o in exportar:  # los padres van en la escena (sin exportarse) para conservar posiciones
        p = o.parent
        while p:
            enlazar.add(p)
            p = p.parent
    tmp = bpy.data.scenes.new(f"__visor_capa_{i}")
    try:
        for o in enlazar:
            tmp.collection.objects.link(o)
        vista = tmp.view_layers[0]
        archivo = f"capa-{i:02d}.glb"
        with bpy.context.temp_override(scene=tmp, view_layer=vista):
            for o in enlazar:
                o.select_set(o in exportar, view_layer=vista)
            opciones = {
                "filepath": str(SALIDA / archivo),
                "export_format": "GLB",
                "use_selection": True,
                "use_active_scene": True,
                "export_apply": True,
                "export_cameras": es_base,
                "export_lights": False,
                "export_extras": True,
                "export_animations": False,
                "export_current_frame": True,
                # Las instancias GPU las arma el optimizador (glTF-Transform `instance`) en segundos;
                # el paso equivalente de Blender es cuadrático y con miles de objetos tarda horas.
                "export_gpu_instances": False,
                "export_gn_mesh": True,
                "export_image_format": "AUTO",
            }
            bpy.ops.export_scene.gltf(**{k: v for k, v in opciones.items() if k in props_gltf})
    finally:
        bpy.data.scenes.remove(tmp)
        _UNICOS.clear()  # no retener los datos de la capa anterior
    capas.append({
        "clave": f"capa-{i:02d}",
        "etiqueta": nombre,
        "archivo": archivo,
        "base": es_base,
        "bytes": (SALIDA / archivo).stat().st_size,
        "objetos": len(objs),
    })
    log("CAPA", nombre, f"{time.time() - t0:.1f} s", f"{capas[-1]['bytes'] / 1e6:.1f} MB")

# ─────────────── 5. Luces de Blender (para el modo noche) ───────────────
luces = []
for o in scene.objects:
    if o.type != "LIGHT" or o.hide_render or not o.visible_get(view_layer=capa_vista) or o.data.type == "SUN":
        continue
    x, y, z = o.matrix_world.translation
    datos = o.data
    r, g, b = (max(0, min(255, round(c * 255))) for c in datos.color)
    alcance = datos.cutoff_distance if getattr(datos, "use_custom_distance", False) else 12.0
    luces.append({
        "id": f"blender:{o.name}"[:64],
        "nombre": o.name[:80],
        "posicion": [round(x, 3), round(z, 3), round(-y, 3)],  # Blender Z-arriba → glTF Y-arriba
        "color": f"#{r:02x}{g:02x}{b:02x}",
        "intensidad": max(5, min(100, round(datos.energy / 10))),
        "alcance": round(max(1.0, min(200.0, alcance)), 2),
        "canal": None,
        "origen": "blender",
    })

# ─────────────── 6. Cielo HDR del World ───────────────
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
    "luces": luces,
    "texturas": {
        "total": total_texturas,
        "reenlazadas": reenlazadas,
        "faltantes": [{"archivo": k, "materiales": sorted(v)[:20]} for k, v in sorted(faltantes.items())],
    },
    "proxies_quitados": quitados,
    "superficies_horneadas": horneados,
    "colores_promedio": promediados,
    "segundos": round(time.time() - inicio, 1),
}
(SALIDA / "manifiesto.json").write_text(json.dumps(manifiesto, ensure_ascii=False, indent=2), encoding="utf-8")
log("LISTO", json.dumps({k: v for k, v in manifiesto.items() if k not in ("capas", "luces", "texturas")}, ensure_ascii=False))
