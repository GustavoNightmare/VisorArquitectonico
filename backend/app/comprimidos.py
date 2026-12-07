"""Archivos comprimidos admitidos en las subidas: .zip, .rar y .7z.

- .zip se abre con la biblioteca estándar de Python.
- .rar y .7z se abren con 7-Zip (`7zz`, el programa oficial; abre RAR4, RAR5, sólidos y por volúmenes).
  Ruta configurable con VISOR_7Z. Si no está instalado, el servidor lo dice al subir.

En todos los casos se revisan las rutas internas antes de extraer (nada fuera de la carpeta
destino) y se eliminan los enlaces simbólicos que pudiera traer el archivo.
"""

import os
import shutil
import subprocess
import zipfile
from pathlib import Path, PurePosixPath

EXTENSIONES = (".zip", ".rar", ".7z")
LIMITE_SEGUNDOS = 30 * 60


class ErrorComprimido(ValueError):
    pass


def es_comprimido(nombre: str) -> bool:
    return Path(nombre).suffix.lower() in EXTENSIONES


def buscar_7z() -> str | None:
    """7zz (7-Zip oficial) o 7z, desde VISOR_7Z, el PATH o ~/.local/bin (systemd no siempre lo incluye)."""
    if (propio := os.environ.get("VISOR_7Z")) and Path(propio).is_file():
        return propio
    for nombre in ("7zz", "7z"):
        if ruta := shutil.which(nombre):
            return ruta
    local = Path.home() / ".local" / "bin" / "7zz"
    return str(local) if local.is_file() else None


def _ruta_segura(nombre: str) -> bool:
    if not nombre or "\0" in nombre:
        return False
    partes = PurePosixPath(nombre.replace("\\", "/"))
    return not partes.is_absolute() and ".." not in partes.parts and not (len(nombre) > 1 and nombre[1] == ":")


def _7z(args: list[str], ruta: Path) -> subprocess.CompletedProcess:
    exe = buscar_7z()
    if not exe:
        raise ErrorComprimido(f"El servidor no puede abrir archivos {ruta.suffix} (falta 7-Zip). Usa un .zip.")
    try:
        # -p- : nunca preguntar contraseña (un archivo cifrado falla en vez de quedarse esperando).
        return subprocess.run(
            [exe, *args, "-p-", "-sccUTF-8", "--", str(ruta)],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace", timeout=LIMITE_SEGUNDOS,
        )
    except subprocess.TimeoutExpired as e:
        raise ErrorComprimido(f"{ruta.name}: tardó demasiado en abrirse") from e


def _detalle(res: subprocess.CompletedProcess) -> str:
    texto = ((res.stderr or "") + (res.stdout or "")).lower()
    if "wrong password" in texto or "encrypted" in texto:
        return "está protegido con contraseña"
    if "open the file as" in texto or "is not archive" in texto or "not archive" in texto:
        return "no es un archivo comprimido válido"
    if "missing volume" in texto or "unexpected end" in texto:
        return "está incompleto (¿falta alguna parte del archivo dividido?)"
    return "no se pudo abrir"


def listar(ruta: Path) -> list[str]:
    """Nombres de los archivos (no carpetas) que contiene."""
    ext = ruta.suffix.lower()
    if ext == ".zip":
        if not zipfile.is_zipfile(ruta):
            raise ErrorComprimido(f"{ruta.name} no es un .zip válido")
        with zipfile.ZipFile(ruta) as z:
            return [i.filename for i in z.infolist() if not i.is_dir()]
    if ext not in EXTENSIONES:
        raise ErrorComprimido(f"{ruta.name}: formato no admitido")
    res = _7z(["l", "-slt", "-ba"], ruta)
    if res.returncode != 0:
        raise ErrorComprimido(f"{ruta.name} {_detalle(res)}")
    nombres, actual, carpeta = [], None, False
    for linea in res.stdout.splitlines() + [""]:
        if linea.startswith("Path = "):
            actual, carpeta = linea[7:], False
        elif linea.startswith("Folder = "):
            carpeta = linea.endswith("+")
        elif linea.startswith("Attributes = "):
            atributos = linea[13:]
            if atributos[:1] == "D":  # carpeta en archivos de Windows
                carpeta = True
            # Permisos Unix al final ("A lrwxrwxrwx"): una «l» inicial es un enlace simbólico.
            if any(parte[:1] == "l" and len(parte) == 10 for parte in atributos.split()):
                raise ErrorComprimido(f"{ruta.name} contiene enlaces simbólicos ({actual}); no se admiten")
        elif linea.startswith("Symbolic Link = ") and linea[16:].strip():
            raise ErrorComprimido(f"{ruta.name} contiene enlaces simbólicos ({actual}); no se admiten")
        elif not linea.strip() and actual is not None:
            if not carpeta:
                nombres.append(actual)
            actual = None
    return nombres


def extraer(ruta: Path, destino: Path) -> None:
    destino.mkdir(parents=True, exist_ok=True)
    raiz = destino.resolve()
    nombres = listar(ruta)
    for n in nombres:
        if not _ruta_segura(n) or not (destino / n.replace("\\", "/")).resolve().is_relative_to(raiz):
            raise ErrorComprimido(f"Ruta no permitida dentro de {ruta.name}: {n}")
    if ruta.suffix.lower() == ".zip":
        with zipfile.ZipFile(ruta) as z:
            z.extractall(destino)
    else:
        exe_args = ["x", "-y", f"-o{destino}"]
        res = _7z(exe_args, ruta)
        if res.returncode != 0:
            raise ErrorComprimido(f"{ruta.name} {_detalle(res)}")
    # Ningún enlace simbólico (podría apuntar fuera de la carpeta).
    for carpeta, dirs, archivos in os.walk(destino):
        for n in dirs + archivos:
            p = Path(carpeta) / n
            if p.is_symlink():
                p.unlink()


def contiene_blend(ruta: Path) -> bool:
    return any(n.lower().endswith(".blend") and "__MACOSX" not in n for n in listar(ruta))
