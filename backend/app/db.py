from sqlalchemy import Engine, inspect, text
from sqlmodel import SQLModel, create_engine

from .config import Ajustes
from . import models  # noqa: F401  (registra las tablas)

# Columnas agregadas después de la primera versión: (tabla, columna, definición SQL).
MIGRACIONES = [
    ("proyecto", "estado", "VARCHAR NOT NULL DEFAULT 'listo'"),
    ("proyecto", "mensaje", "VARCHAR NOT NULL DEFAULT ''"),
    ("proyecto", "texturas", "JSON NOT NULL DEFAULT '{}'"),
    ("proyecto", "luces", "JSON NOT NULL DEFAULT '[]'"),
]


def crear_motor(ajustes: Ajustes) -> Engine:
    for carpeta in (ajustes.datos, ajustes.proyectos, ajustes.subidas):
        carpeta.mkdir(parents=True, exist_ok=True)
    motor = create_engine(
        f"sqlite:///{ajustes.base_datos.as_posix()}",
        connect_args={"check_same_thread": False},
    )
    SQLModel.metadata.create_all(motor)
    with motor.begin() as conn:
        existentes = {t: {c["name"] for c in inspect(conn).get_columns(t)} for t in {m[0] for m in MIGRACIONES}}
        for tabla, columna, definicion in MIGRACIONES:
            if columna not in existentes[tabla]:
                conn.execute(text(f"ALTER TABLE {tabla} ADD COLUMN {columna} {definicion}"))
    return motor
