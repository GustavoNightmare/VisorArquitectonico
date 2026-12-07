import os
from dataclasses import dataclass
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]


@dataclass(frozen=True)
class Ajustes:
    """Rutas de trabajo. Se pueden cambiar con VISOR_DATOS y VISOR_FRONTEND."""

    datos: Path
    frontend: Path
    blender: Path = Path("E:/Blender/blender.exe")

    @property
    def base_datos(self) -> Path:
        return self.datos / "visor.db"

    @property
    def proyectos(self) -> Path:
        return self.datos / "proyectos"

    @property
    def subidas(self) -> Path:
        return self.datos / "subidas"

    @property
    def maqueta(self) -> Path:
        """Configuración de la maqueta física (token de la ESP32)."""
        return self.datos / "maqueta.json"

    @classmethod
    def desde_entorno(cls) -> "Ajustes":
        return cls(
            datos=Path(os.environ.get("VISOR_DATOS", RAIZ / "datos")),
            frontend=Path(os.environ.get("VISOR_FRONTEND", RAIZ / "frontend" / "dist")),
            blender=Path(os.environ.get("VISOR_BLENDER", "E:/Blender/blender.exe")),
        )
