"""Subidas en .rar y .7z (además de .zip)."""
import subprocess
from pathlib import Path

import pytest

from app import comprimidos
from app.conversion import ErrorConversion, extraer_zip
from tests.test_subidas import BLEND, ConversorFalso, subir  # noqa: F401  (fixture crear)
from tests.test_subidas import crear  # noqa: F401

DATOS = Path(__file__).parent / "archivos"
SIN_7Z = comprimidos.buscar_7z() is None
requiere_7z = pytest.mark.skipif(SIN_7Z, reason="7-Zip (7zz) no está instalado")


def hacer_7z(tmp_path: Path, archivos: dict[str, bytes], nombre="todo.7z") -> bytes:
    origen = tmp_path / "origen-7z"
    for ruta, datos in archivos.items():
        (origen / ruta).parent.mkdir(parents=True, exist_ok=True)
        (origen / ruta).write_bytes(datos)
    destino = tmp_path / nombre
    exe = comprimidos.buscar_7z()
    assert exe
    subprocess.run([exe, "a", "-y", str(destino), "."], cwd=origen, check=True, capture_output=True)
    return destino.read_bytes()


@requiere_7z
@pytest.mark.parametrize("archivo", ["rar5-solid.rar", "rar3-solid.rar"])
def test_extrae_rar4_y_rar5_solidos(tmp_path, archivo):
    assert sorted(comprimidos.listar(DATOS / archivo)) == ["stest1.txt", "stest2.txt"]
    extraer_zip(DATOS / archivo, tmp_path / "x")
    assert (tmp_path / "x" / "stest1.txt").read_bytes().startswith(b"000")
    assert (tmp_path / "x" / "stest2.txt").stat().st_size == 2048


@requiere_7z
def test_sube_7z_con_blend_y_texturas(crear, tmp_path):
    cliente, conversor, ajustes = crear()
    contenido = hacer_7z(tmp_path, {"proyecto/casa.blend": BLEND, "proyecto/tex/muro.png": b"png"})
    r = subir(cliente, archivo=("proyecto.7z", contenido))
    assert r.status_code == 202, r.text
    assert conversor.llamadas[0]["blend"].name == "casa.blend"
    assert "principal/proyecto/tex/muro.png" in conversor.llamadas[0]["archivos"]
    assert (ajustes.subidas / "casa-alamo" / "principal.7z").is_file()
    assert cliente.get("/api/proyectos/casa-alamo").json()["estado"] == "listo"


@requiere_7z
def test_texturas_en_rar_al_subir(crear):
    cliente, conversor, _ = crear()
    r = subir(cliente, texturas=("texturas.rar", (DATOS / "rar5-solid.rar").read_bytes()))
    assert r.status_code == 202, r.text
    assert "texturas/stest1.txt" in conversor.llamadas[0]["archivos"]


@requiere_7z
def test_7z_sin_blend_se_rechaza(crear, tmp_path):
    cliente, _, _ = crear()
    r = subir(cliente, archivo=("nada.7z", hacer_7z(tmp_path, {"leeme.txt": b"hola"})))
    assert r.status_code == 400
    assert "no contiene" in r.json()["detail"]


@requiere_7z
def test_rar_falso_se_rechaza(crear):
    cliente, _, _ = crear()
    r = subir(cliente, archivo=("roto.rar", b"esto no es un rar"))
    assert r.status_code == 400
    assert "no es un archivo comprimido válido" in r.json()["detail"]


@requiere_7z
def test_subir_texturas_despues_en_rar(crear):
    cliente, _, ajustes = crear()
    assert subir(cliente).status_code == 202
    r = cliente.post("/api/proyectos/casa-alamo/texturas",
                     files=[("archivos", ("mas.rar", (DATOS / "rar5-solid.rar").read_bytes()))])
    assert r.status_code == 200, r.text
    assert sorted(r.json()["guardados"]) == ["stest1.txt", "stest2.txt"]
    assert (ajustes.subidas / "casa-alamo" / "texturas_extra" / "mas" / "stest1.txt").is_file()


@requiere_7z
def test_7z_con_enlace_simbolico_se_rechaza(tmp_path):
    origen = tmp_path / "origen"
    origen.mkdir()
    (origen / "bueno.png").write_bytes(b"png")
    (origen / "malo").symlink_to("/etc")
    archivo = tmp_path / "trampa.7z"
    exe = comprimidos.buscar_7z()
    assert exe
    subprocess.run([exe, "a", "-snl", "-y", str(archivo), "."], cwd=origen, check=True, capture_output=True)
    destino = tmp_path / "x"
    with pytest.raises(ErrorConversion, match="enlaces simbólicos"):
        extraer_zip(archivo, destino)
    assert not destino.exists() or not any(destino.iterdir())


@pytest.mark.parametrize("nombre,ok", [
    ("tex/a.png", True), ("a.png", True), ("../a.png", False), ("tex/../../a.png", False),
    ("/etc/passwd", False), ("C:\\x.png", False), ("..\\a.png", False), ("", False),
])
def test_rutas_seguras(nombre, ok):
    assert comprimidos._ruta_segura(nombre) is ok


def test_sin_7z_mensaje_claro(tmp_path, monkeypatch):
    monkeypatch.setattr(comprimidos, "buscar_7z", lambda: None)
    (tmp_path / "a.rar").write_bytes(b"Rar!")
    with pytest.raises(ErrorConversion, match="falta 7-Zip"):
        extraer_zip(tmp_path / "a.rar", tmp_path / "x")
