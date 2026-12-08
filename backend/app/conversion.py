"""Cola de conversión: un hilo procesa las subidas una por una con Blender en segundo plano."""

import json
import os
import queue
import shutil
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path

from sqlalchemy import Engine
from sqlmodel import Session, select

from . import comprimidos, comprimir
from .config import Ajustes
from .models import Capa, Proyecto, Vista

SCRIPT = Path(__file__).resolve().parents[1] / "conversion" / "convertir_web.py"
OPTIMIZADOR = Path(__file__).resolve().parents[1] / "conversion" / "optimizar" / "optimizar.mjs"
ALIGERADOR = Path(__file__).resolve().parents[1] / "conversion" / "optimizar" / "aligerar.mjs"
# Prefijo de los trabajos de la cola que solo generan la versión liviana (sin volver a abrir Blender).
TRABAJO_LIVIANA = "liviana:"
# Carpeta (dentro de subidas/<slug>/) con texturas agregadas después de la subida original.
TEXTURAS_EXTRA = "texturas_extra"
VISTAS_BASE = [
    ("orbita", "Órbita", "direccion", {"direccion": [1, 0.9, 1.25]}),
    ("cenital", "Cenital", "direccion", {"direccion": [0, 1, 0.001], "cenital": True}),
    ("panoramica", "Panorámica", "direccion", {"direccion": [-1.05, 0.43, 1.25]}),
]
LIMITE_SEGUNDOS = 6 * 3600
LIMITE_OPTIMIZAR = 30 * 60  # por capa
LIMITE_ALIGERAR = 60 * 60  # todo el proyecto

# (blend, salida, carpetas_busqueda, al_progreso, log) -> None. Debe dejar manifiesto.json en salida.
Ejecutor = Callable[[Path, Path, list[Path], Callable[[str], None], Path], None]
# (glb, al_progreso_texto, log) -> None. Reemplaza el GLB por su versión optimizada (o lo deja igual).
Optimizador = Callable[[Path, Path], None]
# (glbs completos, log) -> None. Crea al lado de cada uno su versión liviana (ver nombre_liviana).
Aligerador = Callable[[list[Path], Path], None]


# Versiones aligeradas que se generan de cada proyecto (ver aligerar.mjs), de más a menos simple.
NIVELES = ("liviana", "media")


def nombre_liviana(archivo: str, nivel: str = "liviana") -> str:
    """capa-00.glb -> capa-00.liviana.glb / capa-00.media.glb (versiones para celulares)."""
    base = archivo[:-4] if archivo.lower().endswith(".glb") else archivo
    return f"{base}.{nivel}.glb"


class ErrorConversion(Exception):
    pass


def extraer_zip(zip_path: Path, destino: Path) -> None:
    """Extrae un .zip, .rar o .7z revisando que nada quede fuera de `destino`."""
    try:
        comprimidos.extraer(zip_path, destino)
    except comprimidos.ErrorComprimido as e:
        raise ErrorConversion(str(e)) from e


def comprimido_de(carpeta: Path, nombre: str) -> Path | None:
    """subidas/<slug>/<nombre>.zip|.rar|.7z si existe."""
    return next((carpeta / f"{nombre}{ext}" for ext in comprimidos.EXTENSIONES if (carpeta / f"{nombre}{ext}").is_file()), None)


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
                    elif linea.startswith("VISOR PROXIES"):
                        al_progreso("Preparando geometría de render…")
                    elif linea.startswith("VISOR HORNEANDO"):
                        al_progreso("Horneando colores de Blender " + linea.split("HORNEANDO", 1)[1].strip())
                    elif linea.startswith("VISOR TEXTURAS"):
                        al_progreso("Texturas: " + linea.split("TEXTURAS", 1)[1].strip())
            finally:
                vigilante.cancel()
            codigo = proc.wait()
        if codigo != 0 or not (salida / "manifiesto.json").is_file():
            detalle = next((l for l in reversed(ultimas) if "Error" in l or "error" in l or "SystemExit" in l), ultimas[-1] if ultimas else "")
            raise ErrorConversion(f"Blender terminó con error ({codigo}). {detalle}".strip())

    return ejecutar


