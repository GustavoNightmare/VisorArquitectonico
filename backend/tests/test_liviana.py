"""Versión liviana (para celulares) de los proyectos."""

import json
from pathlib import Path

from fastapi.testclient import TestClient
from sqlmodel import Session

from app.config import Ajustes
from app.conversion import TRABAJO_LIVIANA, ColaConversion, nombre_liviana
from app.main import create_app
from app.models import Capa, Proyecto

from .test_api import entorno  # noqa: F401  (fixture)


def test_nombre_liviana():
    assert nombre_liviana("capa-00.glb") == "capa-00.liviana.glb"
    assert nombre_liviana("Base.GLB") == "Base.liviana.glb"
    assert nombre_liviana("capa-00.glb", "media") == "capa-00.media.glb"


def test_sin_version_liviana_el_detalle_la_deja_vacia(entorno):  # noqa: F811
    d = entorno.get("/api/proyectos/casa-prueba").json()
    assert d["bytes_liviano"] is None
    assert all(c["url_liviana"] is None for c in d["capas"])


def test_con_version_liviana_se_publica_y_se_entrega(entorno):  # noqa: F811
    ajustes: Ajustes = entorno.app.state.ajustes
    carpeta = ajustes.proyectos / "casa-prueba"
    (carpeta / "base.liviana.glb").write_bytes(b"glTF" + b"\0" * 6)
    d = entorno.get("/api/proyectos/casa-prueba").json()
    base = next(c for c in d["capas"] if c["clave"] == "base")
    assert base["url_liviana"].startswith("/api/proyectos/casa-prueba/archivos/base.liviana.glb?v=")
    assert base["bytes_liviana"] == 10
    # Falta la de «muebles»: el total no se informa y el visor usa la versión completa.
    assert d["bytes_liviano"] is None

    (carpeta / "muebles.liviana.glb").write_bytes(b"glTF" + b"\0" * 4)
    d = entorno.get("/api/proyectos/casa-prueba").json()
    assert d["bytes_liviano"] == 18
    r = entorno.get(base["url_liviana"])
    assert r.status_code == 200 and r.content.startswith(b"glTF")
    # La media se publica aparte (aquí todavía no existe).
    assert d["bytes_media"] is None and base["url_media"] is None


def test_version_media(entorno):  # noqa: F811
    ajustes: Ajustes = entorno.app.state.ajustes
    carpeta = ajustes.proyectos / "casa-prueba"
    for nombre in ("base.media.glb", "muebles.media.glb"):
        (carpeta / nombre).write_bytes(b"glTF" + b"\0" * 16)
    d = entorno.get("/api/proyectos/casa-prueba").json()
    assert d["bytes_media"] == 40
    url = next(c for c in d["capas"] if c["clave"] == "base")["url_media"]
    assert "/archivos/base.media.glb?v=" in url
    assert entorno.get(url).status_code == 200


def test_no_entrega_livianas_de_archivos_no_registrados(entorno):  # noqa: F811
    ajustes: Ajustes = entorno.app.state.ajustes
    (ajustes.proyectos / "casa-prueba" / "secreto.liviana.glb").write_bytes(b"glTF")
    assert entorno.get("/api/proyectos/casa-prueba/archivos/secreto.liviana.glb").status_code == 404


def _cola(tmp_path: Path, llamadas: list) -> tuple[ColaConversion, Ajustes]:
    ajustes = Ajustes(datos=tmp_path / "datos", frontend=tmp_path)
    app = create_app(ajustes)
    cola = ColaConversion(ajustes, app.state.motor, ejecutor=lambda *a: None, sincronica=True,
                          aligerador=lambda glbs, log: llamadas.append([g.name for g in glbs]))
    with Session(app.state.motor) as s:
        s.add(Proyecto(slug="p", nombre="P", capas=[Capa(clave="a", etiqueta="A", archivo="capa-00.glb", orden=0, base=True)]))
        s.commit()
    (ajustes.proyectos / "p").mkdir(parents=True)
    (ajustes.proyectos / "p" / "capa-00.glb").write_bytes(b"glTF")
    return cola, ajustes


def test_al_iniciar_genera_las_livianas_que_faltan(tmp_path: Path):
    llamadas: list = []
    cola, ajustes = _cola(tmp_path, llamadas)
    cola.iniciar()
    assert llamadas == [["capa-00.glb"]]
    # Con solo la ligera todavía falta la media: se vuelve a pedir.
    (ajustes.proyectos / "p" / "capa-00.liviana.glb").write_bytes(b"glTF")
    llamadas.clear()
    cola.iniciar()
    assert llamadas == [["capa-00.glb"]]
    # Con las dos, no se repite.
    (ajustes.proyectos / "p" / "capa-00.media.glb").write_bytes(b"glTF")
    llamadas.clear()
    cola.iniciar()
    assert llamadas == []


def test_endpoint_encola_la_version_liviana(tmp_path: Path):
    ajustes = Ajustes(datos=tmp_path / "datos", frontend=tmp_path)
    llamadas: list = []
    app = create_app(ajustes, conversion_sincronica=True)
    app.state.cola.aligerador = lambda glbs, log: llamadas.append(len(glbs))
    with Session(app.state.motor) as s:
        s.add(Proyecto(slug="p", nombre="P", capas=[Capa(clave="a", etiqueta="A", archivo="capa-00.glb", orden=0, base=True)]))
        s.add(Proyecto(slug="q", nombre="Q", estado="procesando"))
        s.commit()
    c = TestClient(app)
    assert c.post("/api/proyectos/p/liviana").status_code == 202
    assert llamadas == [1]
    assert c.post("/api/proyectos/q/liviana").status_code == 409


def test_la_conversion_completa_tambien_genera_la_liviana(tmp_path: Path):
    """Después de Blender y del optimizador, se llama al aligerador con todas las capas."""
    ajustes = Ajustes(datos=tmp_path / "datos", frontend=tmp_path)
    llamadas: list = []

    def ejecutor(blend, salida, busqueda, progreso, log):
        (salida / "capa-00.glb").write_bytes(b"glTF")
        (salida / "capa-01.glb").write_bytes(b"glTF")
        (salida / "manifiesto.json").write_text(json.dumps({"capas": [
            {"clave": "a", "etiqueta": "A", "archivo": "capa-00.glb", "base": True},
            {"clave": "b", "etiqueta": "B", "archivo": "capa-01.glb", "base": False},
        ]}), encoding="utf-8")

    app = create_app(ajustes, ejecutor=ejecutor, conversion_sincronica=True)
    app.state.cola.aligerador = lambda glbs, log: llamadas.append([g.name for g in glbs])
    with Session(app.state.motor) as s:
        s.add(Proyecto(slug="p", nombre="P", estado="procesando"))
        s.commit()
    principal = ajustes.subidas / "p" / "principal"
    principal.mkdir(parents=True)
    (principal / "x.blend").write_bytes(b"BLENDER")
    app.state.cola.procesar("p")
    assert llamadas == [["capa-00.glb", "capa-01.glb"]]
    assert TRABAJO_LIVIANA == "liviana:"
