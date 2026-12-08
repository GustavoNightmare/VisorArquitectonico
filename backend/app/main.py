import json
import mimetypes
import re
import shutil
import unicodedata
import uuid
from collections.abc import Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator
from sqlmodel import Session, select

from . import comprimidos, comprimir
from .config import Ajustes
from .conversion import NIVELES, TEXTURAS_EXTRA, TRABAJO_LIVIANA, ColaConversion, ErrorConversion, Ejecutor, extraer_zip, nombre_liviana
from .db import crear_motor
from .maqueta import CANALES_MAX, Maqueta, crear_router
from .models import Proyecto

TIPOS = {
    ".glb": "model/gltf-binary",
    ".hdr": "image/vnd.radiance",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ktx2": "image/ktx2",
}
NOMBRE_SEGURO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
ID_SUBIDA_RE = re.compile(r"^[a-f0-9]{32}$")
# .blend normal, o comprimido con zstd (Blender 3+) o gzip (versiones viejas).
FIRMAS_BLEND = (b"BLENDER", b"\x28\xb5\x2f\xfd", b"\x1f\x8b")
BLOQUE = 1 << 20
TAMANO_BLOQUE_SUBIDA = 20 * (1 << 20)  # 20 MB (por debajo del límite de 100 MB de Cloudflare)
EXT_TEXTURA = {".png", ".jpg", ".jpeg", ".tga", ".tif", ".tiff", ".exr", ".hdr", ".webp", ".bmp", *comprimidos.EXTENSIONES}
EXT_PRINCIPAL = {".blend", *comprimidos.EXTENSIONES}
TEXTO_COMPRIMIDO = ".zip, .rar o .7z"
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
MAX_LUCES = 300


class Luz(BaseModel):
    """Luz artificial del modo noche. posicion en coordenadas del GLB (Y arriba, metros)."""

    id: str = Field(min_length=1, max_length=64)
    nombre: str = Field(default="Luz", max_length=80)
    posicion: list[float] = Field(min_length=3, max_length=3)
    color: str = "#ffd08a"
    intensidad: int = Field(default=40, ge=0, le=100)
    alcance: float = Field(default=12.0, ge=0.5, le=200)
    canal: int | None = Field(default=None, ge=0, lt=CANALES_MAX)
    origen: str = "usuario"

    @field_validator("posicion")
    @classmethod
    def _finita(cls, v: list[float]) -> list[float]:
        if any(x != x or abs(x) > 1e6 for x in v):
            raise ValueError("posición inválida")
        return [round(x, 4) for x in v]

    @field_validator("color")
    @classmethod
    def _color(cls, v: str) -> str:
        if not COLOR_RE.match(v):
            raise ValueError("color debe ser #rrggbb")
        return v.lower()

    @field_validator("origen")
    @classmethod
    def _origen(cls, v: str) -> str:
        return v if v in {"usuario", "blender"} else "usuario"


class TexturaFaltante(BaseModel):
    archivo: str
    materiales: list[str] = []


class EstadoTexturas(BaseModel):
    total: int = 0
    reenlazadas: int = 0
    faltantes: list[TexturaFaltante] = []


class IniciarSubida(BaseModel):
    nombre: str
    descripcion: str = ""
    archivo_nombre: str
    archivo_tamano: int
    texturas_nombre: str | None = None
    texturas_tamano: int = 0


class CapaPublica(BaseModel):
    clave: str
    etiqueta: str
    url: str
    base: bool
    bytes: int
    # Versiones para celulares (ligera y media). None si todavía no existen.
    url_liviana: str | None = None
    bytes_liviana: int | None = None
    url_media: str | None = None
    bytes_media: int | None = None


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
    texturas_faltantes: int = 0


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
    bytes_liviano: int | None = None
    bytes_media: int | None = None
    texturas: EstadoTexturas
    luces: list[Luz]
    puede_reconvertir: bool


def slug_de(nombre: str) -> str:
    plano = unicodedata.normalize("NFKD", nombre).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plano.lower()).strip("-")[:60].strip("-") or "proyecto"


