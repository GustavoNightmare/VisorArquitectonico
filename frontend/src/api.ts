export interface CapaApi {
  clave: string;
  etiqueta: string;
  url: string;
  base: boolean;
  bytes: number;
  /** Versión para celulares; null mientras el servidor la prepara. */
  url_liviana?: string | null;
  bytes_liviana?: number | null;
  url_media?: string | null;
  bytes_media?: number | null;
}

export interface VistaApi {
  clave: string;
  etiqueta: string;
  tipo: 'direccion' | 'fija' | 'camara_gltf';
  datos: Record<string, unknown>;
}

export type EstadoProyecto = 'procesando' | 'listo' | 'error';

/** Luz artificial del modo noche. posicion: coordenadas del GLB (Y arriba, metros). */
export interface Luz {
  id: string;
  nombre: string;
  posicion: [number, number, number];
  color: string;
  /** 0–100 */
  intensidad: number;
  /** metros */
  alcance: number;
  /** Canal de la ESP32 (0–15) o null si no está conectada a un farol real. */
  canal: number | null;
  origen: 'usuario' | 'blender';
}

export interface TexturaFaltante {
  archivo: string;
  materiales: string[];
}

export interface EstadoTexturas {
  total: number;
  reenlazadas: number;
  faltantes: TexturaFaltante[];
}

export interface Proyecto {
  slug: string;
  nombre: string;
  descripcion: string;
  estado: EstadoProyecto;
  mensaje: string;
  hora_inicial: number;
  cielo_url: string | null;
  capas: CapaApi[];
  vistas: VistaApi[];
  bytes: number;
  /** Peso total de la versión liviana (solo si todas las capas la tienen). */
  bytes_liviano?: number | null;
  bytes_media?: number | null;
  texturas?: EstadoTexturas;
  luces?: Luz[];
  puede_reconvertir?: boolean;
}

export interface ProyectoResumen {
  slug: string;
  nombre: string;
  descripcion: string;
  estado: EstadoProyecto;
  mensaje: string;
  capas: number;
  bytes: number;
  texturas_faltantes?: number;
}

export class ErrorApi extends Error {
  constructor(readonly estado: number, mensaje: string) {
    super(mensaje);
  }
}

async function detalleError(respuesta: Response): Promise<string> {
  try {
    const cuerpo = await respuesta.json();
    if (typeof cuerpo?.detail === 'string') return cuerpo.detail;
  } catch { /* sin cuerpo JSON */ }
  return `El servidor respondió ${respuesta.status}`;
}

async function pedir<T>(url: string, signal?: AbortSignal): Promise<T> {
  const respuesta = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!respuesta.ok) throw new ErrorApi(respuesta.status, `El servidor respondió ${respuesta.status}`);
  return respuesta.json() as Promise<T>;
}

export const listarProyectos = (signal?: AbortSignal) => pedir<ProyectoResumen[]>('/api/proyectos', signal);

export const obtenerProyecto = (slug: string, signal?: AbortSignal) =>
  pedir<Proyecto>(`/api/proyectos/${encodeURIComponent(slug)}`, signal);

export const formatoMB = (bytes: number) =>
  bytes < 100_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1e6).toLocaleString('es', { maximumFractionDigits: bytes < 1e7 ? 1 : 0 })} MB`;

export async function eliminarProyecto(slug: string): Promise<void> {
  const respuesta = await fetch(`/api/proyectos/${encodeURIComponent(slug)}`, { method: 'DELETE' });
  if (!respuesta.ok) throw new ErrorApi(respuesta.status, await detalleError(respuesta));
}

export async function reconvertirProyecto(slug: string): Promise<void> {
  const respuesta = await fetch(`/api/proyectos/${encodeURIComponent(slug)}/reconvertir`, { method: 'POST' });
  if (!respuesta.ok) throw new ErrorApi(respuesta.status, await detalleError(respuesta));
}

export async function guardarLuces(slug: string, luces: Luz[]): Promise<Luz[]> {
  const respuesta = await fetch(`/api/proyectos/${encodeURIComponent(slug)}/luces`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(luces),
  });
  if (!respuesta.ok) throw new ErrorApi(respuesta.status, await detalleError(respuesta));
  return respuesta.json() as Promise<Luz[]>;
}

export interface ResultadoTexturas {
  guardados: string[];
  resueltas: string[];
  siguen_faltando: string[];
}

/** Formatos comprimidos que acepta el servidor. */
export const COMPRIMIDOS = '.zip,.rar,.7z';
export const esArchivoComprimido = (nombre: string) => /\.(zip|rar|7z)$/i.test(nombre);

/** Sube texturas que faltaron (imágenes sueltas o .zip/.rar/.7z). Se usan al reconvertir. */
export async function subirTexturas(slug: string, archivos: File[]): Promise<ResultadoTexturas> {
  const form = new FormData();
  for (const a of archivos) form.append('archivos', a);
  const respuesta = await fetch(`/api/proyectos/${encodeURIComponent(slug)}/texturas`, { method: 'POST', body: form });
  if (!respuesta.ok) throw new ErrorApi(respuesta.status, await detalleError(respuesta));
  return respuesta.json() as Promise<ResultadoTexturas>;
}

export interface EstadoMaqueta {
  conectada: boolean;
  segundos_desde_contacto: number | null;
  dispositivo: { ip: string | null; firmware: string; canales: number; rssi: number | null; pines?: number[] | null } | null;
  noche: boolean;
  canales: number[];
  proyecto: string | null;
}

export const estadoMaqueta = (signal?: AbortSignal) => pedir<EstadoMaqueta>('/api/maqueta', signal);

export async function enviarEstadoMaqueta(estado: { noche: boolean; canales: { canal: number; brillo: number }[]; proyecto: string }) {
  const respuesta = await fetch('/api/maqueta/estado', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(estado),
  });
  if (!respuesta.ok) throw new ErrorApi(respuesta.status, await detalleError(respuesta));
  return respuesta.json() as Promise<EstadoMaqueta>;
}

export interface DatosSubida {
  nombre: string;
  descripcion: string;
  archivo: File;
  texturas?: File | null;
}

const UMBRAL_BLOQUES = 40 * 1024 * 1024;

function subirBloque(
  subidaId: string,
  tipo: 'archivo' | 'texturas',
  indice: number,
  trozo: Blob,
  alAvanzar: (cargado: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolver, rechazar) => {
    const form = new FormData();
    form.append('tipo', tipo);
    form.append('indice', String(indice));
    form.append('datos', trozo, `${tipo}-${indice}.part`);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/subidas/${encodeURIComponent(subidaId)}/bloque`);
    xhr.responseType = 'json';
    xhr.upload.onprogress = e => { if (e.lengthComputable) alAvanzar(e.loaded); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolver();
      else rechazar(new ErrorApi(xhr.status, typeof xhr.response?.detail === 'string' ? xhr.response.detail : `El servidor respondió ${xhr.status}`));
    };
    xhr.onerror = () => rechazar(new ErrorApi(0, 'Se perdió la conexión con el servidor'));
    xhr.onabort = () => rechazar(new DOMException('Subida cancelada', 'AbortError'));
    const alCancelar = () => xhr.abort();
    signal?.addEventListener('abort', alCancelar, { once: true });
    xhr.onloadend = () => signal?.removeEventListener('abort', alCancelar);
    xhr.send(form);
  });
}