def optimizar_con_node(glb: Path, log_path: Path) -> None:
    """Comprime un GLB para la web (Meshopt + texturas WebP, ver optimizar.mjs).

    Si node o el script no están disponibles, o el resultado no es más liviano, se deja el original.
    """
    node = shutil.which("node")
    if not node or not OPTIMIZADOR.is_file() or not (OPTIMIZADOR.parent / "node_modules").is_dir():
        return
    tmp = glb.with_suffix(".opt.glb")
    tam_max = os.environ.get("VISOR_TEXTURA_MAX", "2048")
    with open(log_path, "a", encoding="utf-8") as log:
        log.write(f"OPTIMIZAR {glb.name}\n")
        log.flush()
        try:
            res = subprocess.run(
                [node, str(OPTIMIZADOR), str(glb), str(tmp), tam_max],
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=LIMITE_OPTIMIZAR,
            )
            log.write(res.stdout[-4000:])
            if res.returncode == 0 and tmp.is_file() and 0 < tmp.stat().st_size < glb.stat().st_size:
                tmp.replace(glb)
        except (subprocess.TimeoutExpired, OSError) as e:
            log.write(f"OPTIMIZAR falló: {e}\n")
        finally:
            tmp.unlink(missing_ok=True)


def aligerar_con_node(glbs: list[Path], log_path: Path) -> None:
    """Versiones liviana y media del proyecto completo (ver aligerar.mjs).

    Cada nivel es todo o nada: si algo falla, de ese nivel no queda ninguna capa (el visor usa otra).
    """
    node = shutil.which("node")
    if not glbs or not node or not ALIGERADOR.is_file() or not (ALIGERADOR.parent / "node_modules").is_dir():
        return
    for nivel in NIVELES:
        temporales = [g.with_name(f".tmp-{nombre_liviana(g.name, nivel)}") for g in glbs]
        args = [str(x) for par in zip(glbs, temporales) for x in par]
        with open(log_path, "a", encoding="utf-8") as log:
            log.write(f"ALIGERAR {nivel} {len(glbs)} capas\n")
            log.flush()
            try:
                res = subprocess.run(
                    [node, "--max-old-space-size=6000", str(ALIGERADOR), "--nivel", nivel, *args],
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=LIMITE_ALIGERAR,
                )
                log.write(res.stdout[-6000:])
                if res.returncode == 0 and all(t.is_file() and t.stat().st_size > 0 for t in temporales):
                    for g, t in zip(glbs, temporales):
                        t.replace(g.with_name(nombre_liviana(g.name, nivel)))
            except (subprocess.TimeoutExpired, OSError) as e:
                log.write(f"ALIGERAR {nivel} falló: {e}\n")
            finally:
                for t in temporales:
                    t.unlink(missing_ok=True)


