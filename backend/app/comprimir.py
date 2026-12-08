"""Copias .gz de los modelos y del frontend para enviarlos comprimidos (sin pérdida).

Los GLB ya vienen con Meshopt y texturas WebP, pero gzip todavía les quita 25-30 %: la geometría
de Meshopt está pensada para comprimirse otra vez. Se comprime una sola vez (al convertir o al
arrancar) y se guarda al lado: capa-00.glb -> capa-00.glb.gz. Si el original cambia, la copia
deja de valer (se compara la fecha) y se vuelve a crear.
"""

import gzip
import logging
import os
import shutil
import threading
from pathlib import Path

log = logging.getLogger("visor.comprimir")
NIVEL = 9
EXTENSIONES = {".glb", ".hdr", ".js", ".css", ".svg", ".json", ".html", ".mjs", ".wasm"}
MINIMO = 1024  # bytes: lo más chico no vale la pena
_lock = threading.Lock()


def ruta_gz(original: Path) -> Path:
    return original.with_name(original.name + ".gz")


def vigente(original: Path) -> Path | None:
    """La copia .gz si existe y es al menos tan nueva como el original."""
    gz = ruta_gz(original)
    try:
        if gz.stat().st_mtime >= original.stat().st_mtime:
            return gz
    except OSError:
        pass
    return None


def comprimir(original: Path) -> Path | None:
    """Crea (o renueva) la copia .gz. Si no ahorra al menos 3 %, no se guarda."""
    if not original.is_file() or original.suffix.lower() not in EXTENSIONES or original.stat().st_size < MINIMO:
        return None
    if gz := vigente(original):
        return gz
    gz = ruta_gz(original)
    tmp = gz.with_name(f".tmp-{gz.name}")
    try:
        with open(original, "rb") as f_in, open(tmp, "wb") as crudo, \
                gzip.GzipFile(filename="", mode="wb", fileobj=crudo, compresslevel=NIVEL, mtime=0) as f_out:
            shutil.copyfileobj(f_in, f_out, 1024 * 1024)
        if tmp.stat().st_size > original.stat().st_size * 0.97:
            tmp.unlink(missing_ok=True)
            gz.unlink(missing_ok=True)
            return None
        st = original.stat()
        os.utime(tmp, (st.st_atime, max(st.st_mtime, tmp.stat().st_mtime)))
        tmp.replace(gz)
        return gz
    except OSError as e:
        log.warning("No se pudo comprimir %s: %s", original, e)
        tmp.unlink(missing_ok=True)
        return None


def comprimir_carpeta(carpeta: Path, patron: str = "*") -> int:
    """Comprime lo que falte en una carpeta (recursivo). Borra copias .gz huérfanas."""
    if not carpeta.is_dir():
        return 0
    hechos = 0
    with _lock:
        for gz in carpeta.rglob("*.gz"):
            if not gz.with_name(gz.name[:-3]).exists():
                gz.unlink(missing_ok=True)
        for p in sorted(carpeta.rglob(patron)):
            if p.name.startswith(".tmp-") or p.suffix == ".gz" or not p.is_file():
                continue
            if p.suffix.lower() in EXTENSIONES and not vigente(p) and comprimir(p):
                hechos += 1
    return hechos


def en_segundo_plano(*carpetas: Path) -> threading.Thread:
    def trabajo():
        for c in carpetas:
            try:
                n = comprimir_carpeta(c)
                if n:
                    log.info("Comprimidos %d archivos en %s", n, c)
            except Exception as e:  # noqa: BLE001
                log.warning("Compresión de %s falló: %s", c, e)

    hilo = threading.Thread(target=trabajo, name="comprimir", daemon=True)
    hilo.start()
    return hilo


def acepta_gzip(encabezado: str | None) -> bool:
    for parte in (encabezado or "").lower().split(","):
        nombre, _, params = parte.strip().partition(";")
        if nombre.strip() in ("gzip", "*"):
            q = 1.0
            for p in params.split(";"):
                clave, _, valor = p.strip().partition("=")
                if clave == "q":
                    try:
                        q = float(valor)
                    except ValueError:
                        q = 0.0
            return q > 0
    return False
