import io
import json
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Ajustes
from app.conversion import ErrorConversion, elegir_blend, extraer_zip
from app.main import create_app, slug_de

BLEND = b"BLENDER-v405" + b"\0" * 100


class ConversorFalso:
    """Imita a Blender: deja dos capas GLB y un manifiesto, y recuerda con qué se llamó."""

    def __init__(self, falla: str | None = None):
        self.falla = falla
        self.llamadas: list[dict] = []

    def __call__(self, blend: Path, salida: Path, busqueda: list[Path], al_progreso, log: Path):
        archivos = sorted(str(p.relative_to(busqueda[0])).replace("\\", "/") for p in busqueda[0].rglob("*") if p.is_file())
        self.llamadas.append({"blend": blend, "archivos": archivos})
        al_progreso("Exportando capa 1/2 Terreno")
        if self.falla:
            raise ErrorConversion(self.falla)
        (salida / "capa-00.glb").write_bytes(b"glTF" + b"\0" * 40)
        (salida / "capa-01.glb").write_bytes(b"glTF" + b"\0" * 10)
        (salida / "manifiesto.json").write_text(json.dumps({
            "capas": [
                {"clave": "capa-01", "etiqueta": "Terreno", "archivo": "capa-01.glb", "base": True},
                {"clave": "capa-00", "etiqueta": "Árboles", "archivo": "capa-00.glb", "base": False},
            ],
            "camaras": ["Camara entrada"],
            "cielo": None,
            "texturas_faltantes": ["ladrillo.png"],
        }))


@pytest.fixture
def crear(tmp_path: Path):
    def _crear(conversor=None):
        conversor = conversor or ConversorFalso()
        app = create_app(Ajustes(datos=tmp_path / "datos", frontend=tmp_path / "dist"), ejecutor=conversor, conversion_sincronica=True)
        return TestClient(app), conversor, app.state.ajustes
    return _crear


