"""Envío comprimido (gzip) de modelos y frontend."""

import gzip
import os

from app import comprimir
from app.config import Ajustes

from .test_api import entorno  # noqa: F401  (fixture)

CONTENIDO = b"glTF" + b"\x00\x01\x02\x03" * 5000  # muy comprimible


def preparar(entorno):  # noqa: F811
    ajustes: Ajustes = entorno.app.state.ajustes
    ruta = ajustes.proyectos / "casa-prueba" / "base.glb"
    ruta.write_bytes(CONTENIDO)
    url = next(c for c in entorno.get("/api/proyectos/casa-prueba").json()["capas"] if c["clave"] == "base")["url"]
    return ruta, url


def test_acepta_gzip():
    assert comprimir.acepta_gzip("gzip, deflate, br")
    assert comprimir.acepta_gzip("br;q=1.0, gzip;q=0.8")
    assert not comprimir.acepta_gzip("gzip;q=0")
    assert not comprimir.acepta_gzip("br")
    assert not comprimir.acepta_gzip(None)


def test_sin_copia_gz_se_envia_normal(entorno):  # noqa: F811
    _, url = preparar(entorno)
    r = entorno.get(url, headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200 and r.content == CONTENIDO
    assert "content-encoding" not in r.headers


def test_con_copia_gz_se_envia_comprimido_y_con_tamano_real(entorno):  # noqa: F811
    ruta, url = preparar(entorno)
    gz = comprimir.comprimir(ruta)
    assert gz and gz.stat().st_size < len(CONTENIDO) / 10
    assert gzip.decompress(gz.read_bytes()) == CONTENIDO
    r = entorno.get(url, headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert r.headers["content-encoding"] == "gzip"
    assert r.headers["x-file-size"] == str(len(CONTENIDO))
    assert r.headers["content-type"] == "model/gltf-binary"
    assert "Accept-Encoding" in r.headers["vary"]
    assert r.content == CONTENIDO  # el cliente lo descomprime


def test_rangos_o_sin_gzip_reciben_el_original(entorno):  # noqa: F811
    ruta, url = preparar(entorno)
    comprimir.comprimir(ruta)
    r = entorno.get(url, headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in r.headers and r.content == CONTENIDO
    r = entorno.get(url, headers={"Accept-Encoding": "gzip", "Range": "bytes=0-3"})
    assert "content-encoding" not in r.headers and r.content == b"glTF"


def test_copia_vieja_no_se_usa(entorno):  # noqa: F811
    ruta, url = preparar(entorno)
    gz = comprimir.comprimir(ruta)
    viejo = ruta.stat().st_mtime
    os.utime(gz, (viejo - 100, viejo - 100))  # el original cambió después de comprimir
    assert comprimir.vigente(ruta) is None
    r = entorno.get(url, headers={"Accept-Encoding": "gzip"})
    assert "content-encoding" not in r.headers and r.content == CONTENIDO


def test_comprimir_carpeta_borra_huerfanas_y_no_toca_lo_incomprimible(tmp_path):
    (tmp_path / "a.glb").write_bytes(CONTENIDO)
    (tmp_path / "b.glb").write_bytes(os.urandom(5000))  # no se comprime: no vale la pena
    (tmp_path / "viejo.glb.gz").write_bytes(b"x")
    assert comprimir.comprimir_carpeta(tmp_path) == 1
    assert (tmp_path / "a.glb.gz").is_file()
    assert not (tmp_path / "b.glb.gz").exists()
    assert not (tmp_path / "viejo.glb.gz").exists()
    assert comprimir.comprimir_carpeta(tmp_path) == 0  # ya estaba hecho


def test_frontend_assets_comprimidos(entorno):  # noqa: F811
    ajustes: Ajustes = entorno.app.state.ajustes
    assets = ajustes.frontend / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    (ajustes.frontend / "index.html").write_text("<html></html>")
    js = "console.log('visor');\n" * 500
    (assets / "app-123.js").write_text(js)
    r = entorno.get("/assets/app-123.js", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200 and r.headers["content-encoding"] == "gzip"
    assert "javascript" in r.headers["content-type"]
    assert r.text == js
    assert entorno.get("/assets/app-123.js.gz").headers.get("content-encoding") is None  # no se sirve el .gz suelto
