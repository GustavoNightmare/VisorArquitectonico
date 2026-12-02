"""Cola de conversión: un hilo procesa las subidas una por una con Blender en segundo plano."""

import json
import queue
import shutil
import subprocess
import threading
import time
import zipfile
from collections.abc import Callable
from pathlib import Path

from sqlalchemy import Engine
from sqlmodel import Session, select

from .config import Ajustes
from .models import Capa, Proyecto, Vista

SCRIPT = Path(__file__).resolve().parents[1] / "conversion" / "convertir_web.py"
VISTAS_BASE = [
    ("orbita", "Órbita", "direccion", {"direccion": [1, 0.9, 1.25]}),
    ("cenital", "Cenital", "direccion", {"direccion": [0, 1, 0.001], "cenital": True}),
    ("panoramica", "Panorámica", "direccion", {"direccion": [-1.05, 0.43, 1.25]}),
]
LIMITE_SEGUNDOS = 3 * 3600

# (blend, salida, carpetas_busqueda, al_progreso, log) -> None. Debe dejar manifiesto.json en salida.
Ejecutor = Callable[[Path, Path, list[Path], Callable[[str], None], Path], None]


class ErrorConversion(Exception):
    pass


def extraer_zip(zip_path: Path, destino: Path) -> None:
    destino.mkdir(parents=True, exist_ok=True)
    raiz = destino.resolve()
    with zipfile.ZipFile(zip_path) as z:
        for info in z.infolist():
            final = (destino / info.filename).resolve()
            if not final.is_relative_to(raiz):
                raise ErrorConversion(f"Ruta no permitida dentro del zip: {info.filename}")
        z.extractall(destino)


def elegir_blend(carpeta: Path) -> Path:
    """El .blend menos anidado y, entre esos, el más grande (ignora copias .blend1)."""
    candidatos = [p for p in carpeta.rglob("*.blend") if p.is_file() and "__MACOSX" not in p.parts]
    if not candidatos:
        raise ErrorConversion("No se encontró ningún archivo .blend")
    return min(candidatos, key=lambda p: (len(p.relative_to(carpeta).parts), -p.stat().st_size))


def ejecutar_blender(ajustes: Ajustes) -> Ejecutor:
    def ejecutar(blend, salida, busqueda, al_progreso, log_path):
        if not Path(ajustes.blender).is_file():
            raise ErrorConversion(f"No se encontró Blender en {ajustes.blender} (configura VISOR_BLENDER)")
        cmd = [
            str(ajustes.blender), "--background", "--factory-startup", "--disable-autoexec",
            str(blend), "--python-exit-code", "1", "--python", str(SCRIPT), "--", str(salida), *map(str, busqueda),
        ]
        ultimas: list[str] = []
        with open(log_path, "w", encoding="utf-8") as log, subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ) as proc:
            vigilante = threading.Timer(LIMITE_SEGUNDOS, proc.kill)
            vigilante.start()
            try:
                for linea in proc.stdout:  # type: ignore[union-attr]
                    log.write(linea)
                    log.flush()
                    ultimas = (ultimas + [linea.rstrip()])[-25:]
                    if linea.startswith("VISOR PROGRESO"):
                        al_progreso("Exportando capa " + linea.split("PROGRESO", 1)[1].strip())
                    elif linea.startswith("VISOR TEXTURAS"):
                        al_progreso("Texturas: " + linea.split("TEXTURAS", 1)[1].strip())
            finally:
                vigilante.cancel()
            codigo = proc.wait()
        if codigo != 0 or not (salida / "manifiesto.json").is_file():
            detalle = next((l for l in reversed(ultimas) if "Error" in l or "error" in l or "SystemExit" in l), ultimas[-1] if ultimas else "")
            raise ErrorConversion(f"Blender terminó con error ({codigo}). {detalle}".strip())

    return ejecutar