def zip_con(archivos: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for nombre, datos in archivos.items():
            z.writestr(nombre, datos)
    return buf.getvalue()


def subir(cliente, nombre="Casa Álamo", archivo=("casa.blend", BLEND), texturas=None):
    files = {"archivo": archivo}
    if texturas:
        files["texturas"] = texturas
    return cliente.post("/api/proyectos", data={"nombre": nombre, "descripcion": "Prueba"}, files=files)


def test_slug():
    assert slug_de("Casa Álamo  #2") == "casa-alamo-2"
    assert slug_de("¡¡!!") == "proyecto"


def test_sube_blend_y_texturas_y_queda_listo(crear):
    cliente, conversor, _ = crear()
    r = subir(cliente, texturas=("diseno.zip", zip_con({"diseno_parque/tex/ladrillo.jpg": b"jpg", "diseno_parque/otro.blend": BLEND})))
    assert r.status_code == 202, r.text
    assert r.json()["slug"] == "casa-alamo"

    # El .blend subido es el principal, aunque el zip de texturas traiga otros .blend.
    assert conversor.llamadas[0]["blend"].name == "casa.blend"
    assert "texturas/diseno_parque/tex/ladrillo.jpg" in conversor.llamadas[0]["archivos"]

    d = cliente.get("/api/proyectos/casa-alamo").json()
    assert d["estado"] == "listo"
    assert "Faltan 1 textura(s): ladrillo.png" in d["mensaje"]
    assert d["texturas"]["faltantes"] == [{"archivo": "ladrillo.png", "materiales": []}]
    assert [(c["clave"], c["base"]) for c in d["capas"]] == [("capa-01", True), ("capa-00", False)]
    assert [v["clave"] for v in d["vistas"]] == ["orbita", "cenital", "panoramica", "camara-0"]
    assert d["vistas"][-1] == {"clave": "camara-0", "etiqueta": "Camara entrada", "tipo": "camara_gltf", "datos": {"camara": "Camara entrada"}}
    assert cliente.get(d["capas"][0]["url"]).content.startswith(b"glTF")


def test_sube_zip_con_blend_y_texturas(crear):
    cliente, conversor, ajustes = crear()
    contenido = zip_con({"proyecto/modelo.blend": BLEND, "proyecto/sub/viejo.blend": BLEND, "proyecto/tex/a.png": b"png"})
    r = subir(cliente, archivo=("todo.zip", contenido))
    assert r.status_code == 202, r.text
    assert conversor.llamadas[0]["blend"].name == "modelo.blend"  # el menos anidado
    assert cliente.get("/api/proyectos/casa-alamo").json()["estado"] == "listo"
    assert not (ajustes.subidas / "casa-alamo" / "fuente").exists()  # se limpia lo descomprimido


def test_nombres_repetidos_generan_slug_distinto(crear):
    cliente, _, _ = crear()
    assert subir(cliente).json()["slug"] == "casa-alamo"
    assert subir(cliente).json()["slug"] == "casa-alamo-2"


@pytest.mark.parametrize(
    "archivo, texturas, mensaje",
    [
        (("casa.obj", BLEND), None, "debe ser .blend, .zip, .rar o .7z"),
        (("casa.blend", b"no soy blender"), None, "no parece un .blend"),
        (("casa.zip", b"no soy zip"), None, "no es un .zip"),
        (("casa.zip", zip_con({"a.png": b"x"})), None, "no contiene ningún archivo .blend"),
        (("casa.blend", BLEND), ("tex.exe", b"x"), "deben ir comprimidas en .zip, .rar o .7z"),
    ],
)
def test_rechaza_archivos_invalidos(crear, archivo, texturas, mensaje):
    cliente, conversor, ajustes = crear()
    r = subir(cliente, archivo=archivo, texturas=texturas)
    assert r.status_code == 400
    assert mensaje in r.json()["detail"]
    assert cliente.get("/api/proyectos").json() == []
    assert list(ajustes.subidas.iterdir()) == []
    assert conversor.llamadas == []


def test_nombre_vacio(crear):
    cliente, _, _ = crear()
    assert subir(cliente, nombre="   ").status_code == 400


def test_error_de_conversion_queda_visible(crear):
    cliente, _, _ = crear(ConversorFalso(falla="Blender terminó con error (1). Falta memoria"))
    subir(cliente)
    p = cliente.get("/api/proyectos").json()[0]
    assert p["estado"] == "error"
    assert "Falta memoria" in p["mensaje"]


def test_reconvertir_usa_los_archivos_originales(crear):
    cliente, conversor, _ = crear()
    subir(cliente)
    r = cliente.post("/api/proyectos/casa-alamo/reconvertir")
    assert r.status_code == 202
    assert len(conversor.llamadas) == 2
    assert conversor.llamadas[1]["blend"].name == "casa.blend"
    assert cliente.get("/api/proyectos/casa-alamo").json()["estado"] == "listo"
    assert cliente.post("/api/proyectos/no-existe/reconvertir").status_code == 404


def test_reconvertir_proyecto_sin_originales(tmp_path):
    from sqlmodel import Session
    from app.models import Proyecto
    app = create_app(Ajustes(datos=tmp_path / "d", frontend=tmp_path / "f"), ejecutor=ConversorFalso(), conversion_sincronica=True)
    with Session(app.state.motor) as s:
        s.add(Proyecto(slug="importado", nombre="Importado"))
        s.commit()
    assert TestClient(app).post("/api/proyectos/importado/reconvertir").status_code == 409


def test_eliminar_borra_registro_y_archivos(crear):
    cliente, _, ajustes = crear()
    subir(cliente)
    assert (ajustes.proyectos / "casa-alamo").exists()
    assert cliente.delete("/api/proyectos/casa-alamo").status_code == 204
    assert cliente.get("/api/proyectos").json() == []
    assert not (ajustes.proyectos / "casa-alamo").exists()
    assert not (ajustes.subidas / "casa-alamo").exists()
    assert cliente.delete("/api/proyectos/casa-alamo").status_code == 404


def test_no_elimina_mientras_procesa(tmp_path):
    app = create_app(Ajustes(datos=tmp_path / "d", frontend=tmp_path / "f"), ejecutor=ConversorFalso())
    app.state.cola.encolar = lambda slug: None  # se queda "procesando"
    cliente = TestClient(app)
    subir(cliente)
    assert cliente.get("/api/proyectos").json()[0]["estado"] == "procesando"
    assert cliente.delete("/api/proyectos/casa-alamo").status_code == 409


def test_reanuda_conversiones_pendientes_al_arrancar(tmp_path):
    ajustes = Ajustes(datos=tmp_path / "d", frontend=tmp_path / "f")
    app = create_app(ajustes, ejecutor=ConversorFalso())
    app.state.cola.encolar = lambda slug: None
    subir(TestClient(app))  # servidor "se apaga" a mitad de conversión
    conversor = ConversorFalso()
    with TestClient(create_app(ajustes, ejecutor=conversor, conversion_sincronica=True)) as cliente:
        assert cliente.get("/api/proyectos").json()[0]["estado"] == "listo"
    assert len(conversor.llamadas) == 1


def test_zip_con_rutas_peligrosas(tmp_path):
    malo = tmp_path / "malo.zip"
    malo.write_bytes(zip_con({"../../fuera.txt": b"x"}))
    destino = tmp_path / "dest"
    try:
        extraer_zip(malo, destino)
    except ErrorConversion:
        pass
    assert not (tmp_path / "fuera.txt").exists() and not (tmp_path.parent / "fuera.txt").exists()


def test_elegir_blend(tmp_path):
    (tmp_path / "a" / "b").mkdir(parents=True)
    (tmp_path / "a" / "grande.blend").write_bytes(b"x" * 50)
    (tmp_path / "a" / "chico.blend").write_bytes(b"x" * 5)
    (tmp_path / "a" / "b" / "enorme.blend").write_bytes(b"x" * 500)
    assert elegir_blend(tmp_path).name == "grande.blend"
    with pytest.raises(ErrorConversion):
        elegir_blend(tmp_path / "nada")


def test_subida_por_partes_blend(crear):
    cliente, conversor, ajustes = crear()
    contenido = b"BLENDER-v305" + b"A" * 500
    r = cliente.post(
        "/api/subidas",
        json={
            "nombre": "Casa Por Partes",
            "descripcion": "Prueba",
            "archivo_nombre": "casa.blend",
            "archivo_tamano": len(contenido),
        },
    )
    assert r.status_code == 201
    subida_id = r.json()["id"]
    mitad = len(contenido) // 2
    for idx, trozo in enumerate((contenido[:mitad], contenido[mitad:])):
        rb = cliente.post(
            f"/api/subidas/{subida_id}/bloque",
            data={"tipo": "archivo", "indice": str(idx)},
            files={"datos": (f"archivo-{idx}.part", trozo, "application/octet-stream")},
        )
        assert rb.status_code == 200
    rf = cliente.post(f"/api/subidas/{subida_id}/finalizar")
    assert rf.status_code == 202
    assert rf.json()["slug"] == "casa-por-partes"
    assert rf.json()["estado"] == "procesando"
    assert cliente.get("/api/proyectos/casa-por-partes").json()["estado"] == "listo"
    assert (ajustes.subidas / "casa-por-partes" / "principal" / "casa.blend").read_bytes() == contenido
    assert not (ajustes.subidas / f".tmp-{subida_id}").exists()
    assert len(conversor.llamadas) == 1


def test_subida_por_partes_cancelar_limpia_temporal(crear):
    cliente, _, ajustes = crear()
    r = cliente.post(
        "/api/subidas",
        json={
            "nombre": "Cancelado",
            "archivo_nombre": "casa.blend",
            "archivo_tamano": 100,
        },
    )
    subida_id = r.json()["id"]
    assert (ajustes.subidas / f".tmp-{subida_id}").is_dir()
    assert cliente.delete(f"/api/subidas/{subida_id}").status_code == 204
    assert not (ajustes.subidas / f".tmp-{subida_id}").exists()
    assert cliente.post("/api/subidas/id-invalido/finalizar").status_code == 400
