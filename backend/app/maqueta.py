"""Enlace con la maqueta física (ESP32 que enciende los faroles LED).

La ESP32 no necesita recibir conexiones: ella consulta al servidor cada pocos segundos
(GET /api/maqueta/dispositivo con su token) y recibe el brillo de cada canal. Así funciona
detrás de CGNAT, por Wi-Fi local o por la URL pública, y si la ESP32 se apaga la página
simplemente la muestra como desconectada.

La página informa el estado deseado (POST /api/maqueta/estado) y consulta si la maqueta está
conectada (GET /api/maqueta). Todo vive en memoria salvo el token, que se guarda en
datos/maqueta.json la primera vez que arranca el servidor.
"""

import hmac
import json
import secrets
import threading
import time
from pathlib import Path

from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

CANALES_MAX = 16
SEGUNDOS_CONECTADA = 10.0  # si la ESP32 no consulta en este tiempo, se considera desconectada


class CanalBrillo(BaseModel):
    canal: int = Field(ge=0, lt=CANALES_MAX)
    brillo: int = Field(ge=0, le=100)


class EstadoDeseado(BaseModel):
    noche: bool
    canales: list[CanalBrillo] = Field(default_factory=list, max_length=CANALES_MAX)
    proyecto: str | None = Field(default=None, max_length=80)


class Maqueta:
    def __init__(self, archivo: Path, token: str | None = None):
        self.archivo = archivo
        self.token = token or self._cargar_token()
        self._lock = threading.Lock()
        self.noche = False
        self.brillos = [0] * CANALES_MAX
        self.proyecto: str | None = None
        self.actualizado = 0.0
        self.ultima_vez = 0.0
        self.dispositivo: dict = {}

    def _cargar_token(self) -> str:
        datos = {}
        if self.archivo.is_file():
            try:
                datos = json.loads(self.archivo.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                datos = {}
        if not datos.get("token"):
            datos["token"] = secrets.token_urlsafe(18)
            self.archivo.parent.mkdir(parents=True, exist_ok=True)
            self.archivo.write_text(json.dumps(datos, indent=2), encoding="utf-8")
            self.archivo.chmod(0o600)
        return datos["token"]

    def fijar(self, estado: EstadoDeseado) -> None:
        with self._lock:
            self.noche = estado.noche
            self.brillos = [0] * CANALES_MAX
            for c in estado.canales:
                self.brillos[c.canal] = max(self.brillos[c.canal], c.brillo)
            self.proyecto = estado.proyecto
            self.actualizado = time.time()

    def latido(self, ip: str | None, firmware: str, canales: int, rssi: int | None, pines: list[int] | None = None) -> dict:
        with self._lock:
            self.ultima_vez = time.time()
            self.dispositivo = {"ip": ip, "firmware": firmware[:40], "canales": canales, "rssi": rssi, "pines": pines}
            n = max(1, min(CANALES_MAX, canales))
            return {"noche": self.noche, "canales": self.brillos[:n], "intervalo_ms": 2000}

    def resumen(self) -> dict:
        with self._lock:
            hace = time.time() - self.ultima_vez if self.ultima_vez else None
            return {
                "conectada": hace is not None and hace <= SEGUNDOS_CONECTADA,
                "segundos_desde_contacto": round(hace, 1) if hace is not None else None,
                "dispositivo": self.dispositivo or None,
                "noche": self.noche,
                "canales": self.brillos[: max(1, self.dispositivo.get("canales", 8))] if self.dispositivo else self.brillos[:8],
                "proyecto": self.proyecto,
            }


def crear_router(maqueta: Maqueta) -> APIRouter:
    r = APIRouter(prefix="/api/maqueta", tags=["maqueta"])

    @r.get("")
    def estado():
        return maqueta.resumen()

    @r.post("/estado")
    def fijar_estado(estado: EstadoDeseado):
        maqueta.fijar(estado)
        return maqueta.resumen()

    @r.get("/dispositivo")
    def dispositivo(
        request: Request,
        x_maqueta_token: str = Header(default=""),
        firmware: str = Query(default="?", max_length=40),
        canales: int = Query(default=8, ge=1, le=CANALES_MAX),
        rssi: int | None = Query(default=None, ge=-150, le=0),
        pines: str | None = Query(default=None, max_length=120, description="GPIO de cada canal, p. ej. 25,26,27"),
    ):
        if not hmac.compare_digest(x_maqueta_token.encode(), maqueta.token.encode()):
            raise HTTPException(401, "Token de la maqueta inválido")
        ip = request.headers.get("x-forwarded-for", request.client.host if request.client else None)
        lista = None
        if pines:
            try:
                lista = [int(x) for x in pines.split(",") if x.strip()][:CANALES_MAX]
            except ValueError:
                lista = None
            if lista is not None and not all(0 <= x <= 48 for x in lista):
                lista = None
        return maqueta.latido(ip.split(",")[0].strip() if ip else None, firmware, canales, rssi, lista)

    return r