class ColaConversion:
    def __init__(self, ajustes: Ajustes, motor: Engine, ejecutor: Ejecutor | None = None, sincronica: bool = False):
        self.ajustes = ajustes
        self.motor = motor
        self.ejecutor = ejecutor or ejecutar_blender(ajustes)
        self.sincronica = sincronica
        self.cola: queue.Queue[str] = queue.Queue()
        self._hilo: threading.Thread | None = None

    def iniciar(self) -> None:
        """Reanuda conversiones interrumpidas por un reinicio del servidor."""
        with Session(self.motor) as s:
            for p in s.exec(select(Proyecto).where(Proyecto.estado == "procesando")).all():
                self.encolar(p.slug)

    def encolar(self, slug: str) -> None:
        if self.sincronica:
            self.procesar(slug)
            return
        self.cola.put(slug)
        if not self._hilo or not self._hilo.is_alive():
            self._hilo = threading.Thread(target=self._bucle, name="conversion", daemon=True)
            self._hilo.start()

    def _bucle(self) -> None:
        while True:
            slug = self.cola.get()
            try:
                self.procesar(slug)
            finally:
                self.cola.task_done()

    def _actualizar(self, slug: str, **campos) -> None:
        with Session(self.motor) as s:
            p = s.exec(select(Proyecto).where(Proyecto.slug == slug)).first()
            if p:
                for k, v in campos.items():
                    setattr(p, k, v)
                s.add(p)
                s.commit()

    def procesar(self, slug: str) -> None:
        subida = self.ajustes.subidas / slug
        salida = self.ajustes.proyectos / slug
        inicio = time.time()
        try:
            fuente = subida / "fuente"
            if fuente.exists():
                shutil.rmtree(fuente)
            fuente.mkdir(parents=True)
            # Archivos de la subida: principal/<nombre>.blend  o  principal.zip, y opcionalmente texturas.zip
            for nombre in ("principal", "texturas"):
                if (subida / f"{nombre}.zip").is_file():
                    self._actualizar(slug, mensaje="Descomprimiendo…")
                    extraer_zip(subida / f"{nombre}.zip", fuente / nombre)
            directos = sorted((subida / "principal").glob("*.blend")) if (subida / "principal").is_dir() else []
            blend = directos[0] if directos else elegir_blend(fuente / "principal")
            busqueda = [fuente]
            if salida.exists():
                shutil.rmtree(salida)
            salida.mkdir(parents=True)
            self._actualizar(slug, mensaje=f"Abriendo {blend.name} en Blender…")
            self.ejecutor(blend, salida, busqueda, lambda m: self._actualizar(slug, mensaje=m), subida / "conversion.log")
            self._registrar(slug, salida, blend.name, time.time() - inicio)
        except Exception as error:  # noqa: BLE001
            self._actualizar(slug, estado="error", mensaje=str(error)[:500] or error.__class__.__name__)
        finally:
            shutil.rmtree(subida / "fuente", ignore_errors=True)

    def _registrar(self, slug: str, salida: Path, blend: str, segundos: float) -> None:
        m = json.loads((salida / "manifiesto.json").read_text(encoding="utf-8"))
        if not m.get("capas"):
            raise ErrorConversion("Blender no exportó ninguna capa")
        with Session(self.motor) as s:
            p = s.exec(select(Proyecto).where(Proyecto.slug == slug)).one()
            p.capas = [
                Capa(clave=c["clave"], etiqueta=c["etiqueta"], archivo=c["archivo"], orden=i, base=c["base"],
                     bytes=(salida / c["archivo"]).stat().st_size)
                for i, c in enumerate(m["capas"])
            ]
            vistas = [Vista(clave=k, etiqueta=e, tipo=t, orden=i, datos=d) for i, (k, e, t, d) in enumerate(VISTAS_BASE)]
            for j, nombre in enumerate(m.get("camaras", [])):
                vistas.append(Vista(clave=f"camara-{j}", etiqueta=nombre, tipo="camara_gltf", orden=len(vistas), datos={"camara": nombre}))
            p.vistas = vistas
            p.cielo = m.get("cielo")
            faltan = m.get("texturas_faltantes", [])
            p.mensaje = f"Convertido desde {blend} en {f'{segundos / 60:.1f} min' if segundos >= 60 else f'{segundos:.0f} s'}."
            if faltan:
                p.mensaje += f" Faltaron {len(faltan)} textura(s): {', '.join(faltan[:5])}{'…' if len(faltan) > 5 else ''}"
            p.estado = "listo"
            s.add(p)
            s.commit()
