import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Ajustes
from app.conversion import ColaConversion
from app.main import create_app
from tests.test_subidas import BLEND, ConversorFalso, subir, zip_con

TOKEN = "token-de-prueba"


class ConversorConLuces(ConversorFalso):
    """Manifiesto nuevo: estado de texturas detallado y luces importadas de Blender."""

    def __call__(self, blend, salida, busqueda, al_progreso, log):
        super().__call__(blend, salida, busqueda, al_progreso, log)
        self.busqueda = busqueda
        m = json.loads((salida / "manifiesto.json").read_text())
        m.pop("texturas_faltantes")
        extra = busqueda[0] if busqueda[0].name == "texturas_extra" else None
        tiene = {p.name for p in extra.rglob("*")} if extra else set()
        m["texturas"] = {
            "total": 3,
            "reenlazadas": 1,
            "faltantes": [{"archivo": a, "materiales": ["Muro"]} for a in ("ladrillo.png", "pasto.jpg") if a not in tiene],
        }
        m["luces"] = [{"id": "blender:Farol", "nombre": "Farol", "posicion": [1, 2, 3], "color": "#ffcc88",
                       "intensidad": 50, "alcance": 10, "canal": None, "origen": "blender"}]
        (salida / "manifiesto.json").write_text(json.dumps(m))


@pytest.fixture
def cliente(tmp_path: Path):
    conversor = ConversorConLuces()
    app = create_app(Ajustes(datos=tmp_path / "datos", frontend=tmp_path / "dist"), ejecutor=conversor,
                     conversion_sincronica=True, token_maqueta=TOKEN)
    c = TestClient(app)
    assert subir(c).status_code == 202
    return c, conversor, app.state.ajustes


def test_detalle_informa_texturas_faltantes_y_luces(cliente):
    c, _, _ = cliente
    d = c.get("/api/proyectos/casa-alamo").json()
    assert [f["archivo"] for f in d["texturas"]["faltantes"]] == ["ladrillo.png", "pasto.jpg"]
    assert d["texturas"]["faltantes"][0]["materiales"] == ["Muro"]
    assert d["luces"][0]["id"] == "blender:Farol"
    assert d["puede_reconvertir"] is True


def test_subir_texturas_despues_y_reconvertir(cliente):
    c, conversor, ajustes = cliente
    r = c.post("/api/proyectos/casa-alamo/texturas", files=[
        ("archivos", ("ladrillo.png", b"png")),
        ("archivos", ("extra.zip", zip_con({"tex/pasto.jpg": b"jpg"}))),
    ])
    assert r.status_code == 200, r.text
    assert sorted(r.json()["resueltas"]) == ["ladrillo.png", "pasto.jpg"]
    assert r.json()["siguen_faltando"] == []
    assert (ajustes.subidas / "casa-alamo" / "texturas_extra" / "ladrillo.png").is_file()

    assert c.post("/api/proyectos/casa-alamo/reconvertir").status_code == 202
    assert conversor.busqueda[0].name == "texturas_extra"  # se busca primero en lo agregado
    d = c.get("/api/proyectos/casa-alamo").json()
    assert d["texturas"]["faltantes"] == []
    assert "Faltan" not in d["mensaje"]


@pytest.mark.parametrize("nombre", ["virus.exe", "script.py", "modelo.blend"])
def test_texturas_rechaza_formatos(cliente, nombre):
    c, _, _ = cliente
    r = c.post("/api/proyectos/casa-alamo/texturas", files=[("archivos", (nombre, b"x"))])
    assert r.status_code == 400


def test_texturas_zip_peligroso(cliente):
    c, _, _ = cliente
    r = c.post("/api/proyectos/casa-alamo/texturas", files=[("archivos", ("malo.zip", zip_con({"../../fuera.png": b"x"})))])
    assert r.status_code == 400


def test_guardar_luces_y_conservarlas_al_reconvertir(cliente):
    c, _, _ = cliente
    luces = [
        {"id": "l1", "nombre": "Farol entrada", "posicion": [0, 3, 0], "color": "#FFAA00", "intensidad": 70, "alcance": 8, "canal": 2},
        {"id": "l2", "posicion": [5, 3, 1]},
    ]
    r = c.put("/api/proyectos/casa-alamo/luces", json=luces)
    assert r.status_code == 200, r.text
    assert r.json()[0]["color"] == "#ffaa00"
    assert c.post("/api/proyectos/casa-alamo/reconvertir").status_code == 202
    ids = [luz["id"] for luz in c.get("/api/proyectos/casa-alamo").json()["luces"]]
    assert ids == ["l1", "l2", "blender:Farol"]  # las del usuario se conservan y las de Blender se renuevan