async function subirPorPartes(datos: DatosSubida, alAvanzar: (fraccion: number) => void, signal?: AbortSignal): Promise<ProyectoResumen> {
  const inicio = await fetch('/api/subidas', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      nombre: datos.nombre,
      descripcion: datos.descripcion,
      archivo_nombre: datos.archivo.name,
      archivo_tamano: datos.archivo.size,
      texturas_nombre: datos.texturas?.name ?? null,
      texturas_tamano: datos.texturas?.size ?? 0,
    }),
  });
  if (!inicio.ok) throw new ErrorApi(inicio.status, await detalleError(inicio));
  const { id, tamano_bloque } = (await inicio.json()) as { id: string; tamano_bloque: number };
  const total = datos.archivo.size + (datos.texturas?.size ?? 0);
  let completado = 0;

  const enviarArchivo = async (tipo: 'archivo' | 'texturas', file: File) => {
    const bloques = Math.max(1, Math.ceil(file.size / tamano_bloque));
    for (let i = 0; i < bloques; i += 1) {
      const trozo = file.slice(i * tamano_bloque, (i + 1) * tamano_bloque);
      for (let intento = 0; ; intento += 1) {
        try {
          await subirBloque(id, tipo, i, trozo, cargado => alAvanzar((completado + cargado) / total), signal);
          break;
        } catch (err) {
          const transitorio = err instanceof ErrorApi && (err.estado === 0 || err.estado >= 500);
          if (!transitorio || intento >= 2 || signal?.aborted) throw err;
        }
      }
      completado += trozo.size;
      alAvanzar(completado / total);
    }
  };

  try {
    await enviarArchivo('archivo', datos.archivo);
    if (datos.texturas) await enviarArchivo('texturas', datos.texturas);
    const fin = await fetch(`/api/subidas/${encodeURIComponent(id)}/finalizar`, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!fin.ok) throw new ErrorApi(fin.status, await detalleError(fin));
    return fin.json() as Promise<ProyectoResumen>;
  } catch (err) {
    fetch(`/api/subidas/${encodeURIComponent(id)}`, { method: 'DELETE', keepalive: true }).catch(() => {});
    throw err;
  }
}

/** Sube con XMLHttpRequest para poder mostrar el avance (fetch no informa el progreso de subida). */
export function subirProyecto(datos: DatosSubida, alAvanzar: (fraccion: number) => void, signal?: AbortSignal): Promise<ProyectoResumen> {
  const total = datos.archivo.size + (datos.texturas?.size ?? 0);
  if (total > UMBRAL_BLOQUES) return subirPorPartes(datos, alAvanzar, signal);
  const form = new FormData();
  form.append('nombre', datos.nombre);
  form.append('descripcion', datos.descripcion);
  form.append('archivo', datos.archivo);
  if (datos.texturas) form.append('texturas', datos.texturas);
  return new Promise((resolver, rechazar) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/proyectos');
    xhr.responseType = 'json';
    xhr.upload.onprogress = e => { if (e.lengthComputable) alAvanzar(e.loaded / e.total); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolver(xhr.response as ProyectoResumen);
      else rechazar(new ErrorApi(xhr.status, typeof xhr.response?.detail === 'string' ? xhr.response.detail : `El servidor respondió ${xhr.status}`));
    };
    xhr.onerror = () => rechazar(new ErrorApi(0, 'Se perdió la conexión con el servidor'));
    xhr.onabort = () => rechazar(new DOMException('Subida cancelada', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(form);
  });
}
