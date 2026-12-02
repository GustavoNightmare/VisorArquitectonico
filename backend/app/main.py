import re
import shutil
import unicodedata
import zipfile
from collections.abc import Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlmodel import Session, select

from .config import Ajustes
from .conversion import ColaConversion, Ejecutor
from .db import crear_motor
from .models import Proyecto

TIPOS = {
    ".glb": "model/gltf-binary",
    ".hdr": "image/vnd.radiance",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ktx2": "image/ktx2",
}
NOMBRE_SEGURO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
# .blend normal, o comprimido con zstd (Blender 3+) o gzip (versiones viejas).
FIRMAS_BLEND = (b"BLENDER", b"\x28\xb5\x2f\xfd", b"\x1f\x8b")
BLOQUE = 1 << 20


class CapaPublica(BaseModel):
    clave: str
    etiqueta: str
    url: str
    base: bool
    bytes: int


class VistaPublica(BaseModel):
    clave: str
    etiqueta: str
    tipo: str
    datos: dict[str, Any]


class ProyectoResumen(BaseModel):
    slug: str
    nombre: str
    descripcion: str
    estado: str
    mensaje: str
    capas: int
    bytes: int


class ProyectoDetalle(BaseModel):
    slug: str
    nombre: str
    descripcion: str
    estado: str
    mensaje: str
    hora_inicial: float
    cielo_url: str | None
    capas: list[CapaPublica]
    vistas: list[VistaPublica]
    bytes: int


def slug_de(nombre: str) -> str:
    plano = unicodedata.normalize("NFKD", nombre).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plano.lower()).strip("-")[:60].strip("-") or "proyecto"


def resumen(p: Proyecto) -> ProyectoResumen:
    return ProyectoResumen(
        slug=p.slug, nombre=p.nombre, descripcion=p.descripcion, estado=p.estado, mensaje=p.mensaje,
        capas=len(p.capas), bytes=sum(c.bytes for c in p.capas),
    )


async def guardar(subida: UploadFile, destino: Path) -> bytes:
    """Copia el archivo subido por bloques y devuelve sus primeros bytes."""
    destino.parent.mkdir(parents=True, exist_ok=True)
    cabecera = b""
    with destino.open("wb") as f:
        while bloque := await subida.read(BLOQUE):
            if not cabecera:
                cabecera = bloque[:16]
            f.write(bloque)
    return cabecera


def validar_zip(ruta: Path, debe_tener_blend: bool) -> None:
    if not zipfile.is_zipfile(ruta):
        raise HTTPException(400, f"{ruta.name} no es un .zip válido")
    if debe_tener_blend:
        with zipfile.ZipFile(ruta) as z:
            if not any(n.lower().endswith(".blend") and "__MACOSX" not in n for n in z.namelist()):
                raise HTTPException(400, "El .zip no contiene ningún archivo .blend")


