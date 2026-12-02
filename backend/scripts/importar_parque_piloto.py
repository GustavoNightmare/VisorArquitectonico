"""Registra el parque del piloto (E:/Descargas/ParqueWeb_Piloto) como proyecto del catálogo.

Uso:  uv run python scripts/importar_parque_piloto.py [--origen RUTA]
Los GLB se enlazan (hard link) en datos/proyectos/<slug>/ para no duplicar 190 MB;
si el disco no lo permite, se copian. Se puede ejecutar varias veces.
"""

import argparse
import os
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlmodel import Session, select  # noqa: E402

from app.config import Ajustes  # noqa: E402
from app.db import crear_motor  # noqa: E402
from app.models import Capa, Proyecto, Vista  # noqa: E402

SLUG = "parque-paso49"
CAPAS = [
    ("base", "Parque base", "parque-color.glb", True),
    ("estructuras", "Estructuras", "lote-estructuras.glb", False),
    ("jardines", "Jardines", "lote-jardines.glb", False),
    ("ciudad", "Ciudad", "lote-ciudad.glb", False),
    ("vegetacion", "Vegetación y personas", "lote-vegetacion.glb", False),
]
VISTAS = [
    ("orbita", "Órbita", "direccion", {"direccion": [1, 0.9, 1.25]}),
    ("cenital", "Cenital", "direccion", {"direccion": [0, 1, 0.001], "cenital": True}),
    ("panoramica", "Panorámica", "direccion", {"direccion": [-1.05, 0.43, 1.25]}),
    ("oeste", "Sendero oeste", "fija", {"posicion": [-79, 49, 27], "objetivo": [-79, 15, 15]}),
    ("plaza", "Plaza de los Soles", "camara_gltf", {"camara": "WEB_Plaza_de_los_Soles"}),
]
CIELO = ("assets/cielo-nubes-512.hdr", "cielo-nubes-512.hdr")


def enlazar(origen: Path, destino: Path) -> None:
    if destino.exists():
        destino.unlink()
    try:
        os.link(origen, destino)
    except OSError:
        shutil.copy2(origen, destino)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--origen", type=Path, default=Path("E:/Descargas/ParqueWeb_Piloto"))
    args = parser.parse_args()

    ajustes = Ajustes.desde_entorno()
    motor = crear_motor(ajustes)
    carpeta = ajustes.proyectos / SLUG
    carpeta.mkdir(parents=True, exist_ok=True)

    archivos = [(args.origen / a, carpeta / a) for _, _, a, _ in CAPAS]
    archivos.append((args.origen / CIELO[0], carpeta / CIELO[1]))
    faltan = [str(o) for o, _ in archivos if not o.is_file()]
    if faltan:
        sys.exit("Faltan archivos del piloto:\n  " + "\n  ".join(faltan))
    for origen, destino in archivos:
        enlazar(origen, destino)

    with Session(motor) as s:
        anterior = s.exec(select(Proyecto).where(Proyecto.slug == SLUG)).first()
        if anterior:
            s.delete(anterior)
            s.commit()
        proyecto = Proyecto(
            slug=SLUG,
            nombre="Parque paso 49",
            descripcion="Parque con plaza, senderos, jardines y ciudad alrededor. Modelado en Blender.",
            hora_inicial=15.5,
            cielo=CIELO[1],
            capas=[
                Capa(clave=c, etiqueta=e, archivo=a, orden=i, base=b, bytes=(carpeta / a).stat().st_size)
                for i, (c, e, a, b) in enumerate(CAPAS)
            ],
            vistas=[Vista(clave=c, etiqueta=e, tipo=t, orden=i, datos=d) for i, (c, e, t, d) in enumerate(VISTAS)],
        )
        s.add(proyecto)
        s.commit()
        total = sum(c.bytes for c in proyecto.capas)
    print(f"Proyecto '{SLUG}' registrado: {len(CAPAS)} capas, {total / 1e6:.1f} MB en {carpeta}")


if __name__ == "__main__":
    main()
