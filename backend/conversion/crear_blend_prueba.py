"""Crea un proyecto de prueba como el de un usuario: .blend con una textura que apunta
a otro equipo + un .zip con la carpeta de texturas.

  blender --background --factory-startup --python crear_blend_prueba.py -- <carpeta_salida>
"""

import struct
import sys
import zipfile
import zlib
from pathlib import Path

import bpy

salida = Path(sys.argv[sys.argv.index("--") + 1:][0])
(salida / "texturas_casa" / "materiales").mkdir(parents=True, exist_ok=True)


def png_tablero(ruta: Path, n=64, a=(180, 60, 40), b=(235, 220, 200)):
    filas = b"".join(b"\0" + b"".join(bytes(a if ((x // 8) + (y // 8)) % 2 else b) for x in range(n)) for y in range(n))
    trozo = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    ruta.write_bytes(b"\x89PNG\r\n\x1a\n" + trozo(b"IHDR", struct.pack(">IIBBBBB", n, n, 8, 2, 0, 0, 0)) + trozo(b"IDAT", zlib.compress(filas)) + trozo(b"IEND", b""))


textura = salida / "texturas_casa" / "materiales" / "ladrillo_rojo.png"
png_tablero(textura)

bpy.ops.wm.read_factory_settings(use_empty=True)
escena = bpy.context.scene


def coleccion(nombre):
    c = bpy.data.collections.new(nombre)
    escena.collection.children.link(c)
    return c


suelo_col, casa_col, jardin_col = coleccion("Terreno"), coleccion("Casa"), coleccion("Jardin")

bpy.ops.mesh.primitive_plane_add(size=40)
suelo = bpy.context.object
suelo.name = "Suelo"
mat_suelo = bpy.data.materials.new("Pasto")
mat_suelo.diffuse_color = (0.25, 0.5, 0.2, 1)
mat_suelo.use_nodes = True
mat_suelo.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.25, 0.5, 0.2, 1)
suelo.data.materials.append(mat_suelo)

bpy.ops.mesh.primitive_cube_add(size=6, location=(0, 0, 3))
casa = bpy.context.object
casa.name = "Casa_muros"
mat = bpy.data.materials.new("Ladrillo")
mat.use_nodes = True
nodo = mat.node_tree.nodes.new("ShaderNodeTexImage")
nodo.image = bpy.data.images.load(str(textura))
mat.node_tree.links.new(nodo.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
casa.data.materials.append(mat)

for i, x in enumerate((-12, 12)):
    bpy.ops.mesh.primitive_cone_add(radius1=2, depth=6, location=(x, 8, 3))
    bpy.context.object.name = f"Arbol_{i}"
    m = bpy.data.materials.new(f"Hojas_{i}")
    m.use_nodes = True
    m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.1, 0.35, 0.12, 1)
    bpy.context.object.data.materials.append(m)

for obj, col in ((suelo, suelo_col), (casa, casa_col), (bpy.data.objects["Arbol_0"], jardin_col), (bpy.data.objects["Arbol_1"], jardin_col)):
    for c in obj.users_collection:
        c.objects.unlink(obj)
    col.objects.link(obj)

bpy.ops.object.camera_add(location=(18, -18, 10), rotation=(1.2, 0, 0.785))
bpy.context.object.name = "Camara_fachada"

# La textura apunta a una ruta de "otro equipo", como pasa al copiar proyectos.
nodo.image.filepath = "C:/Users/otro_pc/Proyectos/texturas/ladrillo_rojo.png"
bpy.ops.wm.save_as_mainfile(filepath=str(salida / "casa_prueba.blend"))

with zipfile.ZipFile(salida / "texturas_casa.zip", "w") as z:
    z.write(textura, "texturas_casa/materiales/ladrillo_rojo.png")
print("CREADO", salida / "casa_prueba.blend", salida / "texturas_casa.zip")