def create_app(ajustes: Ajustes | None = None, ejecutor: Ejecutor | None = None, conversion_sincronica: bool = False) -> FastAPI:
    ajustes = ajustes or Ajustes.desde_entorno()
    motor = crear_motor(ajustes)
    cola = ColaConversion(ajustes, motor, ejecutor, sincronica=conversion_sincronica)

    @asynccontextmanager
    async def ciclo(_app: FastAPI):
        cola.iniciar()
        yield

    app = FastAPI(title="Visor arquitectónico", version="0.2.0", lifespan=ciclo)
    app.state.ajustes = ajustes
    app.state.motor = motor
    app.state.cola = cola

    def sesion() -> Iterator[Session]:
        with Session(motor) as s:
            yield s

    def buscar(s: Session, slug: str) -> Proyecto:
        proyecto = s.exec(select(Proyecto).where(Proyecto.slug == slug)).first()
        if not proyecto:
            raise HTTPException(404, "Proyecto no encontrado")
        return proyecto

    def url_archivo(proyecto: Proyecto, nombre: str) -> str:
        ruta = ajustes.proyectos / proyecto.slug / nombre
        version = ruta.stat().st_mtime_ns if ruta.is_file() else 0
        return f"/api/proyectos/{proyecto.slug}/archivos/{nombre}?v={version}"

    @app.get("/api/salud")
    def salud() -> dict[str, bool]:
        return {"ok": True}

    @app.get("/api/proyectos", response_model=list[ProyectoResumen])
    def listar(s: Session = Depends(sesion)):
        return [resumen(p) for p in s.exec(select(Proyecto).order_by(Proyecto.creado.desc())).all()]

    @app.post("/api/proyectos", response_model=ProyectoResumen, status_code=202)
    async def subir(
        nombre: str = Form(..., min_length=1, max_length=120),
        descripcion: str = Form("", max_length=600),
        archivo: UploadFile = File(..., description=".blend (mejor con texturas empaquetadas) o .zip con el .blend y sus texturas"),
        texturas: UploadFile | None = File(None, description=".zip opcional con texturas, HDRI y recursos"),
        s: Session = Depends(sesion),
    ):
        nombre = nombre.strip()
        if not nombre:
            raise HTTPException(400, "Escribe un nombre para el proyecto")
        extension = Path(archivo.filename or "").suffix.lower()
        if extension not in {".blend", ".zip"}:
            raise HTTPException(400, "El archivo principal debe ser .blend o .zip")
        if texturas is not None and texturas.filename and Path(texturas.filename).suffix.lower() != ".zip":
            raise HTTPException(400, "Las texturas deben ir en un archivo .zip")

        base = slug_de(nombre)
        slug, n = base, 2
        while s.exec(select(Proyecto).where(Proyecto.slug == slug)).first() or (ajustes.subidas / slug).exists():
            slug, n = f"{base}-{n}", n + 1
        carpeta = ajustes.subidas / slug
        try:
            if extension == ".blend":
                nombre_blend = re.sub(r"[^\w.-]+", "_", Path(archivo.filename or "modelo.blend").name)
                cabecera = await guardar(archivo, carpeta / "principal" / nombre_blend)
                if not cabecera.startswith(FIRMAS_BLEND):
                    raise HTTPException(400, "El archivo no parece un .blend de Blender")
            else:
                await guardar(archivo, carpeta / "principal.zip")
                validar_zip(carpeta / "principal.zip", debe_tener_blend=True)
            if texturas is not None and texturas.filename:
                await guardar(texturas, carpeta / "texturas.zip")
                validar_zip(carpeta / "texturas.zip", debe_tener_blend=False)
        except BaseException:
            shutil.rmtree(carpeta, ignore_errors=True)
            raise

        p = Proyecto(slug=slug, nombre=nombre, descripcion=descripcion.strip(), estado="procesando", mensaje="En cola para convertir…")
        s.add(p)
        s.commit()
        s.refresh(p)
        respuesta = resumen(p)
        cola.encolar(slug)
        return respuesta

    @app.post("/api/proyectos/{slug}/reconvertir", response_model=ProyectoResumen, status_code=202)
    def reconvertir(slug: str, s: Session = Depends(sesion)):
        p = buscar(s, slug)
        if p.estado == "procesando":
            raise HTTPException(409, "Ya se está convirtiendo")
        if not (ajustes.subidas / slug).is_dir():
            raise HTTPException(409, "Este proyecto no se subió desde la página; no hay archivos originales para reconvertir")
        p.estado, p.mensaje = "procesando", "En cola para convertir…"
        s.add(p)
        s.commit()
        s.refresh(p)
        respuesta = resumen(p)
        cola.encolar(slug)
        return respuesta

    @app.delete("/api/proyectos/{slug}", status_code=204)
    def eliminar(slug: str, s: Session = Depends(sesion)):
        p = buscar(s, slug)
        if p.estado == "procesando":
            raise HTTPException(409, "Espera a que termine la conversión para eliminarlo")
        s.delete(p)
        s.commit()
        for carpeta in (ajustes.proyectos / slug, ajustes.subidas / slug):
            shutil.rmtree(carpeta, ignore_errors=True)

    @app.get("/api/proyectos/{slug}", response_model=ProyectoDetalle)
    def detalle(slug: str, s: Session = Depends(sesion)):
        p = buscar(s, slug)
        return ProyectoDetalle(
            slug=p.slug,
            nombre=p.nombre,
            descripcion=p.descripcion,
            estado=p.estado,
            mensaje=p.mensaje,
            hora_inicial=p.hora_inicial,
            cielo_url=url_archivo(p, p.cielo) if p.cielo else None,
            capas=[
                CapaPublica(clave=c.clave, etiqueta=c.etiqueta, url=url_archivo(p, c.archivo), base=c.base, bytes=c.bytes)
                for c in p.capas
            ],
            vistas=[VistaPublica(clave=v.clave, etiqueta=v.etiqueta, tipo=v.tipo, datos=v.datos) for v in p.vistas],
            bytes=sum(c.bytes for c in p.capas),
        )

    @app.get("/api/proyectos/{slug}/archivos/{nombre}")
    def archivo(slug: str, nombre: str, s: Session = Depends(sesion)):
        p = buscar(s, slug)
        # Solo se entregan archivos registrados en la base de datos para ese proyecto.
        permitidos = {c.archivo for c in p.capas} | ({p.cielo} if p.cielo else set())
        ruta = ajustes.proyectos / p.slug / nombre
        if nombre not in permitidos or not NOMBRE_SEGURO.match(nombre) or not ruta.is_file():
            raise HTTPException(404, "Archivo no encontrado")
        return FileResponse(
            ruta,
            media_type=TIPOS.get(ruta.suffix.lower(), "application/octet-stream"),
            headers={"Cache-Control": "public, max-age=31536000, immutable"},
        )

    @app.api_route("/api/{resto:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def api_desconocida(resto: str):
        raise HTTPException(404, "Ruta de API no encontrada")

    # Frontend compilado (React). Cualquier ruta que no sea un archivo devuelve index.html.
    @app.get("/{ruta:path}", include_in_schema=False)
    def frontend(ruta: str):
        dist = ajustes.frontend.resolve()
        indice = dist / "index.html"
        if not indice.is_file():
            raise HTTPException(404, "Frontend sin compilar: ejecuta npm run build en frontend/")
        candidato = (dist / ruta).resolve()
        if ruta and candidato.is_file() and candidato.is_relative_to(dist):
            cache = "public, max-age=31536000, immutable" if ruta.startswith("assets/") else "no-cache"
            return FileResponse(candidato, headers={"Cache-Control": cache})
        return FileResponse(indice, headers={"Cache-Control": "no-cache"})

    return app
# Arranque: uvicorn app.main:create_app --factory
