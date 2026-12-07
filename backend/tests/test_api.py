from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.config import Ajustes
from app.main import create_app
from app.models import Capa, Proyecto, Vista


@pytest.fixture
def entorno(tmp_path: Path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><div id=root></div>", encoding="utf-8")
    (dist / "assets" / "app-123.js").write_text("console.log(1)", encoding="utf-8")
    ajustes = Ajustes(datos=tmp_path / "datos", frontend=dist)
    app = create_app(ajustes)

    carpeta = ajustes.proyectos / "casa-prueba"
    carpeta.mkdir(parents=True)
    (carpeta / "base.glb").write_bytes(b"glTF" + b"\0" * 60)
    (carpeta / "muebles.glb").write_bytes(b"glTF" + b"\0" * 20)
    (carpeta / "cielo.hdr").write_bytes(b"#?RADIANCE")
    (carpeta / "secreto.blend").write_bytes(b"BLENDER")
    (ajustes.datos / "fuera.glb").write_bytes(b"glTF")

    with Session(app.state.motor) as s:
        s.add(
            Proyecto(
                slug="casa-prueba",
                nombre="Casa de prueba",
                descripcion="Proyecto de prueba",
                cielo="cielo.hdr",
                capas=[
                    Capa(clave="muebles", etiqueta="Muebles", archivo="muebles.glb", orden=1, bytes=24),
                    Capa(clave="base", etiqueta="Base", archivo="base.glb", orden=0, base=True, bytes=64),
                ],
                vistas=[
                    Vista(clave="sala", etiqueta="Sala", tipo="fija", orden=1, datos={"posicion": [1, 2, 3], "objetivo": [0, 0, 0]}),
                    Vista(clave="orbita", etiqueta="Órbita", tipo="direccion", orden=0, datos={"direccion": [1, 1, 1]}),
                ],
            )
        )
        s.commit()
    return TestClient(app)


def test_salud(entorno):
    assert entorno.get("/api/salud").json() == {"ok": True}


def test_catalogo_resume_proyectos(entorno):
    r = entorno.get("/api/proyectos")
    assert r.status_code == 200
    assert r.json() == [
        {"slug": "casa-prueba", "nombre": "Casa de prueba", "descripcion": "Proyecto de prueba", "estado": "listo", "mensaje": "", "capas": 2, "bytes": 88,
         "texturas_faltantes": 0}
    ]


def test_detalle_ordena_capas_y_vistas(entorno):
    d = entorno.get("/api/proyectos/casa-prueba").json()
    assert [c["clave"] for c in d["capas"]] == ["base", "muebles"]
    assert d["capas"][0]["base"] is True
    assert [v["clave"] for v in d["vistas"]] == ["orbita", "sala"]
    assert d["vistas"][1]["datos"] == {"posicion": [1, 2, 3], "objetivo": [0, 0, 0]}
    assert d["capas"][0]["url"].startswith("/api/proyectos/casa-prueba/archivos/base.glb?v=")
    assert d["cielo_url"].startswith("/api/proyectos/casa-prueba/archivos/cielo.hdr?v=")
    assert d["bytes"] == 88


def test_proyecto_inexistente(entorno):
    assert entorno.get("/api/proyectos/no-existe").status_code == 404


def test_entrega_glb_registrado(entorno):
    url = entorno.get("/api/proyectos/casa-prueba").json()["capas"][0]["url"]
    r = entorno.get(url)
    assert r.status_code == 200
    assert r.headers["content-type"] == "model/gltf-binary"
    assert r.content.startswith(b"glTF")
    assert "immutable" in r.headers["cache-control"]


def test_admite_descarga_parcial(entorno):
    r = entorno.get("/api/proyectos/casa-prueba/archivos/base.glb", headers={"Range": "bytes=0-3"})
    assert r.status_code == 206
    assert r.content == b"glTF"


@pytest.mark.parametrize(
    "nombre",
    ["secreto.blend", "..%2Ffuera.glb", "..%2F..%2Fvisor.db", "no-existe.glb"],
)
def test_no_entrega_archivos_no_registrados(entorno, nombre):
    assert entorno.get(f"/api/proyectos/casa-prueba/archivos/{nombre}").status_code == 404


def test_api_desconocida_no_devuelve_frontend(entorno):
    r = entorno.get("/api/otra-cosa")
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("application/json")


def test_frontend_y_rutas_spa(entorno):
    assert "root" in entorno.get("/").text
    assert "root" in entorno.get("/proyectos/casa-prueba").text
    activo = entorno.get("/assets/app-123.js")
    assert activo.status_code == 200 and "immutable" in activo.headers["cache-control"]


def test_frontend_no_sale_de_dist(entorno):
    r = entorno.get("/..%2Fdatos%2Fvisor.db")
    assert r.status_code == 200
    assert "root" in r.text  # devuelve index.html, nunca la base de datos