class ColaConversion:
    def __init__(
        self,
        ajustes: Ajustes,
        motor: Engine,
        ejecutor: Ejecutor | None = None,
        sincronica: bool = False,
        optimizador: Optimizador | None = None,
        aligerador: Aligerador | None = None,
    ):
        self.ajustes = ajustes
        self.motor = motor
        # Con Blender real se optimiza con node; con ejecutores de prueba, solo si se pasa uno.
        self.optimizador = optimizador or (None if ejecutor else optimizar_con_node)
        self.aligerador = aligerador or (None if ejecutor else aligerar_con_node)
        self.ejecutor = ejecutor or ejecutar_blender(ajustes)
        self.sincronica = sincronica
        self.cola: queue.Queue[str] = queue.Queue()
        self._hilo: threading.Thread | None = None

    def iniciar(self) -> None:
        """Reanuda conversiones interrumpidas por un reinicio del servidor."""
        with Session(self.motor) as s:
            # VISOR_NO_REANUDAR=1: copia de prueba que comparte datos con el servidor principal;
            # las conversiones pendientes las retoma solo el principal.
            if not os.environ.get("VISOR_NO_REANUDAR"):
                for p in s.exec(select(Proyecto).where(Proyecto.estado == "procesando")).all():
                    self.encolar(p.slug)
            # Proyectos convertidos antes de que existiera la versión liviana: se genera en segundo plano.
            if self.aligerador:
                for p in s.exec(select(Proyecto).where(Proyecto.estado == "listo")).all():
                    if p.capas and not self.tiene_liviana(p):
                        self.encolar(TRABAJO_LIVIANA + p.slug)

    def tiene_liviana(self, p: Proyecto) -> bool:
        carpeta = self.ajustes.proyectos / p.slug
        return all((carpeta / nombre_liviana(c.archivo, n)).is_file() for c in p.capas for n in NIVELES)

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

    def procesar_liviana(self, slug: str) -> None:
        """Solo la versión liviana de un proyecto ya convertido; el proyecto sigue visible mientras tanto."""
        with Session(self.motor) as s:
            p = s.exec(select(Proyecto).where(Proyecto.slug == slug)).first()
            if not p or p.estado != "listo" or not self.aligerador:
                return
            archivos = [c.archivo for c in p.capas]
        salida = self.ajustes.proyectos / slug
        log = self.ajustes.subidas / slug / "conversion.log"
        if not log.parent.is_dir():
            log = salida / "liviana.log"
        self.aligerador([salida / a for a in archivos], log)
        comprimir.comprimir_carpeta(salida)

    def procesar(self, slug: str) -> None:
        if slug.startswith(TRABAJO_LIVIANA):
            self.procesar_liviana(slug[len(TRABAJO_LIVIANA):])
            return
        subida = self.ajustes.subidas / slug
        salida = self.ajustes.proyectos / slug
        inicio = time.time()
        try:
            fuente = subida / "fuente"
            if fuente.exists():
                shutil.rmtree(fuente)
            fuente.mkdir(parents=True)
            # Archivos de la subida: principal/<nombre>.blend  o  principal.zip|.rar|.7z,
            # y opcionalmente texturas.zip|.rar|.7z
            for nombre in ("principal", "texturas"):
                if archivo := comprimido_de(subida, nombre):
                    self._actualizar(slug, mensaje=f"Descomprimiendo {archivo.suffix}…")
                    extraer_zip(archivo, fuente / nombre)
            directos = sorted((subida / "principal").glob("*.blend")) if (subida / "principal").is_dir() else []
            blend = directos[0] if directos else elegir_blend(fuente / "principal")
            busqueda = [fuente]
            if (subida / TEXTURAS_EXTRA).is_dir():
                busqueda.insert(0, subida / TEXTURAS_EXTRA)
            if salida.exists():
                shutil.rmtree(salida)
            salida.mkdir(parents=True)
            self._actualizar(slug, mensaje=f"Abriendo {blend.name} en Blender…")
            self.ejecutor(blend, salida, busqueda, lambda m: self._actualizar(slug, mensaje=m), subida / "conversion.log")
            if self.optimizador:
                capas = json.loads((salida / "manifiesto.json").read_text(encoding="utf-8")).get("capas", [])
                for i, c in enumerate(capas):
                    self._actualizar(slug, mensaje=f"Optimizando para web {i + 1}/{len(capas)} {c['etiqueta']}")
                    self.optimizador(salida / c["archivo"], subida / "conversion.log")
            if self.aligerador:
                capas = json.loads((salida / "manifiesto.json").read_text(encoding="utf-8")).get("capas", [])
                self._actualizar(slug, mensaje="Preparando las versiones ligera y media para celulares…")
                self.aligerador([salida / c["archivo"] for c in capas], subida / "conversion.log")
            self._registrar(slug, salida, blend.name, time.time() - inicio)
            # Copias .gz para enviar más liviano (el proyecto ya se ve mientras tanto, sin comprimir).
            comprimir.comprimir_carpeta(salida)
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
            texturas = m.get("texturas") or {
                "total": 0, "reenlazadas": 0,
                "faltantes": [{"archivo": a, "materiales": []} for a in m.get("texturas_faltantes", [])],
            }
            p.texturas = texturas
            # Las luces puestas a mano se conservan; las importadas de Blender se renuevan.
            propias = [luz for luz in (p.luces or []) if luz.get("origen") != "blender"]
            p.luces = propias + list(m.get("luces", []))
            faltan = [f["archivo"] for f in texturas.get("faltantes", [])]
            p.mensaje = f"Convertido desde {blend} en {f'{segundos / 60:.1f} min' if segundos >= 60 else f'{segundos:.0f} s'}."
            if faltan:
                p.mensaje += f" Faltan {len(faltan)} textura(s): {', '.join(faltan[:5])}{'…' if len(faltan) > 5 else ''}"
            p.estado = "listo"
            s.add(p)
            s.commit()