@pytest.mark.parametrize("luz", [
    {"id": "x", "posicion": [0, 0]},
    {"id": "x", "posicion": [0, 0, 0], "color": "rojo"},
    {"id": "x", "posicion": [0, 0, 0], "canal": 99},
    {"id": "x", "posicion": [0, 0, 0], "intensidad": 500},
])
def test_luces_invalidas(cliente, luz):
    c, _, _ = cliente
    assert c.put("/api/proyectos/casa-alamo/luces", json=[luz]).status_code == 422


def test_luces_ids_repetidos(cliente):
    c, _, _ = cliente
    r = c.put("/api/proyectos/casa-alamo/luces", json=[{"id": "a", "posicion": [0, 0, 0]}] * 2)
    assert r.status_code == 400


def test_maqueta_desconectada_no_rompe_nada(cliente):
    c, _, _ = cliente
    e = c.get("/api/maqueta").json()
    assert e["conectada"] is False and e["dispositivo"] is None
    # La página puede informar el estado aunque no haya ESP32.
    r = c.post("/api/maqueta/estado", json={"noche": True, "canales": [{"canal": 0, "brillo": 80}]})
    assert r.status_code == 200 and r.json()["conectada"] is False


def test_esp32_requiere_token(cliente):
    c, _, _ = cliente
    assert c.get("/api/maqueta/dispositivo").status_code == 401
    assert c.get("/api/maqueta/dispositivo", headers={"X-Maqueta-Token": "otro"}).status_code == 401


def test_esp32_recibe_estado_y_queda_conectada(cliente):
    c, _, _ = cliente
    c.post("/api/maqueta/estado", json={"noche": True, "canales": [{"canal": 0, "brillo": 80}, {"canal": 2, "brillo": 30},
                                                                   {"canal": 2, "brillo": 60}]})
    r = c.get("/api/maqueta/dispositivo?firmware=1.0&canales=4&rssi=-60", headers={"X-Maqueta-Token": TOKEN})
    assert r.status_code == 200
    assert r.json() == {"noche": True, "canales": [80, 0, 60, 0], "intervalo_ms": 2000}
    e = c.get("/api/maqueta").json()
    assert e["conectada"] is True
    assert e["dispositivo"]["firmware"] == "1.0" and e["dispositivo"]["canales"] == 4


def test_esp32_informa_sus_pines(cliente):
    c, _, _ = cliente
    c.get("/api/maqueta/dispositivo?canales=3&pines=25,26,27", headers={"X-Maqueta-Token": TOKEN})
    assert c.get("/api/maqueta").json()["dispositivo"]["pines"] == [25, 26, 27]
    c.get("/api/maqueta/dispositivo?canales=3&pines=25,abc", headers={"X-Maqueta-Token": TOKEN})
    assert c.get("/api/maqueta").json()["dispositivo"]["pines"] is None  # basura: se ignora
    c.get("/api/maqueta/dispositivo?canales=1&pines=99", headers={"X-Maqueta-Token": TOKEN})
    assert c.get("/api/maqueta").json()["dispositivo"]["pines"] is None  # fuera de rango


def test_esp32_se_desconecta_si_deja_de_consultar(cliente, monkeypatch):
    c, _, _ = cliente
    c.get("/api/maqueta/dispositivo", headers={"X-Maqueta-Token": TOKEN})
    import app.maqueta as m
    real = m.time.time
    monkeypatch.setattr(m.time, "time", lambda: real() + 60)
    assert c.get("/api/maqueta").json()["conectada"] is False


def test_token_se_genera_y_persiste(tmp_path):
    ajustes = Ajustes(datos=tmp_path / "d", frontend=tmp_path / "dist")
    a = create_app(ajustes, ejecutor=ConversorFalso(), conversion_sincronica=True)
    token = a.state.maqueta.token
    assert len(token) >= 20
    b = create_app(ajustes, ejecutor=ConversorFalso(), conversion_sincronica=True)
    assert b.state.maqueta.token == token


def test_optimizador_se_aplica_a_cada_capa(tmp_path):
    vistos = []
    ajustes = Ajustes(datos=tmp_path / "d", frontend=tmp_path / "dist")

    def optimizar(glb: Path, log: Path):
        vistos.append(glb.name)
        glb.write_bytes(b"glTF" + b"\0" * 4)

    app = create_app(ajustes, ejecutor=ConversorFalso(), conversion_sincronica=True)
    app.state.cola.optimizador = optimizar
    c = TestClient(app)
    assert subir(c).status_code == 202
    assert sorted(vistos) == ["capa-00.glb", "capa-01.glb"]
    d = c.get("/api/proyectos/casa-alamo").json()
    assert all(capa["bytes"] == 8 for capa in d["capas"])  # los bytes registrados son los optimizados