def resumen(p: Proyecto) -> ProyectoResumen:
    return ProyectoResumen(
        slug=p.slug, nombre=p.nombre, descripcion=p.descripcion, estado=p.estado, mensaje=p.mensaje,
        capas=len(p.capas), bytes=sum(c.bytes for c in p.capas),
        texturas_faltantes=len((p.texturas or {}).get("faltantes", [])),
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
    """Valida un .zip, .rar o .7z (y que traiga un .blend si es el archivo principal)."""
    try:
        if debe_tener_blend:
            if not comprimidos.contiene_blend(ruta):
                raise HTTPException(400, f"El {ruta.suffix} no contiene ningún archivo .blend")
        else:
            comprimidos.listar(ruta)
    except comprimidos.ErrorComprimido as e:
        raise HTTPException(400, str(e)) from e


def create_app(
    ajustes: Ajustes | None = None,
    ejecutor: Ejecutor | None = None,
    conversion_sincronica: bool = False,
    token_maqueta: str | None = None,
) -> FastAPI:
    ajustes = ajustes or Ajustes.desde_entorno()
    motor = crear_motor(ajustes)
    cola = ColaConversion(ajustes, motor, ejecutor, sincronica=conversion_sincronica)
    maqueta = Maqueta(ajustes.maqueta, token=token_maqueta)

    @asynccontextmanager
    async def ciclo(_app: FastAPI):
        cola.iniciar()
        if not conversion_sincronica:  # en las pruebas no hace falta
            comprimir.en_segundo_plano(ajustes.proyectos, ajustes.frontend / "assets")
        yield

    app = FastAPI(title="Visor arquitectónico", version="0.2.0", lifespan=ciclo)
    app.state.ajustes = ajustes
    app.state.motor = motor
    app.state.cola = cola
    app.state.maqueta = maqueta
    app.include_router(crear_router(maqueta))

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

    def capa_publica(p: Proyecto, c) -> CapaPublica:
        extra: dict[str, Any] = {}
        for nivel in NIVELES:
            ruta = ajustes.proyectos / p.slug / nombre_liviana(c.archivo, nivel)
            existe = ruta.is_file()
            extra[f"url_{nivel}"] = url_archivo(p, ruta.name) if existe else None
            extra[f"bytes_{nivel}"] = ruta.stat().st_size if existe else None
        return CapaPublica(
            clave=c.clave, etiqueta=c.etiqueta, url=url_archivo(p, c.archivo), base=c.base, bytes=c.bytes, **extra,
        )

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
        archivo: UploadFile = File(..., description=".blend (mejor con texturas empaquetadas) o .zip/.rar/.7z con el .blend y sus texturas"),
        texturas: UploadFile | None = File(None, description=".zip/.rar/.7z opcional con texturas, HDRI y recursos"),
        s: Session = Depends(sesion),
    ):
        nombre = nombre.strip()
        if not nombre:
            raise HTTPException(400, "Escribe un nombre para el proyecto")
        extension = Path(archivo.filename or "").suffix.lower()
        if extension not in EXT_PRINCIPAL:
            raise HTTPException(400, f"El archivo principal debe ser .blend, {TEXTO_COMPRIMIDO}")
        ext_tex = Path(texturas.filename).suffix.lower() if texturas is not None and texturas.filename else None
        if ext_tex and ext_tex not in comprimidos.EXTENSIONES:
            raise HTTPException(400, f"Las texturas deben ir comprimidas en {TEXTO_COMPRIMIDO}")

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
                await guardar(archivo, carpeta / f"principal{extension}")
                validar_zip(carpeta / f"principal{extension}", debe_tener_blend=True)
            if texturas is not None and ext_tex:
                await guardar(texturas, carpeta / f"texturas{ext_tex}")
                validar_zip(carpeta / f"texturas{ext_tex}", debe_tener_blend=False)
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

    def _carpeta_temporal(subida_id: str) -> Path:
        if not ID_SUBIDA_RE.match(subida_id):
            raise HTTPException(400, "ID de subida inválido")
        ruta = ajustes.subidas / f".tmp-{subida_id}"
        if not (ruta / "meta.json").is_file():
            raise HTTPException(404, "Sesión de subida no encontrada")
        return ruta

    def _ensamblar_partes(tmp_dir: Path, tipo: str, destino: Path, tamano_esperado: int) -> bytes:
        partes = sorted(tmp_dir.glob(f"{tipo}-*.part"))
        if not partes:
            raise HTTPException(400, f"Faltan bloques de {tipo}")
        destino.parent.mkdir(parents=True, exist_ok=True)
        total = 0
        cabecera = b""
        with destino.open("wb") as salida:
            for parte in partes:
                with parte.open("rb") as f:
                    while bloque := f.read(BLOQUE):
                        if not cabecera:
                            cabecera = bloque[:16]
                        total += len(bloque)
                        salida.write(bloque)
        if total != tamano_esperado:
            raise HTTPException(400, f"Tamaño incompleto de {tipo}: recibidos {total} de {tamano_esperado} bytes")
        return cabecera

    @app.post("/api/subidas", status_code=201)
    def iniciar_subida(payload: IniciarSubida):
        nombre = payload.nombre.strip()
        if not nombre or len(nombre) > 120:
            raise HTTPException(400, "Escribe un nombre válido para el proyecto")
        if len(payload.descripcion) > 600:
            raise HTTPException(400, "La descripción supera el máximo permitido")
        ext = Path(payload.archivo_nombre).suffix.lower()
        if ext not in EXT_PRINCIPAL:
            raise HTTPException(400, f"El archivo principal debe ser .blend, {TEXTO_COMPRIMIDO}")
        if payload.archivo_tamano <= 0:
            raise HTTPException(400, "El archivo principal está vacío")
        if payload.texturas_nombre:
            if Path(payload.texturas_nombre).suffix.lower() not in comprimidos.EXTENSIONES:
                raise HTTPException(400, f"Las texturas deben ir comprimidas en {TEXTO_COMPRIMIDO}")
            if payload.texturas_tamano <= 0:
                raise HTTPException(400, "El archivo de texturas está vacío")

        subida_id = uuid.uuid4().hex
        tmp_dir = ajustes.subidas / f".tmp-{subida_id}"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        (tmp_dir / "meta.json").write_text(
            json.dumps({
                "nombre": nombre,
                "descripcion": payload.descripcion.strip(),
                "archivo_nombre": payload.archivo_nombre,
                "archivo_tamano": payload.archivo_tamano,
                "texturas_nombre": payload.texturas_nombre,
                "texturas_tamano": payload.texturas_tamano,
            }),
            encoding="utf-8",
        )
        return {"id": subida_id, "tamano_bloque": TAMANO_BLOQUE_SUBIDA}

    @app.post("/api/subidas/{subida_id}/bloque")
    async def subir_bloque(
        subida_id: str,
        tipo: str = Form(...),
        indice: int = Form(..., ge=0),
        datos: UploadFile = File(...),
    ):
        tmp_dir = _carpeta_temporal(subida_id)
        if tipo not in {"archivo", "texturas"}:
            raise HTTPException(400, "Tipo de bloque inválido")
        parte = tmp_dir / f"{tipo}-{indice:06d}.part"
        await guardar(datos, parte)
        return {"ok": True, "bytes": parte.stat().st_size}

    @app.post("/api/subidas/{subida_id}/finalizar", response_model=ProyectoResumen, status_code=202)
    def finalizar_subida(subida_id: str, s: Session = Depends(sesion)):
        tmp_dir = _carpeta_temporal(subida_id)
        meta = json.loads((tmp_dir / "meta.json").read_text(encoding="utf-8"))
        base = slug_de(meta["nombre"])
        slug, n = base, 2
        while s.exec(select(Proyecto).where(Proyecto.slug == slug)).first() or (ajustes.subidas / slug).exists():
            slug, n = f"{base}-{n}", n + 1
        carpeta = ajustes.subidas / slug
        try:
            ext = Path(meta["archivo_nombre"]).suffix.lower()
            if ext == ".blend":
                nombre_blend = re.sub(r"[^\w.-]+", "_", Path(meta["archivo_nombre"]).name)
                cabecera = _ensamblar_partes(tmp_dir, "archivo", carpeta / "principal" / nombre_blend, meta["archivo_tamano"])
                if not cabecera.startswith(FIRMAS_BLEND):
                    raise HTTPException(400, "El archivo no parece un .blend de Blender")
            else:
                _ensamblar_partes(tmp_dir, "archivo", carpeta / f"principal{ext}", meta["archivo_tamano"])
                validar_zip(carpeta / f"principal{ext}", debe_tener_blend=True)
            if meta.get("texturas_nombre"):
                ext_tex = Path(meta["texturas_nombre"]).suffix.lower()
                _ensamblar_partes(tmp_dir, "texturas", carpeta / f"texturas{ext_tex}", meta["texturas_tamano"])
                validar_zip(carpeta / f"texturas{ext_tex}", debe_tener_blend=False)
        except BaseException:
            shutil.rmtree(carpeta, ignore_errors=True)
            shutil.rmtree(tmp_dir, ignore_errors=True)
            raise
        shutil.rmtree(tmp_dir, ignore_errors=True)

        p = Proyecto(
            slug=slug,
            nombre=meta["nombre"],
            descripcion=meta["descripcion"],
            estado="procesando",
            mensaje="En cola para convertir…",
        )
        s.add(p)
        s.commit()
        s.refresh(p)
        respuesta = resumen(p)
        cola.encolar(slug)
        return respuesta

    @app.delete("/api/subidas/{subida_id}", status_code=204)
    def cancelar_subida(subida_id: str):
        if not ID_SUBIDA_RE.match(subida_id):
            raise HTTPException(400, "ID de subida inválido")
        shutil.rmtree(ajustes.subidas / f".tmp-{subida_id}", ignore_errors=True)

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

    @app.post("/api/proyectos/{slug}/liviana", status_code=202)
    def generar_liviana(slug: str, s: Session = Depends(sesion)):
        """Vuelve a generar las versiones para celulares (ligera y media) sin reconvertir desde Blender."""
        p = buscar(s, slug)
        if p.estado != "listo":
            raise HTTPException(409, "El proyecto tiene que estar listo")
        cola.encolar(TRABAJO_LIVIANA + p.slug)
        return {"ok": True}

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
        capas = [capa_publica(p, c) for c in p.capas]
        livianas = [c.bytes_liviana for c in capas]
        medias = [c.bytes_media for c in capas]
        return ProyectoDetalle(
            slug=p.slug,
            nombre=p.nombre,
            descripcion=p.descripcion,
            estado=p.estado,
            mensaje=p.mensaje,
            hora_inicial=p.hora_inicial,
            cielo_url=url_archivo(p, p.cielo) if p.cielo else None,
            capas=capas,
            vistas=[VistaPublica(clave=v.clave, etiqueta=v.etiqueta, tipo=v.tipo, datos=v.datos) for v in p.vistas],
            bytes=sum(c.bytes for c in p.capas),
            # Solo si todas las capas tienen versión liviana (si no, el visor usa la completa).
            bytes_liviano=sum(livianas) if livianas and None not in livianas else None,
            bytes_media=sum(medias) if medias and None not in medias else None,
            texturas=EstadoTexturas(**(p.texturas or {})),
            luces=[Luz(**luz) for luz in (p.luces or [])],
            puede_reconvertir=(ajustes.subidas / p.slug).is_dir(),
        )

    @app.put("/api/proyectos/{slug}/luces", response_model=list[Luz])
    def guardar_luces(slug: str, luces: list[Luz], s: Session = Depends(sesion)):
        if len(luces) > MAX_LUCES:
            raise HTTPException(400, f"Máximo {MAX_LUCES} luces por proyecto")
        if len({luz.id for luz in luces}) != len(luces):
            raise HTTPException(400, "Hay luces con el mismo id")
        p = buscar(s, slug)
        p.luces = [luz.model_dump() for luz in luces]
        s.add(p)
        s.commit()
        return luces

    @app.post("/api/proyectos/{slug}/texturas")
    async def subir_texturas(slug: str, archivos: list[UploadFile] = File(...), s: Session = Depends(sesion)):
        """Agrega texturas que faltaron. Se usan en la próxima conversión (botón Reconvertir)."""
        p = buscar(s, slug)
        carpeta = ajustes.subidas / p.slug
        if not carpeta.is_dir():
            raise HTTPException(409, "Este proyecto no se subió desde la página; no se le pueden agregar texturas")
        destino = carpeta / TEXTURAS_EXTRA
        guardados: list[str] = []
        for archivo_subido in archivos:
            nombre = Path(archivo_subido.filename or "").name
            ext = Path(nombre).suffix.lower()
            if ext not in EXT_TEXTURA:
                raise HTTPException(400, f"{nombre or 'archivo'}: formato no admitido (usa imágenes o {TEXTO_COMPRIMIDO})")
            seguro = re.sub(r"[^\w.-]+", "_", nombre)
            if ext in comprimidos.EXTENSIONES:
                tmp = destino / f".{uuid.uuid4().hex}{ext}"
                await guardar(archivo_subido, tmp)
                try:
                    validar_zip(tmp, debe_tener_blend=False)
                    guardados += [Path(n.replace("\\", "/")).name for n in comprimidos.listar(tmp)]
                    extraer_zip(tmp, destino / Path(seguro).stem)
                except ErrorConversion as e:
                    raise HTTPException(400, str(e)) from e
                finally:
                    tmp.unlink(missing_ok=True)
            else:
                await guardar(archivo_subido, destino / seguro)
                guardados.append(nombre)
        disponibles = {g.lower() for g in guardados}
        if destino.is_dir():
            disponibles |= {f.name.lower() for f in destino.rglob("*") if f.is_file()}
        faltantes = [f["archivo"] for f in (p.texturas or {}).get("faltantes", [])]
        return {
            "guardados": guardados,
            "resueltas": [f for f in faltantes if f.lower() in disponibles],
            "siguen_faltando": [f for f in faltantes if f.lower() not in disponibles],
        }

    @app.get("/api/proyectos/{slug}/archivos/{nombre}")
    def archivo(slug: str, nombre: str, request: Request, s: Session = Depends(sesion)):
        p = buscar(s, slug)
        # Solo se entregan archivos registrados en la base de datos para ese proyecto.
        permitidos = {c.archivo for c in p.capas} | {nombre_liviana(c.archivo, n) for c in p.capas for n in NIVELES}
        permitidos |= {p.cielo} if p.cielo else set()
        ruta = ajustes.proyectos / p.slug / nombre
        if nombre not in permitidos or not NOMBRE_SEGURO.match(nombre) or not ruta.is_file():
            raise HTTPException(404, "Archivo no encontrado")
        return entregar(request, ruta, TIPOS.get(ruta.suffix.lower(), "application/octet-stream"),
                        "public, max-age=31536000, immutable")

    def entregar(request: Request, ruta: Path, tipo: str | None, cache: str) -> FileResponse:
        """Envía la copia .gz si el navegador la acepta (sin pérdida, 25-30 % menos en los modelos).

        X-File-Size lleva el tamaño real para que la barra de progreso del visor siga exacta.
        Las peticiones por rangos (reanudar descargas) reciben el archivo original.
        """
        tipo = tipo or mimetypes.guess_type(ruta.name)[0] or "application/octet-stream"
        cabeceras = {"Cache-Control": cache, "Vary": "Accept-Encoding"}
        gz = comprimir.vigente(ruta)
        if gz and "range" not in request.headers and comprimir.acepta_gzip(request.headers.get("accept-encoding")):
            cabeceras |= {"Content-Encoding": "gzip", "X-File-Size": str(ruta.stat().st_size)}
            return FileResponse(gz, media_type=tipo, headers=cabeceras)
        return FileResponse(ruta, media_type=tipo, headers=cabeceras)

    @app.api_route("/api/{resto:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def api_desconocida(resto: str):
        raise HTTPException(404, "Ruta de API no encontrada")

    # Frontend compilado (React). Cualquier ruta que no sea un archivo devuelve index.html.
    @app.get("/{ruta:path}", include_in_schema=False)
    def frontend(ruta: str, request: Request):
        dist = ajustes.frontend.resolve()
        indice = dist / "index.html"
        if not indice.is_file():
            raise HTTPException(404, "Frontend sin compilar: ejecuta npm run build en frontend/")
        candidato = (dist / ruta).resolve()
        if ruta and candidato.is_file() and candidato.is_relative_to(dist) and candidato.suffix != ".gz":
            if ruta.startswith("assets/"):
                # Los archivos con hash no cambian nunca: se comprimen la primera vez que se piden.
                comprimir.comprimir(candidato)
                return entregar(request, candidato, None, "public, max-age=31536000, immutable")
            return FileResponse(candidato, headers={"Cache-Control": "no-cache"})
        return FileResponse(indice, headers={"Cache-Control": "no-cache"})

    return app
# Arranque: uvicorn app.main:create_app --factory
