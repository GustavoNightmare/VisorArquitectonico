from datetime import datetime, timezone
from typing import Any

from sqlmodel import JSON, Column, Field, Relationship, SQLModel


def ahora() -> datetime:
    return datetime.now(timezone.utc)


class Proyecto(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    slug: str = Field(index=True, unique=True, regex=r"^[a-z0-9][a-z0-9-]*$")
    nombre: str
    descripcion: str = ""
    hora_inicial: float = 15.5
    cielo: str | None = None  # archivo HDR dentro de la carpeta del proyecto
    estado: str = "listo"  # procesando | listo | error
    mensaje: str = ""
    creado: datetime = Field(default_factory=ahora)
    # Estado de las texturas de la última conversión:
    # {"total": int, "reenlazadas": int, "faltantes": [{"archivo": str, "materiales": [str]}]}
    texturas: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON))
    # Luces artificiales para el modo noche (ver LuzPublica en main.py). Las de origen "blender"
    # se regeneran en cada conversión; las de origen "usuario" se conservan.
    luces: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(JSON))

    capas: list["Capa"] = Relationship(
        back_populates="proyecto",
        sa_relationship_kwargs={"order_by": "Capa.orden", "cascade": "all, delete-orphan"},
    )
    vistas: list["Vista"] = Relationship(
        back_populates="proyecto",
        sa_relationship_kwargs={"order_by": "Vista.orden", "cascade": "all, delete-orphan"},
    )


class Capa(SQLModel, table=True):
    """Un archivo GLB del proyecto. La capa base se muestra primero; el resto se agrega después."""

    id: int | None = Field(default=None, primary_key=True)
    proyecto_id: int = Field(foreign_key="proyecto.id", index=True)
    clave: str
    etiqueta: str
    archivo: str
    orden: int = 0
    base: bool = False
    bytes: int = 0

    proyecto: Proyecto | None = Relationship(back_populates="capas")


class Vista(SQLModel, table=True):
    """Encuadre de cámara.

    tipo = "direccion": datos {"direccion": [x, y, z], "cenital": bool}, encuadra todo el modelo.
    tipo = "fija": datos {"posicion": [x, y, z], "objetivo": [x, y, z]} en coordenadas del GLB.
    tipo = "camara_gltf": datos {"camara": nombre}, usa una cámara exportada desde Blender.
    """

    id: int | None = Field(default=None, primary_key=True)
    proyecto_id: int = Field(foreign_key="proyecto.id", index=True)
    clave: str
    etiqueta: str
    tipo: str
    orden: int = 0
    datos: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON))

    proyecto: Proyecto | None = Relationship(back_populates="vistas")
